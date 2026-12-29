// Uses simulated users and stubbed Mongoose methods. No Atlas connection required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { inbox } from '../src/inbox.js';
import { Notification, saveAlerts } from '../src/inboxStore.js';
import { bidAlerts, notifyUser } from '../src/notifications.js';

const owner = 'aa'.repeat(12);
const id = 'bb'.repeat(12);
const note = { id: 'test:ending', auctionId: id, type: 'ending', message: 'Soon' };

async function setup(t, guest = false) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.session = guest ? {} : { userId: owner, email: 'owner@example.test' };
    next();
  });
  app.use('/api/notifications', inbox);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/notifications';
  return (path = '', body, headers = {}) => fetch(url + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test('A guest cannot load an inbox', async t => {
  const request = await setup(t, true);
  assert.equal((await request()).status, 401);
});

test('Reject a stale tab and invalid input before a database query', async t => {
  const request = await setup(t);
  assert.equal((await request('', null, { 'X-Inbox-Account': 'other' })).status, 409);
  assert.equal((await request('?before=xyz')).status, 400);
  assert.equal((await request('/' + id + '/read', { read: 'false' })).status, 400);
  assert.equal((await request('/read-all', {})).status, 400);
});

test('A foreign notification is indistinguishable from a missing one', async t => {
  const request = await setup(t);
  const update = t.mock.method(Notification, 'updateOne', async () => ({ matchedCount: 0 }));
  const exists = t.mock.method(Notification, 'exists', async () => null);
  assert.equal((await request('/' + id + '/read', { read: true })).status, 404);
  assert.equal((await request('/read-all', { through: id })).status, 404);
  assert.equal(update.mock.calls[0].arguments[0].recipient, owner);
  for (const call of exists.mock.calls) assert.deepEqual(call.arguments[0], { _id: id, recipient: owner });
});

test('Read-all limits the update to unread items for this account through the displayed ID', async t => {
  const request = await setup(t);
  t.mock.method(Notification, 'exists', async () => ({ _id: id }));
  const update = t.mock.method(Notification, 'updateMany', async () => ({ modifiedCount: 2 }));
  assert.deepEqual(await (await request('/read-all', { through: id })).json(), { updated: 2 });
  assert.deepEqual(update.mock.calls[0].arguments[0], {
    recipient: owner, _id: { $lte: id }, readAt: null,
  });
});

test('The inbox uses the original transaction and an insert-only notification update', async t => {
  const write = t.mock.method(Notification, 'bulkWrite', async () => ({ upsertedCount: 1 }));
  const session = {};
  await saveAlerts([{ user: owner, alert: note }], session);
  const [operations, options] = write.mock.calls[0].arguments;
  assert.equal(options.session, session);
  const op = operations[0].updateOne;
  assert.equal(op.upsert, true);
  assert.deepEqual(op.filter, { recipient: owner, eventId: note.id });
  assert.deepEqual(Object.keys(op.update), ['$setOnInsert']);
  assert.equal(op.update.$setOnInsert.readAt, null);
});

test('Repeated reminders are saved once even with zero connected sockets', async t => {
  let writes = 0;
  let checks = 0;
  t.mock.method(Notification, 'bulkWrite', async () => ({ upsertedCount: writes++ === 0 ? 1 : 0 }));
  const io = { in: () => ({ fetchSockets: async () => { checks++; return []; } }) };
  assert.equal(await notifyUser(io, owner, note), true);
  assert.equal(await notifyUser(io, owner, note), true);
  assert.equal(checks, 1);
});

test('A bidder raising their own bid receives no outbid alert', () => {
  const entries = bidAlerts({ bidId: 'bid', amountCents: 1900 }, { auctionId: id },
    { title: 'Watch', seller: 'seller', bidder: owner, previous: owner });
  assert.deepEqual(entries.map(row => row.alert.type), ['leading', 'new-bid']);
});
