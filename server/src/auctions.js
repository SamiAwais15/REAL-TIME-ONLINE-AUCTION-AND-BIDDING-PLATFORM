import { Router } from 'express';
import mongoose from 'mongoose';
import { bidAlerts, emitAlerts } from './notifications.js';
import { saveAlerts } from './inboxStore.js';
import { requireUser } from './auth.js';
import { Listing } from './listings.js';
import { auctionRoom } from './auctionRooms.js';

// BID DATABASE SCHEMA

const bidSchema = new mongoose.Schema({
  auction: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Listing',
    required: true,
  },

  bidder: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },

  amountCents: {
    type: Number,
    required: true,
  },

  requestId: {
    type: String,
    required: true,
  },

}, { timestamps: true });

// Prevent duplicate bid requests

bidSchema.index(
  {
    auction: 1,
    bidder: 1,
    requestId: 1,
  },
  {
    unique: true,
  }
);

// Retrieve bids in descending price order

bidSchema.index({
  auction: 1,
  amountCents: -1,
});

export const Bid = mongoose.model('Bid', bidSchema);

export const auctions = Router();

// Return a successful bid receipt

function receipt(bid) {
  return {
    bidId: bid.id,
    amountCents: bid.amountCents,
  };
}

// PLACE BID API

auctions.post('/:id/bids', requireUser, async (req, res) => {
  const auction = req.params.id;
  const bidder = req.session.userId;

  const { amountCents, requestId } = req.body ?? {};

  // Validate request data

  if (
    !mongoose.isObjectIdOrHexString(auction) ||
    !Number.isSafeInteger(amountCents) ||
    amountCents < 1 ||
    amountCents > 999999999 ||
    typeof requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId)
  ) {
    return res.status(400).json({
      message: 'Invalid auction, amount or request ID.',
    });
  }

  const key = {
    auction,
    bidder,
    requestId,
  };

  // Begin MongoDB transaction

  const result = await mongoose.connection.transaction(
    async session => {

      // Check whether this request already succeeded

      const old = await Bid.findOne(key).session(session);

      if (old) {
        if (old.amountCents !== amountCents) {
          return [409, {
            message: 'Request ID already used for another amount.',
          }];
        }

        return [200, receipt(old)];
      }

      // Define the conditions for an open auction

      const open = {
        _id: auction,
        mode: 'auction',
        status: 'active',

        $expr: {
          $gt: ['$endsAt', '$$NOW'],
        },
      };

      // Retrieve the auction

      const item = await Listing.findOne(open)
        .session(session)
        .lean();

      if (!item) {
        return [409, {
          message: 'Auction unavailable or closed.',
        }];
      }

      // Prevent self-bidding

      if (String(item.seller) === bidder) {
        return [403, {
          message: 'You own this listing.',
        }];
      }

      // Calculate minimum acceptable bid

      const minimumCents = item.highestBidCents == null
        ? item.priceCents
        : item.highestBidCents + 100;

      // Reject insufficient bids

      if (amountCents < minimumCents) {
        return [409, {
          message: 'Minimum bid is $' +
            (minimumCents / 100).toFixed(2),

          minimumCents,
        }];
      }

      // Read the previous leader in the same transaction as the new bid.
      const previousBid = item.highestBid
        ? await Bid.findOne({ _id: item.highestBid, auction })
          .select('bidder')
          .session(session)
          .lean()
        : null;

      // Prepare new bid document

      const bid = new Bid({
        ...key,
        amountCents,
      });

      // Update the auction conditionally

      const updated = await Listing.updateOne(
        {
          ...open,

          highestBidCents: item.highestBidCents ?? null,
        },

        {
          $set: {
            highestBidCents: amountCents,
            highestBid: bid._id,
          },

          $inc: {
            bidCount: 1,
          },
        },

        {
          session,
        }
      );

      // Check whether the auction is still open

      if (!updated.matchedCount) {
        return [409, {
          message: 'Bidding is closed.',
        }];
      }

      await bid.save({ session });

      // Keep public price information separate from private recipients.
      const body = receipt(bid);
      const update = {
        auctionId: String(item._id),
        highestBidCents: bid.amountCents,
        bidCount: (item.bidCount ?? 0) + 1,
      };
      const alerts = bidAlerts(body, update, {
        title: item.title,
        seller: String(item.seller),
        bidder: String(bidder),
        previous: previousBid ? String(previousBid.bidder) : null,
      });
      await saveAlerts(alerts, session);
      return [201, body, update, alerts];
    }
  );

  // Notify only after a new bid commits. A replay returns 200 and no events.
  const [status, body, update, alerts] = result;

  if (status === 201) {
    const io = req.app.get('io');
    io.to(auctionRoom(update.auctionId)).emit('bid:updated', update);
    emitAlerts(io, alerts).catch(error => {
      console.error('Notification delivery failed:', error.message);
    });
  }

  res.status(status).json(body);
});
