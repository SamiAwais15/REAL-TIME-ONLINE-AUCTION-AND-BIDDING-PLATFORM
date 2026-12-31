import { Router } from 'express';
import mongoose from 'mongoose';
import { emitAlerts, notifyUser } from './notifications.js';
import { announceListing, purchaseAlerts } from './marketplace.js';
import { publishAuctionResult, resultAlerts } from './auctionResults.js';
import { saveAlerts } from './inboxStore.js';

import { requireUser } from './auth.js';
import { Listing } from './listings.js';
import { Bid } from './auctions.js';

const id = mongoose.Schema.Types.ObjectId;

const orderSchema = new mongoose.Schema({

  listing: {
    type: id,
    ref: 'Listing',
    required: true,
    unique: true,
  },

  seller: {
    type: id,
    ref: 'User',
    required: true,
    index: true,
  },

  buyer: {
    type: id,
    ref: 'User',
    required: true,
    index: true,
  },

  title: {
    type: String,
    required: true,
  },

  mode: {
    type: String,
    enum: ['auction', 'direct'],
    required: true,
  },

  priceCents: {
    type: Number,
    required: true,
    min: 1,
  },

  winningBid: {
    type: id,
    ref: 'Bid',
  },

  status: {
    type: String,
    default: 'placed',
  },

  // Consent and contact details are specific to this order.
  sellerPhone: { type: String, select: false },
  buyerPhone: { type: String, select: false },

}, {
  timestamps: true,
});

export const Order = mongoose.model('Order', orderSchema);

export const sales = Router();

function createOrder(item, buyer, priceCents, session) {

  const order = new Order({
    listing: item._id,

    seller: item.seller,

    buyer,

    title: item.title,

    mode: item.mode,

    priceCents,

    winningBid: item.highestBid,
  });

  return order.save({ session });
}

const due = {

  mode: 'auction',

  status: 'active',

  endsAt: {
    $type: 'date',
  },

  $expr: {
    $lte: ['$endsAt', '$$NOW'],
  },
};

async function closeAuction(listing) {
  return mongoose.connection.transaction(async session => {
    const top = await Bid.findOne({ auction: listing })
      .sort({ amountCents: -1 }).session(session).lean();

    // Only the transaction that changes an active listing may create an
    // order or return a result. A competing scan retries against the new status.
    const item = await Listing.findOneAndUpdate(
      { _id: listing, ...due },
      {
        $set: {
          status: top ? 'sold' : 'unsold',
          highestBid: top?._id ?? null,
          highestBidCents: top?.amountCents ?? null,
        },
        $currentDate: { closedAt: true },
      },
      { session, returnDocument: 'after' }
    );
    if (!item) return null;
    if (top) await createOrder(item, top.bidder, top.amountCents, session);
    const result = {
      auctionId: String(item._id),
      status: item.status,
      highestBidCents: item.highestBidCents,
      bidCount: item.bidCount ?? 0,
      seller: String(item.seller),
      winner: top ? String(top.bidder) : null,
      title: item.title,
    };
    const alerts = await resultAlerts(result, session);
    await saveAlerts(alerts, session);
    return { ...result, alerts };
  });
}

export async function closeDueAuctions(io) {

  const cursor = Listing.find(due)
    .select('_id')
    .lean()
    .cursor();

  for await (const item of cursor) {
    let result;
    try {
      result = await closeAuction(item._id);
    } catch (error) {
      console.error('Could not close auction:', item._id, error.message);
      continue;
    }
    // Socket events must never run inside a retryable transaction.
    if (!result || !io) continue;
    try {
      await publishAuctionResult(io, result);
    } catch (error) {
      console.error('Auction closed but broadcast failed:', item._id, error.message);
    }
  }
}

const reminded = new Set();

async function sendReminders(io) {

  const soon = await Listing.find({

    mode: 'auction',

    status: 'active',

    $expr: {

      $and: [

        {
          $gt: ['$endsAt', '$$NOW'],
        },

        {
          $lte: [
            '$endsAt',
            {
              $add: ['$$NOW', 300000],
            },
          ],
        },

      ],

    },

  })
    .select('seller title endsAt')
    .lean();

  const active = new Set();

  for (const item of soon) {

    // Identify participating bidders

    const bidders = await Bid.distinct(
      'bidder',
      {
        auction: item._id,
      }
    );

    // Include the seller and remove duplicates

    const users = new Set(
      [item.seller, ...bidders].map(String)
    );

    for (const user of users) {

      const id =
        'ending:' +
        item._id +
        ':' +
        item.endsAt.getTime();

      const key = id + ':' + user;

      active.add(key);

      if (reminded.has(key)) {
        continue;
      }

      const delivered = await notifyUser(

        io,

        user,

        {
          id,

          type: 'ending',

          auctionId: String(item._id),

          message:
            'Ending in 5 minutes or less · ' +
            item.title,
        }

      );

      if (delivered) {
        reminded.add(key);
      }

    }

  }

  // Remove records for auctions outside the reminder window

  for (const key of reminded) {

    if (!active.has(key)) {
      reminded.delete(key);
    }

  }

}

export async function startWorker(io) {

  try {

    await closeDueAuctions(io);

  } catch (error) {

    console.error(
      'Auction scan failed:',
      error.message
    );

  }

  try {

    await sendReminders(io);

  } catch (error) {

    console.error(
      'Auction reminder failed:',
      error.message
    );

  } finally {

    setTimeout(() => {

      startWorker(io);

    }, 10000);

  }

}

sales.post(
  '/listings/:id/purchase',
  requireUser,

  async (req, res) => {

    const listing = req.params.id;

    const buyer = req.session.userId;

    // Validate listing ID

    if (!mongoose.isObjectIdOrHexString(listing)) {

      return res.status(400).json({
        message: 'Invalid listing ID.',
      });
    }

    const [code, body, alerts] =
      await mongoose.connection.transaction(
        async session => {

          // Handle repeated purchase requests

          const previous = await Order.findOne({
            listing,
            buyer,
            mode: 'direct',
          }).session(session);

          if (previous) {

            return [200, {
              orderId: previous.id,
            }];
          }

          // Claim the available product

          const item = await Listing.findOneAndUpdate(

            {
              _id: listing,

              mode: 'direct',

              status: 'available',

              seller: {
                $ne: buyer,
              },
            },

            {
              $set: {
                status: 'sold',
                closedAt: new Date(),
              },
            },

            {
              session,
              returnDocument: 'after',
            }
          );

          if (!item) {

            return [409, {
              message:
                'Product unavailable or belongs to you.',
            }];
          }

          // Create purchase order

          const order = await createOrder(
            item,
            buyer,
            item.priceCents,
            session
          );

          const entries = purchaseAlerts(item, buyer);
          await saveAlerts(entries, session);
          return [201, { orderId: order.id }, entries];
        }
      );

    // Only a newly committed sale may broadcast or push private receipts.
    if (code === 201) {
      const io = req.app.get('io');
      announceListing(io, 'sold', listing.toLowerCase());
      emitAlerts(io, alerts).catch(error => {
        console.error('Purchase notification delivery failed', error.name);
      });
    }
    res.status(code).json(body);
  }
);

sales.get('/orders', requireUser, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const expected = req.get('X-Inbox-Account');
  if (expected !== undefined && expected !== encodeURIComponent(req.session.email)) {
    return res.status(409).json({ message: 'Account changed. Refresh this tab.' });
  }

  const me = req.session.userId;

  // Find auctions in which the user participated

  const entered = await Bid.distinct(
    'auction',
    {
      bidder: me,
    }
  );

  // Find completed auction results

  const other = await Listing.find({

    mode: 'auction',

    $or: [
      {
        seller: me,
        status: 'unsold',
      },

      {
        _id: {
          $in: entered,
        },
        status: 'sold',
      },
    ],

  })
    .select('title status highestBidCents closedAt')
    .lean();

  // Retrieve purchases and sales

  const orders = await Order.find({

    $or: [
      { buyer: me },
      { seller: me },
    ],

  }).lean();

  // Prepare order history

  const results = orders.map(order => ({

    orderId: order._id,

    contactsExchanged: order.status === 'completed',

    listing: order.listing,

    title: order.title,

    amount: order.priceCents,

    date: order.createdAt,

    result: String(order.seller) === me
      ? 'Sold'
      : order.mode === 'auction'
        ? 'Won'
        : 'Purchased',

  }));

  // Avoid duplicate results

  const recorded = new Set(
    results.map(row => String(row.listing))
  );

  // Add unsuccessful auction results

  for (const item of other) {

    if (!recorded.has(String(item._id))) {

      results.push({

        listing: item._id,

        title: item.title,

        date: item.closedAt,

        result: item.status === 'unsold'
          ? 'Unsold'
          : 'Outbid',

        amount: item.highestBidCents,
      });
    }
  }

  // Display newest results first

  res.json(
    results.sort((a, b) => b.date - a.date)
  );
});

