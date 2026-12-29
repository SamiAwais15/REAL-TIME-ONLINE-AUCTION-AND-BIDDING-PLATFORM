// Uses fake records and mocked model calls. Does not open a database connection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import mongoose from 'mongoose';
import { User } from '../src/auth.js';
import { Bid } from '../src/auctions.js';
import { Listing } from '../src/listings.js';
import { Order } from '../src/sales.js';
import { bidStatus, parseDashboard } from '../src/dashboardData.js';
import { installDashboard, sessionMatches, validName, validPassword } from '../src/dashboard.js';

test('Default page and supported filters', () => {
  assert.deepEqual(parseDashboard({}), { view:'listings', page:1, filter:'all' });
  assert.equal(parseDashboard({ view:'listings', filter:'live', page:'2' }).page, 2);
  for (const view of ['active','bids','wins','purchases','sales']) assert.equal(parseDashboard({view}).view, view);
});

test('No arbitrary account, invalid page or mismatched filter', () => {
  for (const query of [{ page:'-1' }, { page:'2.1' }, { view:'admin' }, { view:'wins', filter:'sold' },
    { userId:'someone' }, { filter:['all'] }, { page:'0' }]) assert.equal(parseDashboard(query), null);
});

test('Active bid status and deadline boundary', () => {
  const lot = { status:'active', endsAt:new Date(20), highestBidCents:1500 };
  assert.equal(bidStatus(1500, lot, new Date(19)), 'Leading');
  assert.equal(bidStatus(1300, lot, new Date(19)), 'Outbid');
  assert.equal(bidStatus(1500, lot, new Date(20)), 'Finalizing');
});

test('Only the highest accepted bid wins', () => {
  const lot = { status:'sold', highestBidCents:2200 };
  assert.equal(bidStatus(2200, lot, new Date()), 'Won');
  assert.equal(bidStatus(2000, lot, new Date()), 'Outbid');
  assert.equal(bidStatus(1500, null, new Date()), 'Unavailable');
});

test('Display name rejects blanks, control characters and oversized values', () => {
  assert.ok(validName('Zoë'));
  for (const name of ['  ', 'X\nY', 'x'.repeat(51), null, { $set:true }]) assert.equal(validName(name),false);
});

test('Password limits account for the bcrypt byte limit', () => {
  assert.ok(validPassword('a'.repeat(12)));
  assert.ok(validPassword('a'.repeat(72)));
  assert.equal(validPassword('a'.repeat(11)), false);
  assert.equal(validPassword('é'.repeat(37)), false);
});

test('Existing accounts start at version zero and previous sessions can be revoked', () => {
  const account = { email:'test@example.test' };
  assert.equal(sessionMatches(account, account),true);
  assert.equal(sessionMatches({ ...account, sessionVersion: 1 }, account),false);
  assert.equal(sessionMatches(account, {email:'different@example.test'}),false);
  assert.equal(sessionMatches(null, account),false);
});

const me = new mongoose.Types.ObjectId();
const owner = { _id: me, email:'owner@example.test', displayName:'Morgan', sessionVersion:0,
  passwordHash:'must stay private', createdAt:new Date() };

async function setup(t) {
  const app = express();
  for (const model of [Listing, Bid, Order]) t.mock.method(model.collection,'createIndex',async () => null);
  t.mock.method(User, 'findById', () => ({select:()=>({lean:async()=>owner})}));
  t.mock.method(Listing, 'aggregate', async () => []);
  t.mock.method(Order, 'aggregate', async () => []);
  t.mock.method(Bid, 'aggregate', async () => []);
  t.mock.method(Order, 'countDocuments', async () => 0);
  const old = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = 'http://localhost:5173';
  app.use(express.json());
  app.use((req,res,next)=>{
    req.session = req.get('x-test-guest') ? {} : { userId:String(me), email:owner.email };
    next();
  });
  await installDashboard(app,{use() {}});
  const server = app.listen(0,'127.0.0.1');
  t.after(() => {
    server.close(); server.closeAllConnections();
    if (old === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = old;
  });
  await once(server,'listening');
  return (path = '', body, headers={}) => fetch('http://127.0.0.1:'+server.address().port+'/api/dashboard'+path, {
    method:body?'POST':'GET', headers:{'Content-Type':'application/json', Origin:process.env.APP_ORIGIN, ...headers},
    body: body ? JSON.stringify(body) : undefined,
  });
}

test('Guest and stale-tab access fails', async t => {
  const request = await setup(t);
  assert.equal((await request('', null, {'x-test-guest':'yes'})).status,401);
  assert.equal((await request('', null, {'X-Dashboard-Account':'other'})).status,409);
});

test('No password, version or private user ID in response', async t => {
  const request = await setup(t);
  const response = await request();
  assert.equal(response.status,200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const data = await response.json();
  assert.deepEqual(Object.keys(data.profile).sort(), ['displayName','email','joined']);
  assert.equal(data.stats.salesCents,0);
  assert.deepEqual(data.rows,[]);
});

test('All six page queries are scoped to the session user', async t => {
  const request = await setup(t);
  for (const [view, model, field] of [
    ['listings', Listing, 'seller'], ['active', Bid, 'bidder'], ['bids', Bid, 'bidder'],
    ['wins', Order, 'buyer'], ['purchases', Order, 'buyer'], ['sales', Order, 'seller'],
  ]) {
    const count = model.aggregate.mock.calls.length;
    assert.equal((await request('?view='+view)).status,200);
    const match = model.aggregate.mock.calls[count].arguments[0][0].$match;
    assert.deepEqual(match[field], me);
    if (view === 'wins') assert.equal(match.mode, 'auction');
    if (view === 'purchases') assert.equal(match.mode, 'direct');
  }
});

test('Block unwanted profile fields, invalid origins and short passwords', async t => {
  const request = await setup(t);
  assert.equal((await request('/profile',{displayName:'Morgan', role:'admin'})).status,400);
  assert.equal((await request('/profile',{displayName:'Morgan'},{Origin:'http://example.test'})).status,403);
  assert.equal((await request('/password',{currentPassword:'test',newPassword:'short'})).status,400);
});
