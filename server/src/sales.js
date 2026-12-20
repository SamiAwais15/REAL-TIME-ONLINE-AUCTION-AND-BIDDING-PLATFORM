import { Router } from 'express';
import mongoose from 'mongoose';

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

  await mongoose.connection.transaction(
    async session => {

      // Find an auction that is still awaiting closure

      const item = await Listing.findOne({
        _id: listing,
        ...due,
      }).session(session);

      if (!item) {
        return;
      }

      // Retrieve the highest accepted bid

      const top = await Bid.findOne({
        auction: listing,
      })
        .sort({ amountCents: -1 })
        .session(session);

      // Store winning bid information

      if (top) {
        item.highestBid = top._id;
        item.highestBidCents = top.amountCents;
      }

      // Determine final status

      item.status = top ? 'sold' : 'unsold';

      item.closedAt = new Date();

      // Update listing

      await item.save({
        session,
        validateModifiedOnly: true,
      });

      // Create an order when a winning bid exists

      if (top) {
        await createOrder(
          item,
          top.bidder,
          top.amountCents,
          session
        );
      }
    }
  );
}

export async function closeDueAuctions() {

  const cursor = Listing.find(due)
    .select('_id')
    .lean()
    .cursor();

  for await (const item of cursor) {

    try {

      await closeAuction(item._id);

    } catch (error) {

      console.error(
        'Could not close auction:',
        item._id,
        error.message
      );
    }
  }
}

export async function startWorker() {

  try {

    await closeDueAuctions();

  } catch (error) {

    console.error(
      'Auction scan failed:',
      error.message
    );

  } finally {

    setTimeout(startWorker, 10000);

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

    const [code, body] =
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

          return [201, {
            orderId: order.id,
          }];
        }
      );

    res.status(code).json(body);
  }
);

sales.get('/orders', requireUser, async (req, res) => {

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

