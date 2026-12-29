import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bid } from '../src/auctions.js';
import { auctionRoom } from '../src/auctionRooms.js';
import { publishAuctionResult } from '../src/auctionResults.js';

const result = {
  auctionId: '0123456789abcdef01234567', title: 'Test clock',
  status: 'sold', highestBidCents: 1750, bidCount: 3,
  seller: 'seller', winner: 'winner',
};

function harness(expired = false) {
  const broadcasts = [];
  const messages = [];
  const io = {
    to: room => ({ emit: (event, data) => broadcasts.push({ room, event, data }) }),
    in: room => ({
      async fetchSockets() {
        const userId = room.slice('user:'.length);
        const email = userId + '@example.test';
        const sessionStore = {
          get(id, cb) {
            cb(null, { userId, email, cookie: { expires: new Date(expired ? 0 : Date.now() + 10000) } });
          },
        };
        return [{
          connected: true,
          request: { sessionStore, sessionID: 'test', session: { userId, email } },
          leave: () => {},
          emit: (event, data) => messages.push({ room, event, data }),
        }];
      },
    }),
  };
  return { io, broadcasts, messages };
}

function fakeParticipants(t) {
  t.mock.method(Bid, 'distinct', async (field, filter) => {
    assert.equal(field, 'bidder');
    assert.equal(filter.auction, result.auctionId);
    assert.deepEqual(filter.bidder.$nin, ['winner', 'seller']);
    return ['other'];
  });
}

test('Public close event has only public fields and uses the right room', async t => {
  fakeParticipants(t);
  const { io, broadcasts } = harness();
  await publishAuctionResult(io, result);
  assert.deepEqual(broadcasts, [{
    room: auctionRoom(result.auctionId), event: 'auction:closed',
    data: { auctionId: result.auctionId, status: 'sold', highestBidCents: 1750,
      bidCount: 3, biddingOpen: false },
  }]);
});

test('Each recipient gets the correct type, amount and stable ID', async t => {
  fakeParticipants(t);
  const { io, messages } = harness();
  await publishAuctionResult(io, result);
  assert.deepEqual(messages.map(m => [m.room, m.data.type]).sort(), [
    ['user:other', 'auction-lost'], ['user:seller', 'auction-sold'], ['user:winner', 'auction-won'],
  ]);
  for (const { event, data } of messages) {
    assert.equal(event, 'notification:new');
    assert.equal(data.id, 'result:' + result.auctionId + ':' + data.type);
    assert.ok(data.message.includes('$17.50'));
  }
});

test('An auction without bids has no winner and only alerts the seller', async () => {
  const { io, messages, broadcasts } = harness();
  await publishAuctionResult(io, { ...result, status: 'unsold', winner: null,
    highestBidCents: null, bidCount: 0 });
  assert.equal(broadcasts[0].data.highestBidCents, null);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].room, 'user:seller');
  assert.equal(messages[0].data.type, 'auction-unsold');
});

test('Expired sessions receive no private results', async t => {
  fakeParticipants(t);
  const { io, messages } = harness(true);
  await publishAuctionResult(io, result);
  assert.equal(messages.length, 3);
  for (const { event, data } of messages) {
    assert.equal(event, 'notification:status');
    assert.equal(data, 'missing-session');
  }
});
