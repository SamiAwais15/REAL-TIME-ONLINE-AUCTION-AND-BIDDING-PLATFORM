import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';

export const User = mongoose.model('User', new mongoose.Schema({
  email: { type: String, required: true, unique: true },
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
  return User.init();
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

auth.post('/register', limitAccountAttempts, async (request, response) => {
  const { email, password } = accountDetails(request.body);

  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return response.status(400).json({ message: 'Enter a valid email address.' });
  }

  if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
    return response.status(400).json({
      message: 'Use a password of at least 12 characters and at most 72 UTF-8 bytes.',
    });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({ email, passwordHash });
    response.status(201).json({ email: user.email });
  } catch (error) {
    if (error.code === 11000) {
      return response.status(409).json({ message: 'That email is already registered.' });
    }
    throw error;
  }
});

auth.post('/login', limitAccountAttempts, async (request, response) => {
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
