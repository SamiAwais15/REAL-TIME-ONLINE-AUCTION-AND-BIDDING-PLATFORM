import { auctionRoom } from './auctionRooms.js';
import { Bid } from './auctions.js';
import { emitAlerts } from './notifications.js';

export async function resultAlerts(result, session) {
  const { auctionId, status, highestBidCents, seller, winner, title } = result;
  const price = status === 'sold' ? ' · $' + (highestBidCents / 100).toFixed(2) : '';
  function entry(user, type, text) {
    return { user: String(user), alert: {
      id: 'result:' + auctionId + ':' + type,
      type, auctionId, message: text + ' · ' + title + price,
    } };
  }
  if (status === 'unsold') {
    return [entry(seller, 'auction-unsold', 'Your auction ended without bids')];
  }
  const query = Bid.distinct('bidder', {
    auction: auctionId, bidder: { $nin: [winner, seller] },
  });
  const others = await (session ? query.session(session) : query);
  return [
    entry(seller, 'auction-sold', 'Your listing sold'),
    entry(winner, 'auction-won', 'You won the auction'),
    ...others.map(user => entry(user, 'auction-lost', 'Auction ended. Another bidder won')),
  ];
}

// Only the public fields leave the server through this auction room.
export async function publishAuctionResult(io, result) {
  const { auctionId, status, highestBidCents, bidCount } = result;
  io.to(auctionRoom(auctionId)).emit('auction:closed', {
    auctionId, status, highestBidCents, bidCount, biddingOpen: false,
  });
  await emitAlerts(io, result.alerts ?? await resultAlerts(result));
}
