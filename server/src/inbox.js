import { Router } from 'express';
import { requireUser } from './auth.js';
import { Notification } from './inboxStore.js';
import { emitAlerts, emitPrivate } from './notifications.js';
import { attachContacts, normalizePhone, submitContact } from './dealContacts.js';

export const inbox = Router();
const validId = value => typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);
const pageSize = 20;

inbox.use(requireUser, (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  // Guard against a second tab switching accounts. Only the session grants access.
  const expected = req.get('X-Inbox-Account');
  if (expected !== undefined && expected !== encodeURIComponent(req.session.email)) {
    return res.status(409).json({ message: 'Account changed. Refresh this tab.' });
  }
  next();
});

inbox.get('/', async (req, res) => {
  const { before } = req.query;
  if (before !== undefined && !validId(before)) {
    return res.status(400).json({ message: 'Invalid inbox cursor.' });
  }
  const recipient = req.session.userId;
  const filter = { recipient };
  if (before) filter._id = { $lt: before };
  const [rows, unreadCount] = await Promise.all([
    Notification.find(filter).select('_id auctionId listingId type message createdAt readAt')
      .sort({ _id: -1 }).limit(pageSize + 1).lean(),
    Notification.countDocuments({ recipient, readAt: null }),
  ]);
  const items = rows.slice(0, pageSize).map(({ _id, ...fields }) => ({
    id: String(_id), ...fields,
  }));
  await attachContacts(items, recipient);
  res.json({ items, unreadCount, next: rows.length > pageSize ? items.at(-1).id : null });
});

inbox.post('/deals/:listing/contact', async (req, res) => {
  const { listing } = req.params;
  const phone = normalizePhone(req.body?.phone);
  if (!validId(listing) || !phone || Object.keys(req.body).length !== 1) {
    return res.status(400).json({ message: 'Enter a phone number with 7 to 15 digits.' });
  }
  const result = await submitContact(listing, req.session.userId, phone);
  if (!result) return res.status(404).json({ message: 'Order unavailable.' });
  const io = req.app.get('io');
  if (io && result.alerts) await emitAlerts(io, result.alerts);
  for (const user of result.refresh ?? []) changed(req, user);
  res.json({ completed: result.completed });
});

function changed(req, user = req.session.userId) {
  const io = req.app.get('io');
  if (io) emitPrivate(io, user, 'inbox:changed', {}).catch(error => {
    console.error('Inbox sync failed', error.name);
  });
}

inbox.post('/:id/read', async (req, res) => {
  const { id } = req.params;
  const read = req.body?.read;
  if (!validId(id) || typeof read !== 'boolean') {
    return res.status(400).json({ message: 'Use a notification ID and a boolean read field.' });
  }
  const match = { _id: id, recipient: req.session.userId };
  const result = await Notification.updateOne(
    { ...match, readAt: read ? null : { $ne: null } },
    { $set: { readAt: read ? new Date() : null } },
  );
  if (!result.matchedCount && !await Notification.exists(match)) {
    return res.status(404).json({ message: 'Notification not found.' });
  }
  if (result.modifiedCount) changed(req);
  res.json({ id, read });
});

inbox.post('/read-all', async (req, res) => {
  // The newest ID shown on page one bounds the update. Leave newer arrivals unread.
  const through = req.body?.through;
  if (!validId(through)) return res.status(400).json({ message: 'Supply a through ID.' });
  const recipient = req.session.userId;
  if (!await Notification.exists({ recipient, _id: through })) {
    return res.status(404).json({ message: 'Notification not found.' });
  }
  const result = await Notification.updateMany(
    { recipient, _id: { $lte: through }, readAt: null },
    { $set: { readAt: new Date() } },
  );
  if (result.modifiedCount) changed(req);
  res.json({ updated: result.modifiedCount });
});
