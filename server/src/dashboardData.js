import { Listing } from './listings.js';
import { Bid } from './auctions.js';
import { Order } from './sales.js';

const size = 8;
const views = ['listings', 'active', 'bids', 'wins', 'purchases', 'sales'];
const filters = ['all', 'live', 'available', 'sold', 'unsold'];

export function parseDashboard(query) {
  const { view = 'listings', page = '1', filter = 'all' } = query;
  if (Object.keys(query).some(key => !['view', 'page', 'filter'].includes(key)) ||
      !views.includes(view) || !filters.includes(filter) ||
      (view !== 'listings' && filter !== 'all') ||
      typeof page !== 'string' || !/^[1-9]\d{0,5}$/.test(page)) return null;
  return { view, filter, page: Number(page) };
}

export async function dashboardIndexes() {
  await Promise.all([
    Listing.collection.createIndex({ seller: 1, _id: -1 }),
    Bid.collection.createIndex({ bidder: 1, _id: -1 }),
    Bid.collection.createIndex({ bidder: 1, auction: 1, amountCents: -1 }),
    Order.collection.createIndex({ seller: 1, _id: -1 }),
    Order.collection.createIndex({ buyer: 1, mode: 1, _id: -1 }),
  ]);
}

const live = { mode: 'auction', status: 'active', $expr: { $gt: ['$endsAt', '$$NOW'] } };
const fields = { title: 1, mode: 1, status: 1, endsAt: 1, highestBidCents: 1 };
const joinListing = key => [
  { $lookup: { from: Listing.collection.name, localField: key, foreignField: '_id',
    pipeline: [{ $project: fields }], as: 'lot' } },
  { $unwind: { path: '$lot', preserveNullAndEmptyArrays: true } },
];

function activeBids(me) {
  return [
    { $match: { bidder: me } },
    { $group: { _id: '$auction', amountCents: { $max: '$amountCents' } } },
    ...joinListing('_id'),
    { $match: { 'lot.status': 'active', 'lot.mode': 'auction',
      $expr: { $gt: ['$lot.endsAt', '$$NOW'] } } },
  ];
}

// Only expose the viewer's bid, the public highest bid and the auction outcome.
export function bidStatus(amount, lot, now) {
  if (!lot) return 'Unavailable';
  if (lot.status === 'active' && new Date(lot.endsAt) <= now) return 'Finalizing';
  if (lot.status === 'unsold') return 'Unsold';
  if (amount !== lot.highestBidCents) return 'Outbid';
  return lot.status === 'sold' ? 'Won' : 'Leading';
}

async function pageRows(me, { view, filter, page }) {
  const part = [{ $skip: (page - 1) * size }, { $limit: size + 1 }];
  const sorted = [{ $sort: { _id: -1 } }, ...part];
  if (view === 'listings') {
    const restriction = filter === 'all' ? {} : filter === 'live' ? live : { status: filter };
    return Listing.aggregate([
      { $match: { seller: me, ...restriction } }, ...sorted,
      { $project: { _id: 0, listingId: '$_id', title: 1, mode: 1,
        status: { $cond: [{ $and: [{ $eq: ['$status', 'active'] }, { $lte: ['$endsAt', '$$NOW'] }] },
          'finalizing', '$status'] },
        date: { $cond: [{ $eq: ['$status','active'] }, '$endsAt', { $ifNull: ['$closedAt', '$createdAt'] }] },
        bidCount: { $ifNull: ['$bidCount', 0] },
        amountCents: { $ifNull: ['$highestBidCents', '$priceCents'] },
      } },
    ]);
  }
  if (view === 'active' || view === 'bids') {
    const pipeline = view === 'active'
      ? [...activeBids(me), { $sort: { 'lot.endsAt': 1, _id: 1 } }, ...part]
      : [{ $match: { bidder: me } }, ...sorted, ...joinListing('auction')];
    const rows = await Bid.aggregate([...pipeline,
      { $project: { auction: 1, amountCents: 1, createdAt: 1, lot: 1, now: '$$NOW' } },
    ]);
    return rows.map(row => ({
      listingId: row.auction ?? row._id, title: row.lot?.title ?? 'Unavailable listing',
      mode: 'auction', status: bidStatus(row.amountCents, row.lot, row.now),
      amountCents: row.amountCents, highestBidCents: row.lot?.highestBidCents ?? null,
      date: view === 'active' ? row.lot.endsAt : row.createdAt,
    }));
  }
  const match = view === 'sales' ? { seller: me } : { buyer: me, mode: view === 'wins' ? 'auction' : 'direct' };
  return Order.aggregate([
    { $match: match }, ...sorted,
    { $project: { _id: 0, listingId: '$listing', title: 1, mode: 1,
      amountCents: '$priceCents', date: '$createdAt', status: { $literal:
        view === 'sales' ? 'Sold' : view === 'wins' ? 'Won' : 'Purchased' } } },
  ]);
}

export async function loadDashboard(me, query) {
  // Aggregation stages require a real ObjectId, not the session's string.
  const [rows, open, active, won, sales] = await Promise.all([
    pageRows(me, query),
    Listing.aggregate([{ $match: { seller: me, $or: [live, { mode: 'direct', status: 'available' }] } },
      { $count: 'count' }]),
    Bid.aggregate([...activeBids(me), { $count: 'count' }]),
    Order.countDocuments({ buyer: me, mode: 'auction' }),
    Order.aggregate([{ $match: { seller: me } },
      { $group: { _id: null, count: { $sum: 1 }, cents: { $sum: '$priceCents' } } }]),
  ]);
  return { ...query, rows: rows.slice(0, size), hasMore: rows.length > size,
    stats: { open: open[0]?.count ?? 0, active: active[0]?.count ?? 0, won,
      sales: sales[0]?.count ?? 0, salesCents: sales[0]?.cents ?? 0 } };
}
