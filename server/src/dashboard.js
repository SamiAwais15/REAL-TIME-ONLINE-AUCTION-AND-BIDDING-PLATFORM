import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { rateLimit } from 'express-rate-limit';
import { requireUser, User } from './auth.js';
import { emitPrivate } from './notifications.js';
import { dashboardIndexes, loadDashboard, parseDashboard } from './dashboardData.js';

const router = Router();
const passwordLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5,
  keyGenerator: req => String(req.session.userId),
  message: { message: 'Too many attempts. Try again in 15 minutes.' } });

export function validName(name) {
  return typeof name === 'string' && name.trim().length > 0 &&
    name.trim().length <= 50 && !/[\u0000-\u001f\u007f]/u.test(name);
}
export function validPassword(value) {
  return typeof value === 'string' && value.length >= 12 && Buffer.byteLength(value) <= 72;
}
export function sessionMatches(account, session) {
  return !!account && !account.suspended && account.email === session.email &&
    (account.sessionVersion ?? 0) === (session.sessionVersion ?? 0);
}

async function accountFor(session) {
  if (!session?.userId) return null;
  const user = await User.findById(session.userId)
    .select('email displayName createdAt sessionVersion suspended admin').lean();
  return sessionMatches(user, session) ? user : null;
}

function privateProfile(user) {
  return { displayName: user.displayName || '', email: user.email, joined: user.createdAt ?? null };
}

router.use(requireUser, (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  const expected = req.get('X-Dashboard-Account');
  if (expected !== undefined && expected !== encodeURIComponent(req.session.email)) {
    return res.status(409).json({ message: 'Account changed. Reload this tab.' });
  }
  if (req.method === 'POST' && (!process.env.APP_ORIGIN || req.get('origin') !== process.env.APP_ORIGIN)) {
    return res.status(403).json({ message: 'Request origin is not allowed.' });
  }
  next();
});

router.get('/', async (req, res) => {
  const query = parseDashboard(req.query);
  if (!query) return res.status(400).json({ message: 'Invalid dashboard view, filter or page.' });
  const data = await loadDashboard(req.dashboardAccount._id, query);
  res.json({ profile: privateProfile(req.dashboardAccount), ...data });
});

router.post('/profile', async (req, res) => {
  if (!validName(req.body?.displayName) || Object.keys(req.body).length !== 1) {
    return res.status(400).json({ message: 'Enter a display name of 1 to 50 characters.' });
  }
  const user = await User.findByIdAndUpdate(req.dashboardAccount._id,
    { $set: { displayName: req.body.displayName.trim() } },
    { returnDocument: 'after', runValidators: true }).select('displayName email createdAt').lean();
  if (!user) return res.status(401).json({ message: 'Sign in again.' });
  const io = req.app.get('io');
  if (io) emitPrivate(io, req.session.userId, 'profile:changed', {}).catch(() => {
    console.warn('Profile saved. Refresh other tabs to see the change.');
  });
  res.json({ profile: privateProfile(user) });
});

router.post('/password', passwordLimit, async (req, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  if (typeof currentPassword !== 'string' || !currentPassword || Buffer.byteLength(currentPassword) > 72 ||
      !validPassword(newPassword) || Object.keys(req.body).length !== 2) {
    return res.status(400).json({ message: 'Use your current password and a new password of at least 12 characters and at most 72 UTF-8 bytes.' });
  }
  const user = await User.findById(req.dashboardAccount._id).select('+passwordHash').lean();
  if (!sessionMatches(user, req.session)) return res.status(401).json({ message: 'Sign in again.' });
  if (!await bcrypt.compare(currentPassword, user.passwordHash)) {
    return res.status(403).json({ message: 'Current password is incorrect.' });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ message: 'Choose a different password.' });
  }
  const passwordHash = await bcrypt.hash(newPassword, 12);
  const saved = await User.updateOne({ _id: user._id, passwordHash: user.passwordHash },
    { $set: { passwordHash }, $inc: { sessionVersion: 1 } });
  if (!saved.modifiedCount) return res.status(409).json({ message: 'Password changed. Sign in again.' });
  const room = 'user:' + user._id;
  const io = req.app.get('io');
  if (io) {
    io.to(room).emit('account:expired');
    io.in(room).disconnectSockets(true);
  }
  // The version check revokes even a session whose store record is still present.
  req.session.destroy(error => {
    if (error) console.warn('Session cleanup deferred to expiry.');
    res.clearCookie('auction.sid', { path: '/' });
    res.json({ signedOut: true });
  });
});

// Call once after the shared session middleware and before any API routes.
export async function installDashboard(app, io) {
  for (const field of ['sessionVersion', 'displayName', 'passwordHash']) {
    if (!User.schema.path(field)) throw new Error('Dashboard requires User.' + field + '. Check the account schema.');
  }
  await dashboardIndexes();
  app.use('/api', async (req, res, next) => {
    if (!req.session?.userId) return next();
    const user = await accountFor(req.session);
    if (user) {
      req.dashboardAccount = user;
      return next();
    }
    // A revoked cookie becomes a guest session so login still works.
    req.session.regenerate(error => next(error));
  });
  io.use((socket, next) => {
    const session = socket.request.session;
    if (!session?.userId) return next();
    accountFor(session).then(user => {
      if (!user) {
        const error = new Error('Session expired. Sign in again.');
        error.data = { code: 'SESSION_EXPIRED' };
        return next(error);
      }
      next();
    }, () => next(new Error('Account check failed.')));
  });
  app.use('/api/dashboard', router);
}
