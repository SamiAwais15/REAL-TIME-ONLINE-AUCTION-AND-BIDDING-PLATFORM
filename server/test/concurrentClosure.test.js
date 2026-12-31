import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { testUri } from '../testUri.js';
import { Bid } from '../src/auctions.js';
import { Listing } from '../src/listings.js';
import { closeDueAuctions, Order } from '../src/sales.js';

test('competing and repeated scans commit a single order and publish one close event per auction', async t => {
  // Use a separate database so the running API worker cannot win this race.
  const database = 'closure_test_' + randomUUID().replaceAll('-', '');
  await mongoose.connect(testUri(database), { serverSelectionTimeoutMS: 5000 });
  t.after(async () => {
    try {
      if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
    }
  });
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  assert.ok(hello.setName, 'Start a local MongoDB replica set for transaction tests.');
  await Promise.all([Listing.init(), Bid.init(), Order.init()]);
  const seller = new mongoose.Types.ObjectId();
  const bidder = new mongoose.Types.ObjectId();
  const item = {
    seller, mode: 'auction', status: 'active', endsAt: new Date(0),
    priceCents: 1000, description: 'Test item', image: Buffer.from('test'),
  };
  const sold = await Listing.create({ ...item, title: 'Watch', bidCount: 1 });
  const unsold = await Listing.create({ ...item, title: 'Ring' });
  await Bid.create({ auction: sold._id, bidder, amountCents: 1500, requestId: randomUUID() });
  const events = [];
  const io = {
    to: () => ({ emit: (name, payload) => events.push([name, payload.auctionId]) }),
    in: () => ({ fetchSockets: async () => [] }),
  };
  await Promise.all(Array.from({ length: 4 }, () => closeDueAuctions(io)));
  await closeDueAuctions(io);
  assert.deepEqual(events.sort(), [
    ['auction:closed', sold.id], ['auction:closed', unsold.id],
  ].sort());
  assert.equal(await Order.countDocuments(), 1);
  const order = await Order.findOne({ listing: sold._id });
  assert.equal(String(order.buyer), String(bidder));
  assert.equal(order.priceCents, 1500);
  assert.equal((await Listing.findById(unsold._id)).status, 'unsold');
});
