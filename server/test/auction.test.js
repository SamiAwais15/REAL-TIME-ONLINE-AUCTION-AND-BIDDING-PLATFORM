import bcrypt from 'bcryptjs';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { testUri } from '../testUri.js';
import sharp from 'sharp';
import { io } from 'socket.io-client';
import { markSold, mergeListings, startMarketSync } from '../../client/src/marketplaceSync.mjs';

// Always use a new database on the local replica set, independent of .env.
const database = 'auction_test_' + randomUUID().replaceAll('-', '');
const uri = testUri(database);
const mailbox = join(tmpdir(), database + '.jsonl');
const messages = () => readFileSync(mailbox, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const origin = 'http://localhost:5173';
const password = randomUUID();
let approver, server, base, seller, alice, bob, viewer;

async function waitUntil(check, description, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!await check()) {
    if (Date.now() > deadline) assert.fail('Timed out waiting for ' + description);
    await delay(30);
  }
}

async function request(path, { cookie, body, status = 200 } = {}) {
  const headers = { Origin: origin };
  if (cookie) headers.Cookie = cookie;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(base + '/api' + path, {
    method: body ? 'POST' : 'GET', headers, body,
  });
  const data = await response.json();
  assert.equal(response.status, status, path + ' ' + JSON.stringify(data));
  return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

async function account(name) {
  const email = name + '@example.test';
  const body = { email, password };
  // Legacy accounts remain active without re-registering.
  const users = mongoose.connection.db.collection('users');
  const passwordHash = approver ? (await users.findOne({ email: approver.email })).passwordHash : await bcrypt.hash(password, 12);
  await users.insertOne({ email, passwordHash });
  const { cookie } = await request('/auth/login', { body });
  assert.match(cookie, /^auction\.sid=/);
  return { email, cookie };
}

before(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  assert.ok(hello.setName, 'Start a local MongoDB replica set for transaction tests.');
  writeFileSync(mailbox, '');
  server = spawn(process.execPath, ['--import', new URL('../mockGoogle.mjs', import.meta.url).href, fileURLToPath(new URL('../src/index.js', import.meta.url))], {
    env: {
      ...process.env, NODE_ENV: 'test', PORT: '0', APP_ORIGIN: origin,
      MONGODB_URI: uri, SESSION_SECRET: randomUUID(), TEST_MAILBOX: mailbox,
      GOOGLE_CLIENT_ID: 'mock-id', GOOGLE_CLIENT_SECRET: 'mock-secret', GMAIL_SENDER: '', GMAIL_REFRESH_TOKEN: '',
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  server.stdout.on('data', chunk => {
    const port = /API listening at http:\/\/localhost:(\d+)/.exec(chunk)?.[1];
    if (port) base = 'http://127.0.0.1:' + port;
  });
  await waitUntil(() => base || server.exitCode !== null, 'API startup', 60000);
  assert.ok(base, 'API exited during startup');
  approver = await account('approver');
  await mongoose.connection.db.collection('users').updateOne({ email: approver.email }, { $set: { admin: true } });
  [seller, alice, bob, viewer] = await Promise.all(['seller', 'alice', 'bob', 'viewer'].map(account));
});

after(async () => {
  if (server && server.exitCode === null) {
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
  }
  try {
    unlinkSync(mailbox);
    if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
  } finally {
    await mongoose.disconnect();
  }
});

async function connect(t, user, expectedStatus = 'joined', auth = {}) {
  const socket = io(base, {
    extraHeaders: { Origin: origin, ...(user && { Cookie: user.cookie }) },
    forceNew: true, reconnection: false, auth,
  });
  t.after(() => { socket.disconnect(); });
  const alerts = [];
  const updates = [];
  const statuses = [];
  const market = [];
  socket.on('marketplace:changed', event => market.push(event));
  socket.on('notification:new', note => alerts.push(note));
  socket.on('bid:updated', bid => updates.push(bid));
  socket.on('notification:status', code => statuses.push(code));
  socket.on('connect_error', error => statuses.push(error.message));
  await waitUntil(() => statuses.length, 'socket session status');
  assert.equal(statuses[0], expectedStatus);
  return { socket, alerts, updates, statuses, market };
}

async function publish(mode, duration = 3600000, owner = seller, approve = true) {
  const body = new FormData();
  body.set('title', 'Desk clock');
  body.set('description', 'Test listing');
  body.set('price', '10.00');
  body.set('mode', mode);
  if (mode === 'auction') body.set('endsAt', new Date(Date.now() + duration).toISOString());
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'blue' } }).png().toBuffer();
  body.set('image', new Blob([png], { type: 'image/png' }), 'clock.png');
  const { data } = await request('/listings', { cookie: owner.cookie, body, status: 201 });
  if (approve) await request('/moderation/' + data.id + '/decision', {
    ...approver, body: { action: 'approve', version: 0, note: 'Test listing approved' },
  });
  return data.id;
}

function bid(id, user, amountCents, requestId = randomUUID(), status = 201) {
  return request('/auctions/' + id + '/bids', {
    cookie: user?.cookie, body: { amountCents, requestId }, status,
  });
}

async function history(user, before) {
  const path = '/notifications' + (before ? '?before=' + before : '');
  return (await request(path, user)).data;
}

async function dashboard(user, query = '') {
  return (await request('/dashboard' + query, user)).data;
}

async function consent(purpose, user, identity = purpose) {
  const start = await request('/auth/google/start', { ...user, body: { purpose } });
  const cookie = start.cookie ?? user?.cookie;
  const params = new URL(start.data.url).searchParams;
  assert.equal(params.get('scope').includes('gmail.send'), purpose === 'sender');
  const callback = state => fetch(base + '/api/auth/google/callback?code=' + identity + '&state=' + state,
    { headers: { Cookie: cookie }, redirect: 'manual' });
  assert.equal((await callback('wrong')).status, 400);
  const reply = await callback(params.get('state'));
  assert.equal(reply.status, 302);
  assert.equal(reply.headers.get('location'), identity === 'unverified' ? '/#google-failed' :
    purpose === 'sender' ? '/#gmail' : '/#google');
  assert.equal((await callback(params.get('state'))).status, 400);
  return { cookie };
}

test('signup only accepts a verified Google session and cannot redirect the OTP', async () => {
  const rejected = await consent('profile', undefined, 'unverified');
  assert.equal((await request('/auth/google/profile', rejected)).data.email, undefined);
  await request('/auth/register', { ...rejected, body: { email: 'unknown@example.test', password }, status: 403 });
  const profile = await consent('profile');
  const { profileId } = (await request('/auth/google/profile', profile)).data;
  await request('/auth/register', { ...profile, body: { profileId, password }, status: 503 });
  await request('/auth/register', { body: { profileId, password }, status: 403 });
  assert.equal(messages().length, 0);
});

test('Google name import and single-use signup OTP grant immediate access', async () => {
  const email = 'member@example.test';
  const body = { email, password };
  const denied = await fetch(base + '/api/auth/google/start', { method: 'POST',
    headers: { Origin: origin, Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ purpose: 'sender' }) });
  assert.equal(denied.status, 403);
  await consent('sender', approver);
  const profile = await consent('profile');
  const { name, profileId } = (await request('/auth/google/profile', profile)).data;
  assert.equal(name, 'Sam Test');
  await request('/auth/register', { ...profile, body: { profileId, email: 'other@example.test', password }, status: 400 });
  assert.equal(messages().length, 0);
  const registration = await request('/auth/register', { ...profile, body: { profileId, password }, status: 202 });
  assert.equal(registration.data.email, email);
  const { challenge } = registration.data;
  assert.deepEqual(Object.keys(registration.data).sort(), ['challenge', 'email']);
  const user = () => mongoose.connection.db.collection('users').findOne({ email });
  assert.equal(await user(), null);
  const letter = messages().find(m => m.to === email);
  const code = letter.text.match(/\b\d{6}\b/)[0];
  await request('/auth/resend', { body: { challenge }, status: 400 });
  await request('/auth/resend', { ...profile, body: { challenge }, status: 429 });
  await request('/auth/verify', { body: { challenge, code }, status: 400 });
  const verify = (value, status) => request('/auth/verify', { ...profile, body: { challenge, code: value }, status });
  await verify(code === '123456' ? '123455' : '123456', 400);
  await verify(code, 201);
  assert.equal((await request('/auth/google/profile', profile)).data.email, undefined);
  await verify(code, 400);
  const saved = await user();
  assert.equal(saved.displayName, 'Sam Test');
  assert.ok(saved.verifiedAt);
  assert.equal(saved.pendingApproval, undefined);
  const login = await request('/auth/login', { body });
  assert.equal((await dashboard(login)).profile.displayName, 'Sam Test');
});

test('OTP attempts, expiry and resend invalidate old codes', async () => {
  const email = 'again@example.test';
  const profile = await consent('profile', undefined, 'another');
  const { profileId } = (await request('/auth/google/profile', profile)).data;
  const { data } = await request('/auth/register', { ...profile, body: { profileId, password }, status: 202 });
  assert.equal(data.email, email);
  const { challenge } = data;
  const code = messages().find(m => m.to === email).text.match(/\b\d{6}\b/)[0];
  for (let i = 0; i < 5; i++) {
    await request('/auth/verify', { ...profile, body: { challenge, code: code === '111111' ? '222222' : '111111' }, status: 400 });
  }
  await request('/auth/verify', { ...profile, body: { challenge, code }, status: 400 });
  const records = mongoose.connection.db.collection('verifications');
  await records.updateOne({ email }, { $set: { resendAt: new Date(0) } });
  const next = (await request('/auth/resend', { ...profile, body: { challenge }, status: 202 })).data;
  assert.notEqual(next.challenge, challenge);
  await request('/auth/verify', { ...profile, body: { challenge, code }, status: 400 });
  await records.updateOne({ email }, { $set: { expires: new Date(0) } });
  const fresh = messages().filter(m => m.to === email).at(-1).text.match(/\b\d{6}\b/)[0];
  await request('/auth/verify', { ...profile, body: { challenge: next.challenge, code: fresh }, status: 400 });
});

const forgot = email => request('/auth/forgot-password', { body: { email }, status: 202 });
const resetLetters = email => messages().filter(m => m.to === email && m.subject === 'Lotline password reset code');
async function getResetCode(email) {
  const before = resetLetters(email).length;
  await forgot(email);
  await waitUntil(() => resetLetters(email).length > before, 'reset email');
  return resetLetters(email).at(-1).text.match(/\b\d{8}\b/)[0];
}

test('forgotten password can be reset once, revoking prior sessions and sockets', async t => {
  const existing = await account('recover');
  const { email } = existing;
  const { socket } = await connect(t, existing);
  const code = await getResetCode(email);
  const unknown = await forgot('unknown@example.test');
  const duplicate = await forgot(' RECOVER@example.test ');
  assert.deepEqual(unknown.data, duplicate.data);
  assert.deepEqual(Object.keys(unknown.data), ['message']);
  const body = { email, code, password: randomUUID() };
  await request('/auth/reset-password', { body: { ...body, password: 'short' }, status: 400 });
  await request('/auth/reset-password', { body: { ...body, code: code.slice(0, 6) }, status: 400 });
  assert.equal((await request('/auth/me', existing)).data.email, email);
  const submit = () => fetch(base + '/api/auth/reset-password', { method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const results = await Promise.all([submit(), submit()]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
  await waitUntil(() => !socket.connected, 'socket revocation');
  assert.equal((await request('/auth/me', existing)).data.email, null);
  await request('/auth/reset-password', { body, status: 400 });
  await request('/auth/login', { body: { email, password }, status: 401 });
  const fresh = await request('/auth/login', { body: { email, password: body.password } });
  assert.equal(fresh.data.email, email);
  assert.equal(resetLetters(email).length, 1);
  assert.equal(resetLetters('unknown@example.test').length, 0);
  const notice = await mongoose.connection.db.collection('mailjobs').findOne({ to: email });
  assert.ok(notice?.subject === 'Lotline - Password reset' ||
    messages().some(m => m.to === email && m.subject === 'Lotline - Password reset'));
});

test('reset codes expire, respect attempt limits, and cannot override a later password change or suspension', async () => {
  const email = 'reset-limits@example.test';
  const users = mongoose.connection.db.collection('users');
  const records = mongoose.connection.db.collection('passwordresets');
  await users.insertOne({ email, passwordHash: (await users.findOne({ email: seller.email })).passwordHash });
  const retry = async () => {
    await records.updateOne({ email }, { $set: { resendAt: new Date(0) } });
    return getResetCode(email);
  };
  const rejected = code => request('/auth/reset-password', { body: { email, password: randomUUID(), code }, status: 400 });
  const code = await getResetCode(email);
  const ticket = await records.findOne({ email });
  assert.equal(ticket.code, undefined);
  assert.equal(ticket.digest.length, 64);
  for (let i = 0; i < 5; i++) await rejected(code === '11111111' ? '22222222' : '11111111');
  await rejected(code);
  const next = await retry();
  if (code !== next) await rejected(code);
  await records.updateOne({ email }, { $set: { expires: new Date(0) } });
  await rejected(next);
  const stale = await retry();
  await users.updateOne({ email }, { $inc: { sessionVersion: 1 } });
  await rejected(stale);
  const last = await retry();
  await users.updateOne({ email }, { $set: { suspended: true } });
  await rejected(last);
  await forgot(email);
  await request('/auth/forgot-password', { body: { email }, status: 429 });
  assert.equal(resetLetters(email).length, 4);
  assert.equal((await users.findOne({ email })).suspended, true);
});

test('health, session lookup, guest access and invalid credentials', async () => {
  assert.equal((await request('/health')).data.database, 'connected');
  assert.equal((await request('/auth/me')).data.email, null);
  assert.equal((await request('/auth/me', seller)).data.email, seller.email);
  await request('/orders', { status: 401 });
  await request('/dashboard', { status: 401 });
  assert.deepEqual((await dashboard(seller)).stats, {
    open: 0, active: 0, won: 0, sales: 0, salesCents: 0,
  });
  await request('/auth/login', { body: { email: alice.email, password: 'wrong' }, status: 401 });
});

test('duplicate registration is rejected', async () => {
  const profile = await consent('profile');
  const { profileId } = (await request('/auth/google/profile', profile)).data;
  await request('/auth/register', { ...profile, body: { profileId, password }, status: 409 });
});

test('a write from an unapproved browser origin is refused', async () => {
  const response = await fetch(base + '/api/auth/logout', {
    method: 'POST', headers: { Origin: 'https://other.example.test', Cookie: alice.cookie },
  });
  assert.equal(response.status, 403);
  assert.equal((await request('/auth/me', alice)).data.email, alice.email);
});

test('REST bids update guests publicly and notify only the seller and affected bidders', async t => {
  const id = await publish('auction');
  const owner = await connect(t, seller);
  const first = await connect(t, alice, 'joined', { accountEmail: alice.email });
  const second = await connect(t, bob);
  const unrelated = await connect(t, viewer);
  const stale = await connect(t, seller, 'account-mismatch', { accountEmail: alice.email });
  const guest = await connect(t, null, 'guest');
  const sync = await guest.socket.timeout(3000).emitWithAck('auctions:watch', [id]);
  assert.equal(sync.auctions[0].bidCount, 0);

  await bid(id, null, 1000, randomUUID(), 401);
  await bid(id, seller, 1000, randomUUID(), 403);
  await bid(id, alice, 900, randomUUID(), 409);
  const key = randomUUID();
  const accepted = await bid(id, alice, 1000, key);
  await waitUntil(() => first.alerts.length && owner.alerts.length, 'first bid');
  assert.deepEqual((await bid(id, alice, 1000, key, 200)).data, accepted.data);
  await bid(id, alice, 1100, key, 409);
  await bid(id, alice, 1100);
  await waitUntil(() => first.alerts.length >= 2 && owner.alerts.length >= 2, 'self raise');
  const leading = await dashboard(alice, '?view=active');
  assert.equal(leading.stats.active, 1);
  assert.equal(leading.rows.length, 1);
  assert.equal(leading.rows[0].status, 'Leading');
  assert.equal(leading.rows[0].amountCents, 1100);
  await bid(id, bob, 1200);
  await waitUntil(() => first.alerts.length >= 3 && second.alerts.length &&
    owner.alerts.length >= 3 && guest.updates.length >= 3, 'outbid and public prices');

  assert.deepEqual(owner.alerts.map(n => n.type), ['new-bid', 'new-bid', 'new-bid']);
  assert.deepEqual(first.alerts.map(n => n.type), ['leading', 'leading', 'outbid']);
  assert.deepEqual(second.alerts.map(n => n.type), ['leading']);
  assert.deepEqual([...guest.alerts, ...unrelated.alerts, ...stale.alerts], []);
  assert.deepEqual(guest.updates, [1000, 1100, 1200].map((highestBidCents, i) => ({
    auctionId: id, highestBidCents, bidCount: i + 1,
  })));
  const listing = (await request('/listings')).data.find(item => item._id === id);
  assert.equal(listing.highestBidCents, 1200);
  assert.equal(listing.bidCount, 3);
  const outbid = await dashboard(alice, '?view=active');
  assert.equal(outbid.rows[0].status, 'Outbid');
  assert.equal(outbid.rows[0].highestBidCents, 1200);
  const bids = await dashboard(alice, '?view=bids');
  assert.deepEqual(bids.rows.map(row => row.amountCents), [1100, 1000]);
  assert.equal((await dashboard(bob, '?view=active')).rows[0].status, 'Leading');
  assert.deepEqual((await dashboard(alice)).rows, []);
});

test('logout revokes an open socket without affecting another session for the same account', async t => {
  const id = await publish('auction');
  const session = await request('/auth/login', { body: { email: seller.email, password } });
  const old = await connect(t, session);
  const current = await connect(t, seller);
  await request('/auth/logout', { cookie: session.cookie, body: {} });
  assert.equal((await request('/auth/me', { cookie: session.cookie })).data.email, null);
  await bid(id, alice, 1000);
  await waitUntil(() => old.statuses.includes('missing-session') && current.alerts.length, 'session revocation');
  assert.deepEqual(old.alerts, []);
  assert.equal(current.alerts[0].type, 'new-bid');
});

test('listing creation and sale are public, receipts are private and retries are silent', async t => {
  const clients = await Promise.all([
    connect(t, seller), connect(t, bob), connect(t, alice), connect(t, null, 'guest'),
  ]);
  const [owner, buyer, other, guest] = clients;
  const invalid = new FormData();
  for (const [field, value] of Object.entries({
    title: 'Missing image', description: 'Invalid listing', mode: 'direct', price: '10.00',
  })) invalid.set(field, value);
  await request('/listings', { cookie: seller.cookie, body: invalid, status: 400 });
  const id = await publish('direct');
  await waitUntil(() => clients.every(c => c.market.length), 'new listing');
  for (const user of [seller, bob, alice, null]) {
    const { data } = await request('/listings', user ?? {});
    const item = data.find(row => row._id === id);
    assert.equal(item.isOwner, user === seller);
    assert.equal(item.status, 'available');
  }
  const path = '/listings/' + id + '/purchase';
  await request(path, { cookie: seller.cookie, body: {}, status: 409 });
  const purchase = { cookie: bob.cookie, body: {} };
  const created = await request(path, { ...purchase, status: 201 });
  assert.deepEqual((await request(path, purchase)).data, created.data);
  await request(path, { cookie: alice.cookie, body: {}, status: 409 });
  const orders = (await request('/orders', bob)).data;
  assert.equal(orders.find(row => row.listing === id).result, 'Purchased');
  await waitUntil(() => clients.every(c => c.market.length >= 2) &&
    buyer.alerts.length && owner.alerts.length, 'committed purchase');
  for (const client of clients) {
    assert.deepEqual(client.market, [
      { kind: 'created', listingId: id }, { kind: 'sold', listingId: id },
    ]);
  }
  assert.deepEqual([...guest.alerts, ...other.alerts], []);
  for (const [user, client, type] of [[seller, owner, 'direct-sold'], [bob, buyer, 'direct-purchased']]) {
    const notes = (await history(user)).items.filter(note => note.listingId === id);
    assert.deepEqual(notes.map(n => n.type), [type]);
    assert.equal(notes[0].readAt, null);
    assert.equal(notes[0].auctionId, undefined);
    assert.deepEqual(client.alerts.map(n => n.type), [type]);
  }
  assert.equal((await history(alice)).items.some(n => n.listingId === id), false);
  assert.equal((await request('/listings')).data.find(row => row._id === id).status, 'sold');
});

const sellerPhone = '+12025550122';
const buyerPhone = '03001234567';
function share(id, user, phone, status = 200) {
  return request('/notifications/deals/' + id + '/contact', {
    cookie: user?.cookie, body: { phone }, status,
  });
}

async function verifyExchange(id, mode) {
  for (const [user, party, phone] of [
    [seller, mode === 'auction' ? 'winner' : 'buyer', buyerPhone], [bob, 'seller', sellerPhone],
  ]) {
    const notes = (await history(user)).items.filter(n => (n.listingId ?? n.auctionId) === id);
    const ready = notes.filter(n => n.type === 'contacts-ready');
    assert.equal(ready.length, 1);
    assert.equal(ready[0].readAt, null);
    assert.deepEqual(ready[0].contact, { party, phone });
    assert.equal(JSON.stringify(notes).includes(user === seller ? sellerPhone : buyerPhone), false);
    const orders = (await request('/orders', user)).data;
    assert.equal(orders.find(row => row.listing === id).contactsExchanged, true);
    assert.doesNotMatch(JSON.stringify(orders), /12025550122|03001234567/);
  }
  for (const user of [alice, viewer]) {
    const notes = (await history(user)).items.filter(n => (n.listingId ?? n.auctionId) === id);
    assert.ok(notes.every(n => !n.contact && n.type !== 'contacts-ready'));
  }
  assert.doesNotMatch(JSON.stringify((await request('/listings')).data), /12025550122|03001234567/);
}

test('direct sale exchanges private numbers only after both submit and sends one alert each', async t => {
  const id = await publish('direct');
  await share(id, seller, sellerPhone, 404);
  await request('/listings/' + id + '/purchase', { ...bob, body: {}, status: 201 });
  const owner = await connect(t, seller);
  const buyer = await connect(t, bob);
  const other = await connect(t, viewer);
  await share(id, null, buyerPhone, 401);
  await share(id, viewer, buyerPhone, 404);
  for (const bad of ['123', 'abc1234567', '1234567890123456', '00000000', 123456789]) {
    await share(id, bob, bad, 400);
  }
  assert.deepEqual((await share(id, bob, '0300 1234567')).data, { completed: false });
  const receipt = async user => (await history(user)).items.find(n => n.listingId === id);
  assert.deepEqual((await receipt(seller)).contact, { party: 'buyer', submitted: false, ready: true });
  assert.deepEqual((await receipt(bob)).contact, { party: 'seller', submitted: true, ready: false });
  assert.deepEqual((await share(id, seller, '+1 (202) 555-0122')).data, { completed: true });
  await share(id, bob, '03009999999');
  await verifyExchange(id, 'direct');
  await waitUntil(() => owner.alerts.length && buyer.alerts.length, 'contact notifications');
  for (const client of [owner, buyer]) {
    assert.deepEqual(client.alerts.map(n => n.type), ['contacts-ready']);
    assert.doesNotMatch(JSON.stringify(client.alerts), /12025550122|03001234567/);
  }
  assert.deepEqual(other.alerts, []);
});

test('competing buyers create one order, one public sale and two receipts', async t => {
  const guest = await connect(t, null, 'guest');
  const id = await publish('direct');
  const responses = await Promise.all([alice, bob].map(user =>
    fetch(base + '/api/listings/' + id + '/purchase', {
      method: 'POST', headers: { Cookie: user.cookie, Origin: origin },
    })
  ));
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  const listing = new mongoose.Types.ObjectId(id);
  const db = mongoose.connection.db;
  assert.equal(await db.collection('orders').countDocuments({ listing }), 1);
  assert.equal(await db.collection('notifications').countDocuments({ listingId: listing }), 2);
  await waitUntil(() => guest.market.length >= 2, 'public sale');
  assert.deepEqual(guest.market.map(event => event.kind), ['created', 'sold']);
});

test('a guest catches up after disconnect and the offline seller recovers the order and receipt', async t => {
  const guest = await connect(t, null, 'guest');
  let cards = [];
  const sync = startMarketSync({
    socket: guest.socket,
    load: async signal => (await fetch(base + '/api/listings', { signal })).json(),
    onRows: rows => { cards = mergeListings(cards, rows); },
    onSold: id => { cards = markSold(cards, id); },
    onError: message => assert.equal(message, ''),
  });
  t.after(() => sync.stop());
  const ids = await Promise.all([publish('direct'), publish('direct'), publish('auction')]);
  await waitUntil(() => ids.every(id => cards.some(c => c._id === id)), 'listing burst');
  assert.equal(cards.length, new Set(cards.map(c => c._id)).size);
  guest.socket.disconnect();
  const id = await publish('direct');
  await request('/listings/' + id + '/purchase', { cookie: alice.cookie, body: {}, status: 201 });
  guest.socket.connect();
  await waitUntil(() => cards.some(c => c._id === id && c.status === 'sold'), 'sold on reconnect');
  assert.ok(!guest.market.some(event => event.listingId === id));
  const orders = (await request('/orders', seller)).data;
  assert.equal(orders.find(row => row.listing === id).result, 'Sold');
  assert.equal((await history(seller)).items.find(n => n.listingId === id).type, 'direct-sold');
});

test('the worker sends one ending reminder per participant across two scans', async t => {
  const owner = await connect(t, seller);
  const bidder = await connect(t, alice);
  const other = await connect(t, viewer);
  const id = await publish('auction', 180000);
  await bid(id, alice, 1000);
  await bid(id, alice, 1100);
  const endings = alerts => alerts.filter(n => n.auctionId === id && n.type === 'ending');
  await waitUntil(() => endings(owner.alerts).length && endings(bidder.alerts).length, 'first worker scan', 15000);
  // A second listing confirms the next scan completed even on a slow machine.
  const next = await publish('auction', 180000);
  await waitUntil(() => owner.alerts.some(n => n.auctionId === next && n.type === 'ending'),
    'second worker scan', 15000);
  assert.equal(endings(owner.alerts).length, 1);
  assert.equal(endings(bidder.alerts).length, 1);
  assert.deepEqual(other.alerts, []);
  for (const user of [seller, alice]) {
    assert.equal(endings((await history(user)).items).length, 1);
  }
});

test('settlement closes bidding, announces each outcome and recovers missed results', async t => {
  const [owner, first, second, guest, away, observer] = await Promise.all([
    connect(t, seller), connect(t, alice), connect(t, bob), connect(t, null, 'guest'),
    connect(t, bob), connect(t, viewer),
  ]);
  const sold = await publish('auction');
  const unsold = await publish('auction');
  const watch = client => client.socket.timeout(3000).emitWithAck('auctions:watch', [sold, unsold]);
  const closed = [];
  guest.socket.on('auction:closed', event => closed.push(event));
  const initial = await watch(guest);
  assert.equal(initial.auctions.length, 2);
  for (const item of initial.auctions) {
    assert.ok(Date.parse(item.endsAt) > Date.parse(item.serverNow));
    assert.equal(item.biddingOpen, true);
  }
  await watch(away);
  await bid(sold, alice, 10000);
  await bid(sold, alice, 10100);
  const key = randomUUID();
  const winning = await bid(sold, bob, 11000, key);
  await waitUntil(() => first.alerts.some(n => n.type === 'outbid'), 'outbid alert');
  away.socket.disconnect();

  // Advance the two test deadlines using the same clock as bid validation.
  const ids = [sold, unsold].map(id => new mongoose.Types.ObjectId(id));
  await mongoose.connection.db.collection('listings').updateMany(
    { _id: { $in: ids } }, { $currentDate: { endsAt: true } }
  );
  await bid(sold, alice, 12000, randomUUID(), 409);
  await bid(unsold, alice, 10000, randomUUID(), 409);
  const results = client => client.alerts.filter(n => n.type.startsWith('auction-'));
  await waitUntil(() => closed.length >= 2 && results(owner).length >= 2 &&
    results(first).length && results(second).length, 'worker settlement', 15000);

  away.socket.connect();
  await waitUntil(() => away.statuses.length === 2, 'authenticated rejoin');
  assert.equal(away.statuses[1], 'joined');
  const recovered = await watch(away);
  assert.equal((await bid(sold, bob, 11000, key, 200)).data.bidId, winning.data.bidId);
  await bid(sold, alice, 12000, randomUUID(), 409);
  assert.deepEqual(closed.find(row => row.auctionId === sold), {
    auctionId: sold, status: 'sold', highestBidCents: 11000, bidCount: 3, biddingOpen: false,
  });
  assert.deepEqual(closed.find(row => row.auctionId === unsold), {
    auctionId: unsold, status: 'unsold', highestBidCents: null, bidCount: 0, biddingOpen: false,
  });
  assert.equal(closed.length, 2);
  assert.equal(recovered.auctions.length, 2);
  for (const { serverNow, endsAt, ...item } of recovered.auctions) {
    assert.ok(Date.parse(endsAt) <= Date.parse(serverNow));
    assert.deepEqual(item, closed.find(event => event.auctionId === item.auctionId));
  }
  assert.deepEqual(results(owner).map(n => n.type).sort(), ['auction-sold', 'auction-unsold']);
  assert.deepEqual(results(first).map(n => n.type), ['auction-lost']);
  assert.deepEqual(results(second).map(n => n.type), ['auction-won']);
  assert.deepEqual([...guest.alerts, ...observer.alerts, ...results(away)], []);
  const orders = mongoose.connection.db.collection('orders');
  assert.equal(await orders.countDocuments({ listing: ids[0] }), 1);
  assert.equal(await orders.countDocuments({ listing: ids[1] }), 0);
  const order = await orders.findOne({ listing: ids[0] });
  assert.equal(String(order.winningBid), winning.data.bidId);
  assert.equal(order.priceCents, 11000);
  const wins = await dashboard(bob, '?view=wins');
  assert.equal(wins.stats.won, 1);
  assert.deepEqual(wins.rows.map(row => row.listingId), [sold]);
  const closedListings = await dashboard(seller, '?filter=unsold');
  assert.ok(closedListings.rows.some(row => row.listingId === unsold));
  const sales = await dashboard(seller, '?view=sales');
  const placed = await orders.find({ seller: order.seller }).toArray();
  assert.equal(sales.stats.sales, placed.length);
  assert.equal(sales.stats.salesCents, placed.reduce((sum, row) => sum + row.priceCents, 0));
  assert.ok(sales.rows.some(row => row.listingId === sold && row.amountCents === 11000));
  for (const [user, expected] of [[seller, ['Sold', 'Unsold']], [alice, ['Outbid']], [bob, ['Won']]]) {
    const { data } = await request('/orders', user);
    assert.deepEqual(data.filter(row => [sold, unsold].includes(row.listing))
      .map(row => row.result).sort(), expected);
  }
  for (const [user, expected] of [
    [seller, ['auction-sold', 'auction-unsold']], [alice, ['auction-lost']], [bob, ['auction-won']],
  ]) {
    const { items } = await history(user);
    assert.deepEqual(items.filter(n => [sold, unsold].includes(n.auctionId) &&
      n.type.startsWith('auction-')).map(n => n.type).sort(), expected);
  }

  // A losing bidder and an unsold auction cannot start an exchange.
  await share(sold, alice, buyerPhone, 404);
  await share(unsold, seller, sellerPhone, 404);
  await Promise.all([share(sold, seller, sellerPhone), share(sold, bob, buyerPhone)]);
  await share(sold, seller, sellerPhone);
  await verifyExchange(sold, 'auction');
  await waitUntil(() => away.alerts.some(n => n.type === 'contacts-ready'), 'winner contact alert');
  assert.equal(first.alerts.some(n => n.type === 'contacts-ready'), false);
  assert.deepEqual([...guest.alerts, ...observer.alerts], []);
});

test('offline outbid, replay, read controls and private history across sessions', async t => {
  const user = await account('offline');
  await request('/notifications', { status: 401 });
  assert.deepEqual(await history(user), { items: [], unreadCount: 0, next: null });
  const auction = await publish('auction');
  const key = randomUUID();
  await bid(auction, user, 1000, key);
  await request('/auth/logout', { cookie: user.cookie, body: {} });
  await bid(auction, alice, 1200);
  await request('/notifications', { cookie: user.cookie, status: 401 });
  const login = await request('/auth/login', { body: { email: user.email, password } });
  const session = { cookie: login.cookie };
  const page = await history(session);
  assert.equal(page.unreadCount, 2);
  assert.deepEqual(page.items.map(n => n.type), ['outbid', 'leading']);
  assert.deepEqual(await history(session), page);

  const id = page.items[0].id;
  const path = '/notifications/' + id + '/read';
  await request(path, { cookie: viewer.cookie, body: { read: true }, status: 404 });
  await request('/notifications/read-all', { cookie: viewer.cookie, body: { through: id }, status: 404 });
  assert.deepEqual((await history(viewer)).items, []);
  assert.deepEqual(await history(session), page);

  const tab = await connect(t, session);
  let changes = 0;
  tab.socket.on('inbox:changed', () => changes++);
  await request(path, { ...session, body: { read: true } });
  await waitUntil(() => changes === 1, 'read status sync');
  assert.equal((await history(session)).unreadCount, 1);
  await request(path, { ...session, body: { read: false } });
  await waitUntil(() => changes === 2, 'unread status sync');
  assert.deepEqual(await history(session), page);
  await request('/notifications/read-all', { ...session, body: { through: id } });
  const read = await history(session);
  assert.equal(read.unreadCount, 0);
  assert.ok(read.items.every(n => n.readAt));
  await bid(auction, session, 1000, key, 200);
  assert.deepEqual(await history(session), read);
});

test('read-all covers older pages and leaves a newer bid unread', async () => {
  const user = await account('pages');
  const auction = await publish('auction');
  for (let i = 0; i < 21; i++) await bid(auction, user, 1000 + i * 100);
  const first = await history(user);
  assert.equal(first.items.length, 20);
  assert.equal(first.unreadCount, 21);
  const older = await history(user, first.next);
  assert.equal(older.items.length, 1);
  assert.equal(older.unreadCount, 21);
  assert.equal(older.next, null);
  assert.equal(new Set([...first.items, ...older.items].map(n => n.id)).size, 21);
  await bid(auction, user, 3100);
  const { data } = await request('/notifications/read-all', {
    cookie: user.cookie, body: { through: first.items[0].id },
  });
  assert.equal(data.updated, 21);
  const latest = await history(user);
  assert.equal(latest.unreadCount, 1);
  assert.equal(latest.items[0].readAt, null);
  assert.notEqual(latest.items[0].id, first.items[0].id);
  assert.ok((await history(user, latest.next)).items.every(n => n.readAt));
});

test('dashboard filters and pagination stay scoped, statistics include every page', async () => {
  const ids = [];
  for (let i = 0; i < 9; i++) ids.push(await publish('direct', undefined, viewer));
  const auction = await publish('auction', 3600000, viewer);
  await request('/listings/' + ids[0] + '/purchase', { cookie: alice.cookie, body: {}, status: 201 });
  const first = await dashboard(viewer);
  const second = await dashboard(viewer, '?view=listings&page=2');
  assert.equal(first.rows.length, 8);
  assert.equal(first.hasMore, true);
  assert.equal(second.hasMore, false);
  assert.deepEqual([...first.rows, ...second.rows].map(row => row.listingId), [...ids, auction].reverse());
  assert.deepEqual(second.stats, { open: 9, active: 0, won: 0, sales: 1, salesCents: 1000 });
  for (const [filter, expected] of [
    ['live', [auction]], ['available', ids.slice(1).reverse()], ['sold', [ids[0]]], ['unsold', []],
  ]) {
    const page = await dashboard(viewer, '?filter=' + filter);
    assert.deepEqual(page.rows.map(row => row.listingId), expected);
    assert.deepEqual(page.stats, second.stats);
  }
  const purchases = await dashboard(alice, '?view=purchases');
  assert.ok(purchases.rows.every(row => row.mode === 'direct'));
  assert.equal(purchases.rows[0].listingId, ids[0]);
  assert.ok(!(await dashboard(bob, '?view=purchases')).rows.some(row => row.listingId === ids[0]));
});

test('display names persist, password rotation revokes all sessions and live sockets', async t => {
  const credentials = { email: viewer.email, password };
  const second = await request('/auth/login', { body: credentials });
  const firstTab = await connect(t, viewer);
  const secondTab = await connect(t, second);
  let profileChanged = false;
  secondTab.socket.on('profile:changed', () => { profileChanged = true; });
  const updated = await request('/dashboard/profile', {
    cookie: viewer.cookie, body: { displayName: '  Morgan Lee  ' },
  });
  await waitUntil(() => profileChanged, 'profile change in another session');
  assert.equal(updated.data.profile.displayName, 'Morgan Lee');
  assert.equal((await dashboard(second)).profile.displayName, 'Morgan Lee');
  const path = '/dashboard/password';
  const newPassword = randomUUID();
  const change = (currentPassword, next, status) => request(path, {
    cookie: viewer.cookie, status, body: { currentPassword, newPassword: next },
  });
  await change('incorrect', newPassword, 403);
  await change(password, password, 400);
  let expired = 0;
  for (const tab of [firstTab, secondTab]) tab.socket.on('account:expired', () => expired++);
  assert.deepEqual((await change(password, newPassword, 200)).data, { signedOut: true });
  await waitUntil(() => expired === 2 && !firstTab.socket.connected && !secondTab.socket.connected,
    'both private sockets revoked');
  await connect(t, second, 'Session expired. Sign in again.');
  await request('/dashboard', { cookie: viewer.cookie, status: 401 });
  await request('/orders', { cookie: second.cookie, status: 401 });
  await request('/auth/login', { body: credentials, status: 401 });
  const fresh = await request('/auth/login', { body: { email: viewer.email, password: newPassword } });
  assert.equal((await dashboard(fresh)).profile.displayName, 'Morgan Lee');
  await connect(t, fresh);
  assert.equal((await dashboard(seller)).profile.email, seller.email);
});

test('the password attempt limit applies per account', async () => {
  for (let i = 1; i <= 6; i++) {
    await request('/dashboard/password', { cookie: alice.cookie, body: {}, status: i <= 5 ? 400 : 429 });
  }
  await request('/dashboard/password', { cookie: bob.cookie, body: {}, status: 400 });
});

test('equal simultaneous bids commit once and invalid amounts leave the price unchanged', async () => {
  const id = await publish('auction');
  for (const amount of [0, -1, 1000.5, '1000']) await bid(id, alice, amount, randomUUID(), 400);
  const statuses = await Promise.all([alice, bob].map(async user => {
    const response = await fetch(base + '/api/auctions/' + id + '/bids', {
      method: 'POST', headers: { Origin: origin, Cookie: user.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountCents: 1000, requestId: randomUUID() }),
    });
    await response.text();
    return response.status;
  }));
  assert.deepEqual(statuses.sort(), [201, 409]);
  const item = (await request('/listings')).data.find(row => row._id === id);
  assert.equal(item.bidCount, 1);
  assert.equal(item.highestBidCents, 1000);
  assert.equal(await mongoose.connection.db.collection('bids').countDocuments({
    auction: new mongoose.Types.ObjectId(id),
  }), 1);
});

test('moderation protects roles, hides and restores safely, and preserves bids', async () => {
  const admin = approver;
  const users = mongoose.connection.db.collection('users');
  await users.updateOne({email: admin.email}, {$set:{admin:true}});
  const queue = '/moderation?view=pending';
  await request(queue, {status:401});
  await request(queue, {...alice, status:403});
  const report = (id, user, status = 201) => request('/moderation/' + id + '/report',
    {...user, body:{reason:'Incorrect description'}, status});
  const decide = (id, version, action, status = 200, user = admin) =>
    request('/moderation/' + id + '/decision', {...user, body:{action, version, note:'Checked content'}, status});
  const id = await publish('direct');
  await report(id, seller, 409);
  await report(id, alice);
  await report(id, alice, 409);
  await decide(id, 2, 'hide', 403, alice);
  await report(id, bob);
  await decide(id, 2, 'hide', 409);
  const pending = (await request(queue, admin)).data.items.find(row => row._id === id);
  assert.equal(pending.reports.length, 2);
  const publicItem = async () => (await request('/listings')).data.find(row => row._id === id);
  assert.equal((await publicItem()).reports, undefined);
  await decide(id, 3, 'hide');
  assert.equal(await publicItem(), undefined);
  assert.equal((await fetch(base + '/api/listings/' + id + '/image')).status, 404);
  await request('/listings/' + id + '/purchase', {...bob, body:{}, status:409});
  await decide(id, 4, 'restore');
  assert.equal((await publicItem()).status, 'available');
  const history = (await request('/moderation?view=history', admin)).data.items.find(row => row._id === id);
  assert.deepEqual(history.decisions.map(d => d.action), ['approve','hide','restore']);
  assert.equal(history.decisions[1].reports.length, 2);
  const auction = await publish('auction');
  await report(auction, alice);
  await decide(auction, 2, 'hide');
  await bid(auction, bob, 1000, randomUUID(), 409);
  await decide(auction, 3, 'restore');
  await report(auction, alice);
  await bid(auction, bob, 1000);
  await decide(auction, 5, 'hide', 409);
  await decide(auction, 5, 'dismiss');
  await users.updateOne({email: admin.email}, {$set:{admin:false}});
  await request(queue, {...admin, status:403});
  await users.updateOne({email: admin.email}, {$set:{admin:true}});
});

test('admin-only stats and review, private submissions and account suspension', async () => {
  const id = await publish('direct', 3600000, seller, false);
  assert.ok(!(await request('/listings')).data.some(item => item._id === id));
  assert.equal((await fetch(base + '/api/listings/' + id + '/image')).status, 404);
  const stats = (await request('/moderation/stats', approver)).data;
  assert.ok(stats.approvals >= 1);
  await request('/moderation/stats', { ...alice, status: 403 });
  const queue = (await request('/moderation?view=approvals', approver)).data;
  assert.ok(queue.items.some(item => item._id === id && item.seller.email === seller.email));
  const decision = { action: 'reject', note: 'Add a clear photo', version: 0 };
  await request('/moderation/' + id + '/decision', { ...seller, body: decision, status: 403 });
  await request('/moderation/' + id + '/decision', { ...approver, body: decision });
  const mine = (await request('/listings/mine', seller)).data;
  assert.equal(mine.find(i => i.id === id).reason, decision.note);
  const user = bob;
  const rows = (await request('/moderation/users?q=bob', approver)).data.items;
  assert.equal(rows.length, 1);
  assert.ok(!('passwordHash' in rows[0]));
  const path = '/moderation/users/' + rows[0]._id;
  const body = { action: 'suspend', version: 0, note: 'Test' };
  await request(path, { ...alice, body, status: 403 });
  await request(path, { ...approver, body });
  await request(path, { ...approver, body, status: 409 });
  await request('/listings/mine', { ...user, status: 401 });
  await request('/auth/login', { body: { email: user.email, password }, status: 403 });
  await request(path, { ...approver, body: { ...body, action: 'reinstate', version: 1 } });
  await request('/auth/login', { body: { email: user.email, password } });
  await waitUntil(() => messages().some(m => m.to === user.email && m.subject.endsWith('Account reinstated')),
    'reinstatement mail', 25000);
  const suspended = messages().filter(m => m.to === user.email && m.subject.endsWith('Account suspended'));
  assert.equal(suspended.length, 1);
  assert.ok(!suspended[0].text.includes(body.note));
  assert.ok(messages().some(m => m.to === seller.email && m.subject.endsWith('Listing approved')));
  const admin = (await request('/moderation/users?q=approver', approver)).data.items[0];
  await request('/moderation/users/' + admin._id, { ...approver, body, status: 409 });
});
