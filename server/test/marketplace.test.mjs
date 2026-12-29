// Node 24. These tests use no live accounts, database, or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as drain } from 'node:timers/promises';
import { announceListing, purchaseAlerts } from '../src/marketplace.js';
import { saveAlerts, Notification } from '../src/inboxStore.js';
import { mergeListings, markSold, startMarketSync } from '../../client/src/marketplaceSync.mjs';

const watch = { _id: 'A', mode: 'direct', status: 'available', isOwner: false };
const ring = { _id: 'B', mode: 'auction', status: 'active', bidCount: 2,
  highestBidCents: 12000, biddingOpen: true, endsAt: 'fixed', deadline: 50000 };

test('The public event includes only a validated kind and listing ID', () => {
  const calls = [];
  const io = { emit: (...args) => calls.push(args) };
  announceListing(io, 'created', 'A');
  announceListing(io, 'sold', 'A');
  assert.throws(() => announceListing(io, 'other', 'A'));
  assert.deepEqual(calls, [
    ['marketplace:changed', { kind: 'created', listingId: 'A' }],
    ['marketplace:changed', { kind: 'sold', listingId: 'A' }],
  ]);
});

test('Direct purchases have separate buyer and seller inbox entries', async t => {
  const item = { ...watch, priceCents: 1500, title: 'Clock', seller: 's' };
  const entries = purchaseAlerts(item, 'b');
  assert.deepEqual(entries.map(e => [e.user, e.alert.type]), [['b','direct-purchased'],['s','direct-sold']]);
  assert.deepEqual(entries, purchaseAlerts(item, 'b'));
  const session = {};
  const write = t.mock.method(Notification, 'bulkWrite', async () => ({ upsertedCount: 2 }));
  assert.equal(await saveAlerts(entries, session), 2);
  const [ops, options] = write.mock.calls[0].arguments;
  assert.equal(options.session, session);
  for (const { updateOne } of ops) {
    const fields = updateOne.update.$setOnInsert;
    assert.equal(fields.listingId, 'A');
    assert.equal(fields.auctionId, undefined);
    assert.ok(fields.message.includes('$15.00'));
  }
});

test('Latest response determines membership, order and ownership without duplicates', () => {
  const owned = { ...watch, isOwner: true };
  const rows = mergeListings([watch, ring], [{ ...watch, _id: 'C' }, owned, owned]);
  assert.deepEqual(rows.map(r => r._id), ['C','A']);
  assert.equal(rows[1].isOwner, true);
});

test('A slow response cannot restore a Buy now button or mark an auction sold', () => {
  const current = markSold([watch,ring], 'A');
  assert.equal(mergeListings(current, [watch])[0].status, 'sold');
  assert.deepEqual(markSold(current, 'B'), current);
  assert.equal(watch.status, 'available');
});

test('An older list response preserves the countdown, final status and highest bid', () => {
  const final = { ...ring, status: 'sold', biddingOpen: false };
  const [row] = mergeListings([final], [{ ...ring, bidCount: 1, highestBidCents: 100, deadline: undefined }]);
  assert.deepEqual(row, final);
});

function harness(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const socket = new EventEmitter();
  const jobs = [], messages = [], sales = [], received = [];
  const sync = startMarketSync({
    socket, delay: 20,
    load: signal => new Promise((resolve,reject) => jobs.push({signal,resolve,reject})),
    onRows: rows => received.push(rows), onSold: id => sales.push(id), onError: msg => messages.push(msg),
  });
  t.after(() => sync.stop());
  return { socket, sync, jobs, messages, sales, received, tick: n => t.mock.timers.tick(n) };
}

test('Bursts share one request and a sale during the request triggers a follow-up', async t => {
  const { socket, jobs, received, sales, tick } = harness(t);
  for (let i = 0; i < 10; i++) socket.emit('marketplace:changed', {kind:'created',listingId:String(i)});
  tick(20);
  assert.equal(jobs.length, 1);
  socket.emit('marketplace:changed', {kind:'sold',listingId:'A'});
  socket.emit('connect');
  assert.deepEqual(sales, ['A']);
  jobs[0].resolve([{...watch}]);
  await drain();
  assert.equal(received[0][0].status, 'sold');
  tick(20);
  assert.equal(jobs.length, 2);
});

test('A failed fetch retries, then a reconnect requests fresh data', async t => {
  const { socket, jobs, messages, tick } = harness(t);
  tick(20);
  jobs[0].reject(new Error('offline'));
  await drain();
  assert.match(messages[0], /Retrying/);
  tick(1000); tick(20);
  jobs[1].resolve([watch]);
  await drain();
  assert.equal(messages.at(-1), '');
  socket.emit('connect');
  tick(20);
  assert.equal(jobs.length, 3);
});

test('Disposal aborts pending work and removes only this controller’s listeners', async t => {
  const { socket, sync, jobs, received, tick } = harness(t);
  socket.on('connect', () => {});
  tick(20);
  sync.stop();
  assert.equal(jobs[0].signal.aborted, true);
  jobs[0].resolve([watch]);
  await drain();
  assert.deepEqual(received, []);
  assert.equal(socket.listenerCount('connect'),1);
  assert.equal(socket.listenerCount('marketplace:changed'),0);
});
