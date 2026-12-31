import mongoose from 'mongoose';
import { queueNotice } from './mail.js';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { requireUser, isAdmin, User } from './auth.js';
import { Order } from './sales.js';
import { Listing, publicStates } from './listings.js';
import { announceListing } from './marketplace.js';

export const moderation = Router();
moderation.use(requireUser);
moderation.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
moderation.param('id', (req, res, next, id) => {
  if (!/^[a-f0-9]{24}$/i.test(id)) return res.status(400).json({ message: 'Invalid listing.' });
  next();
});

const limitReports = rateLimit({
  windowMs: 600000, limit: 20, keyGenerator: req => req.session.userId,
  message: { message: 'Please wait before sending more reports.' },
});

moderation.post('/:id/report', limitReports, async (req, res) => {
  const reason = req.body?.reason;
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 400) {
    return res.status(400).json({ message: 'Describe the issue in 1–400 characters.' });
  }
  const by = req.session.userId;
  // A conditional single-document write also prevents duplicate concurrent reports.
  const result = await Listing.updateOne({
    _id: req.params.id, seller: { $ne: by }, status: { $in: publicStates },
    'reports.by': { $ne: by }, 'reports.99': { $exists: false },
  }, {
    $push: { reports: { by, reason: reason.trim(), at: new Date() } },
    $inc: { reviewVersion: 1 },
  });
  if (!result.modifiedCount) return res.status(409).json({ message: 'Already reported or unavailable for reporting.' });
  res.status(201).json({ message: 'Report submitted for review.' });
});

moderation.use(async (req, res, next) => {
  if (!await isAdmin(req.session.userId)) return res.status(403).json({ message: 'Administrator access required.' });
  next();
});

moderation.get('/', async (req, res) => {
  const filters = new Map([
    ['products', {}],
    ['approvals', { status: 'pending' }],
    ['pending', { 'reports.0': { $exists: true } }],
    ['hidden', { status: 'hidden' }],
    ['history', { 'decisions.0': { $exists: true } }],
  ]);
  const filter = filters.get(req.query.view);
  const page = Number(req.query.page ?? 0);
  if (!filter || !Number.isSafeInteger(page) || page < 0 || page > 100000) {
    return res.status(400).json({ message: 'Invalid review filter.' });
  }
  if (req.query.q) filter.title = search(req.query.q);
  const rows = await Listing.find(filter)
    .select('title description mode status priceCents seller bidCount endsAt reviewVersion +reports +decisions')
    .populate('seller', 'email').sort({ updatedAt: -1, _id: -1 }).skip(page * 10).limit(11).lean();
  res.json({ items: rows.slice(0, 10), more: rows.length > 10 });
});

moderation.get('/:id/image', async (req, res) => {
  const item = await Listing.findById(req.params.id).select('+image');
  if (!item) return res.sendStatus(404);
  res.type('image/webp').send(item.image);
});

moderation.post('/:id/decision', async (req, res) => {
  const { action, note, version } = req.body ?? {};
  if (!['dismiss', 'hide', 'restore', 'approve', 'reject'].includes(action) || !Number.isSafeInteger(version) ||
      typeof note !== 'string' || !note.trim() || note.length > 400) {
    return res.status(400).json({ message: 'Select a decision and give a reason in 1–400 characters.' });
  }
  const restore = action === 'restore';
  const filter = { _id: req.params.id };
  if (version === 0) filter.$and = [{ $or: [{ reviewVersion: 0 }, { reviewVersion: { $exists: false } }] }];
  else filter.reviewVersion = version;
  if (restore) filter.status = 'hidden';
  if (action === 'dismiss') filter['reports.0'] = { $exists: true };
  if (action === 'approve' || action === 'reject') filter.status = 'pending';
  if (action === 'approve' || restore) {
    filter.$or = [{ mode: 'direct' }, { mode: 'auction', $expr: { $gt: ['$endsAt', '$$NOW'] } }];
  }
  if (action === 'hide') {
    filter.$or = [
      { mode: 'direct', status: 'available' },
      { mode: 'auction', status: 'active', bidCount: 0, highestBid: null, $expr: { $gt: ['$endsAt', '$$NOW'] } },
    ];
  }
  const item = await Listing.findOne(filter).select('+reports').lean();
  const conflict = () => res.status(409).json({ message: 'Listing changed or protected. Refresh the queue. Only available items and open auctions without bids can be hidden.' });
  if (!item) return conflict();
  const changes = { reports: [] };
  if (action === 'hide') changes.status = 'hidden';
  if (action === 'reject') changes.status = 'rejected';
  if (restore || action === 'approve') changes.status = item.mode === 'direct' ? 'available' : 'active';
  // Recheck version, sale state and bid count atomically with the audit entry.
  const result = await mongoose.connection.transaction(async session => {
    const result = await Listing.updateOne(filter, {
      $set: changes, $inc: { reviewVersion: 1 },
      $push: { decisions: { action, note: note.trim(), by: req.session.email, at: new Date(), reports: item.reports } },
    }, { session });
    if (result.modifiedCount && action === 'approve') {
      const seller = await User.findById(item.seller).select('email').session(session);
      if (seller) await queueNotice(session, seller.email, 'Listing approved',
        'Your listing “' + item.title + '” has been approved and is now available on Lotline.');
    }
    return result;
  });
  if (!result.modifiedCount) return conflict();
  if (action === 'approve') announceListing(req.app.get('io'), 'created', item._id);
  if (restore || action === 'hide') announceListing(req.app.get('io'), 'visibility', item._id);
  res.json({ message: 'Decision recorded.' });
});

function search(value) {
  return new RegExp(String(value).trim().slice(0, 100).replace(/[.*+?^$()|[\]\\]/g, '\\$&'), 'i');
}

moderation.get('/stats', async (_req, res) => {
  const [users, suspended, products, approvals, reported, hidden, auctions, sales] = await Promise.all([
    User.countDocuments(), User.countDocuments({ suspended: true }), Listing.countDocuments(),
    Listing.countDocuments({ status: 'pending' }), Listing.countDocuments({ 'reports.0': { $exists: true } }),
    Listing.countDocuments({ status: 'hidden' }), Listing.countDocuments({ status: 'active', endsAt: { $gt: new Date() } }),
    Order.aggregate([{ $group: { _id: null, count: { $sum: 1 }, total: { $sum: '$priceCents' } } }]),
  ]);
  res.json({ users, suspended, products, approvals, reported, hidden, auctions,
    orders: sales[0]?.count ?? 0, total: sales[0]?.total ?? 0 });
});

moderation.get('/users', async (req, res) => {
  const page = Number(req.query.page ?? 0);
  if (!Number.isSafeInteger(page) || page < 0 || page > 100000) return res.status(400).json({ message: 'Invalid page.' });
  const filter = req.query.q ? { email: search(req.query.q) } : {};
  if (req.query.suspended === '1') filter.suspended = true;
  const rows = await User.find(filter).select('email admin suspended createdAt accessVersion +accessLog')
    .sort({ createdAt: -1, _id: -1 }).skip(page * 10).limit(11).lean();
  res.json({ items: rows.slice(0, 10), more: rows.length > 10 });
});

moderation.post('/users/:id', async (req, res) => {
  const { action, note, version } = req.body ?? {};
  if (!['suspend', 'reinstate'].includes(action) || !Number.isSafeInteger(version) ||
      typeof note !== 'string' || !note.trim() || note.length > 400) {
    return res.status(400).json({ message: 'Enter a reason in 1–400 characters.' });
  }
  const suspend = action === 'suspend';
  const filter = {
    _id: req.params.id, admin: { $ne: true },
    suspended: action === 'reinstate' ? true : { $ne: true },
    accessVersion: version === 0 ? { $in: [null, 0] } : version,
  };
  const status = suspend ? 'suspended' : 'reinstated';
  const changed = await mongoose.connection.transaction(async session => {
    const user = await User.findOneAndUpdate(filter, {
      $set: { suspended: suspend }, $inc: { accessVersion: 1, sessionVersion: 1 },
      $push: { accessLog: { by: req.session.email, action, note: note.trim(), at: new Date() } },
    }, { session }).select('email');
    if (!user) return false;
    await queueNotice(session, user.email, 'Account ' + status,
      'Your Lotline account has been ' + status + '. ' + (suspend
        ? 'You can no longer sign in. Contact the administrator if you believe this was a mistake.'
        : 'You can now sign in with your email and password.'));
    return true;
  });
  if (!changed) return res.status(409).json({ message: 'Protected or outdated account. Refresh and try again.' });
  if (suspend) {
    const room = req.app.get('io').in('user:' + req.params.id.toLowerCase());
    room.emit('notification:status', 'missing-session');
    room.disconnectSockets(true);
  }
  res.json({ message: 'Account ' + status + '. Email queued.' });
});
