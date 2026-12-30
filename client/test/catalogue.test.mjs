import test from 'node:test';
import assert from 'node:assert/strict';
import { countdown, results, money } from '../src/catalogue.js';

const auction = { _id: 'aa100234', title: 'Camera', description: 'Silver', priceCents: 300, highestBidCents: 499,
  mode: 'auction', status: 'active', biddingOpen: true, deadline: 2400, bidCount: 2 };
const available = { _id: 'bb100235', title: 'Watch', description: 'Steel', priceCents: 400, mode: 'direct', status: 'available' };
const sold = { ...available, _id: 'cc100236', status: 'sold' };
const rows = [available, auction, sold];
const search = filters => results(rows, { now: 1000, saved: [], query: '', ...filters });

test('bid values show cents without unnecessary zeros', () => {
  assert.equal(money(499), '$4.99');
  assert.equal(money(400), '$4');
  assert.deepEqual(search({low: '4.50', high: '4.99'}), [auction]);
});

test('timer and filters close at the server-derived deadline', () => {
  assert.equal(countdown(2400, 2399), '00:00:01');
  assert.equal(countdown(2400, 2600), '00:00:00');
  assert.deepEqual(search({tab:'Live auctions'}), [auction]);
  assert.deepEqual(search({tab:'Live auctions', now:2400}), []);
  assert.deepEqual(search({tab:'Closed', now:2400}), [auction, sold]);
  assert.deepEqual(search({tab:'Buy now'}), [available]);
});

test('watchlist search matches description and lot number', () => {
  assert.deepEqual(search({ watching:true, saved:[sold._id], query:' Steel '}), [sold]);
  assert.deepEqual(search({ query:'100234' }), [auction]);
  assert.deepEqual(search({ watching:true }), []);
});

test('sorting leaves the original server order intact', () => {
  assert.equal(search({sort:'Ending soon'})[0], auction);
  assert.equal(search({sort:'Highest price'})[0], auction);
  assert.equal(search({sort:'Most bids'})[0], auction);
  assert.deepEqual(rows, [available, auction, sold]);
});
