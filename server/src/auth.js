import { validEmail, senderInfo, googleReady } from './mail.js';
import { Verification, issueCode, consumeCode, validChallenge } from './verification.js';
import { initializeResets, resetPassword, sendResetCode } from './passwordReset.js';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';

export const User = mongoose.model('User', new mongoose.Schema({
  email: { type: String, required: true, unique: true },
  verifiedAt: Date,
  suspended: { type: Boolean, default: false },
  accessVersion: { type: Number, default: 0 },
  accessLog: { type: [{ by: String, action: String, at: Date, note: String }], select: false },
  admin: { type: Boolean, default: false },
  passwordHash: { type: String, required: true },
  displayName: { type: String, trim: true, maxlength: 50, default: '' },
  sessionVersion: { type: Number, default: 0 },
}, { timestamps: true }));

export async function isAdmin(id) {
  return Boolean(id && await User.exists({ _id: id, admin: true, suspended: { $ne: true } }));
}

export function initializeUsers() {
  return Promise.all([User.init(), Verification.init(), initializeResets()]);
}

export function validPassword(value) {
  return typeof value === 'string' && value.length >= 12 && Buffer.byteLength(value) <= 72;
}

export function expireSockets(io, id) {
  if (!io) return;
  const room = 'user:' + id;
  io.to(room).emit('account:expired');
  io.in(room).disconnectSockets(true);
}

export function requireUser(request, response, next) {
  if (!request.session.userId) {
    return response.status(401).json({ message: 'Sign in to continue.' });
  }
  next();
}

function accountDetails(body) {
  return {
    email: typeof body?.email === 'string'
      ? body.email.trim().toLowerCase()
      : '',
    password: typeof body?.password === 'string' ? body.password : '',
  };
}

const limitAccountAttempts = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  message: { message: 'Too many attempts. Try again in a few minutes.' },
});

export const auth = Router();

export function currentProfile(session) {
  const profile = session.googleProfile;
  return profile?.id && profile.expires > Date.now() ? profile : null;
}

auth.post('/register', limitAccountAttempts, async (request, response) => {
  const profile = currentProfile(request.session);
  const { profileId, password } = request.body ?? {};
  if (!profile || profile.id !== profileId) {
    return response.status(403).json({ message: 'Choose your Google account again to continue signup.' });
  }
  if (Object.keys(request.body).length !== 2) {
    return response.status(400).json({ message: 'Choose a Google account to change the signup email.' });
  }
  const { email, name: displayName } = profile;
  if (!validPassword(password)) {
    return response.status(400).json({
      message: 'Use a password of at least 12 characters and at most 72 UTF-8 bytes.',
    });
  }

  if (await User.exists({ email })) {
    return response.status(409).json({ message: 'That email is already registered.' });
  }
  if (!googleReady() || !await senderInfo()) {
    return response.status(503).json({ message: 'Registration is waiting for Gmail setup. Existing users can still sign in.' });
  }
  const passwordHash = await bcrypt.hash(password, 12);
  return issueCode(response, { email, passwordHash, displayName, profileId });
});

const codeLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 40,
  message: { message: 'Too many verification attempts. Please try again later.' } });

const resetLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5,
  keyGenerator: req => accountDetails(req.body).email.slice(0, 254),
  message: { message: 'Too many reset requests. Try again in 15 minutes.' } });

auth.post('/forgot-password', limitAccountAttempts, resetLimit, async (req, res) => {
  const { email } = accountDetails(req.body);
  if (!validEmail(email)) return res.status(400).json({ message: 'Enter a valid email address.' });
  if (!googleReady() || !await senderInfo()) {
    return res.status(503).json({ message: 'Password reset is temporarily unavailable. Try again later.' });
  }
  // Respond before the lookup so neither content nor delivery time discloses membership.
  res.status(202).json({ message: 'If your account is active, check your email for a reset code.' });
  sendResetCode(User, email).catch(() => console.warn('Unable to send a password reset code.'));
});

auth.post('/reset-password', codeLimit, async (req, res) => {
  const { email, password } = accountDetails(req.body);
  const code = req.body?.code;
  if (!validPassword(password)) {
    return res.status(400).json({ message: 'Use at least 12 characters and at most 72 UTF-8 bytes.' });
  }
  const userId = validEmail(email) && typeof code === 'string' && /^\d{8}$/.test(code) &&
    await resetPassword(User, email, code, password);
  if (!userId) return res.status(400).json({ message: 'Invalid or expired reset code. Request a new code after five wrong attempts.' });
  expireSockets(req.app.get('io'), userId);
  res.json({ signedOut: true });
});

auth.post('/resend', limitAccountAttempts, async (req, res) => {
  const { challenge } = req.body ?? {};
  const profileId = currentProfile(req.session)?.id;
  const record = profileId && validChallenge(challenge) && await Verification.findOne({
    profileId, challenge, expires: { $gt: new Date() },
  });
  if (!record) return res.status(400).json({ message: 'Restart registration to request a new code.' });
  const { email, passwordHash, displayName } = record;
  return issueCode(res, { email, passwordHash, displayName, profileId }, challenge);
});

auth.post('/verify', codeLimit, async (request, response) => {
  const { challenge, code } = request.body ?? {};
  try {
    const account = await mongoose.connection.transaction(async session => {
      const data = await consumeCode(challenge, code, request.session.googleProfile?.id, session);
      if (!data) return null;
      const { email, passwordHash, displayName } = data;
      const user = new User({ email, passwordHash, displayName, verifiedAt: new Date() });
      return user.save({ session });
    });
    if (!account) return response.status(400).json({ message: 'Invalid or expired code. Request a new code after five attempts.' });
    delete request.session.googleProfile;
    response.status(201).json({ email: account.email });
  } catch (error) {
    if (error.code === 11000) {
      return response.status(409).json({ message: 'That email is already registered.' });
    }
    throw error;
  }
});

const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20,
  message: { message: 'Too many sign-in attempts. Please try again later.' } });

auth.post('/login', loginLimit, async (request, response) => {
  const { email, password } = accountDetails(request.body);
  if (!email || !password || Buffer.byteLength(password, 'utf8') > 72) {
    return response.status(401).json({ message: 'Invalid email or password.' });
  }

  const user = await User.findOne({ email });
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return response.status(401).json({ message: 'Invalid email or password.' });
  }

  if (user.suspended) return response.status(403).json({ message: 'This account is suspended. Contact the administrator.' });
  await new Promise((resolve, reject) => {
    request.session.regenerate(error => error ? reject(error) : resolve());
  });
  request.session.userId = String(user.id);
  request.session.email = user.email;
  request.session.sessionVersion = user.sessionVersion ?? 0;
  response.json({ email: user.email, admin: user.admin === true });
});

auth.get('/me', (request, response) => {
  response.json({ email: request.session.email ?? null, admin: request.dashboardAccount?.admin === true });
});

auth.post('/logout', async (request, response) => {
  await new Promise((resolve, reject) => {
    request.session.destroy(error => error ? reject(error) : resolve());
  });
  response.clearCookie('auction.sid', { path: '/' });
  response.json({ email: null });
});
