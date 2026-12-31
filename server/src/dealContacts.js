import mongoose from 'mongoose';
import { Order } from './sales.js';
import { saveAlerts } from './inboxStore.js';

const receipts = new Set(['auction-sold', 'auction-won', 'direct-sold', 'direct-purchased', 'contacts-ready']);
const listingOf = note => note.auctionId ?? note.listingId;
const participant = user => ({ $or: [{ seller: user }, { buyer: user }] });
const phones = '+sellerPhone +buyerPhone';

export function normalizePhone(value) {
  if (typeof value !== 'string' || value.length > 32 || !/^\+?[\d ().-]+$/.test(value.trim())) return null;
  const phone = value.replace(/[ ().-]/g, '').trim();
  return /^\+?\d{7,15}$/.test(phone) && /[1-9]/.test(phone) ? phone : null;
}

// Resolve only this page's private receipts. No phone goes into a socket
// payload, public listing, notification message, or order history response.
export async function attachContacts(items, user) {
  const notes = items.filter(note => receipts.has(note.type));
  if (!notes.length) return;
  const orders = await Order.find({
    listing: { $in: notes.map(listingOf) }, ...participant(user),
  }).select('listing seller mode status sellerPhone buyerPhone').lean();
  const byListing = new Map(orders.map(order => [String(order.listing), order]));
  for (const note of notes) {
    const order = byListing.get(String(listingOf(note)));
    if (!order) continue;
    const selling = String(order.seller) === String(user);
    const party = selling ? (order.mode === 'auction' ? 'winner' : 'buyer') : 'seller';
    const mine = selling ? order.sellerPhone : order.buyerPhone;
    const theirs = selling ? order.buyerPhone : order.sellerPhone;
    if (order.status === 'completed' && mine && theirs) {
      note.contact = { party, phone: theirs };
    } else if (order.status === 'placed') {
      note.contact = { party, submitted: Boolean(mine), ready: Boolean(theirs) };
    }
  }
}

function completionAlerts(order) {
  const listing = String(order.listing);
  const reference = order.mode === 'auction' ? { auctionId: listing } : { listingId: listing };
  return [order.seller, order.buyer].map(user => ({
    user: String(user),
    alert: {
      ...reference, id: 'contacts:' + order.id, type: 'contacts-ready',
      message: order.title + ' · $' + (order.priceCents / 100).toFixed(2),
    },
  }));
}

export function submitContact(listing, user, phone) {
  return mongoose.connection.transaction(async session => {
    // Writing the same order serializes simultaneous submissions. A retry
    // sees the other number or the already completed exchange.
    const order = await Order.findOne({ listing, ...participant(user) }).select(phones).session(session);
    if (!order) return null;
    if (order.status === 'completed') return { completed: true };
    if (order.status !== 'placed') return null;
    const field = String(order.seller) === String(user) ? 'sellerPhone' : 'buyerPhone';
    if (order[field] === phone) return { completed: false };
    order[field] = phone;
    const completed = Boolean(order.sellerPhone && order.buyerPhone);
    if (completed) order.status = 'completed';
    await order.save({ session });
    if (!completed) return { completed, refresh: [order.seller, order.buyer] };
    const alerts = completionAlerts(order);
    await saveAlerts(alerts, session);
    return { completed, alerts };
  });
}
