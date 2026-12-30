import { Listing } from './listings.js';

export function auctionRoom(id) {
  return 'auction:' + String(id).toLowerCase();
}

// Each socket submits its complete list of public auctions. Other rooms are untouched.
export function registerAuctionRooms(socket) {
  let revision = 0;
  const joined = new Set();

  socket.on('auctions:watch', async (ids, reply) => {
    if (typeof reply !== 'function') return;
    if (!Array.isArray(ids) || ids.length > 50 ||
        !ids.every(id => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id))) {
      return reply({ ok: false, message: 'Invalid auction selection.' });
    }

    const current = ++revision;
    try {
      if (ids.length === 0) {
        for (const room of joined) socket.leave(room);
        joined.clear();
        return reply({ ok: true, auctions: [] });
      }

      const allowed = await Listing.find({
        _id: { $in: ids },
        mode: 'auction',
        status: { $in: ['active', 'sold', 'unsold'] },
      }).select('_id').lean();

      // A newer subscription may have arrived while the database was busy.
      if (!socket.connected || current !== revision) return;
      const rooms = new Set(allowed.map(item => auctionRoom(item._id)));
      for (const room of joined) {
        if (!rooms.has(room)) {
          socket.leave(room);
          joined.delete(room);
        }
      }
      for (const room of rooms) {
        if (!joined.has(room)) {
          socket.join(room);
          joined.add(room);
        }
      }

      // Read after joining so a bid placed during the join is included here
      // or delivered as a live event. Send only public listing fields.
      const auctions = await Listing.aggregate([
        { $match: { _id: { $in: allowed.map(item => item._id) }, mode: 'auction', status: { $ne: 'hidden' } } },
        { $project: {
          _id: 0,
          auctionId: '$_id',
          highestBidCents: { $ifNull: ['$highestBidCents', null] },
          bidCount: { $ifNull: ['$bidCount', 0] },
          status: 1,
          serverNow: '$$NOW',
          endsAt: 1,
          biddingOpen: { $and: [
            { $eq: ['$status', 'active'] },
            { $gt: ['$endsAt', '$$NOW'] },
          ] },
        } },
      ]);
      if (socket.connected && current === revision) reply({ ok: true, auctions });
    } catch (error) {
      console.error('Auction room sync failed', error.message);
      if (current === revision) reply({ ok: false, message: 'Unable to sync auctions.' });
    }
  });
}
