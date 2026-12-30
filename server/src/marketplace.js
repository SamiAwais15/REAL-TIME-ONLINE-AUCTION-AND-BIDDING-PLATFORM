// This is a public feed. Never include session-specific fields, order data or documents.
export function announceListing(io, kind, listingId) {
  if (!['created', 'sold', 'visibility'].includes(kind)) throw new Error('Unsupported marketplace change');
  try {
    io.emit('marketplace:changed', { kind, listingId: String(listingId) });
  } catch (error) {
    // The write already committed. A missed signal must not turn it into an HTTP failure.
    console.error('Marketplace broadcast failed', error.name);
  }
}

// These messages use the private inbox and are never included in the public event.
export function purchaseAlerts(item, buyer) {
  const listingId = String(item._id);
  const detail = item.title + ' · $' + (item.priceCents / 100).toFixed(2);
  function entry(user, type, label) {
    return { user: String(user), alert: {
      id: 'direct:' + listingId + ':' + type,
      type, listingId, message: label + ' · ' + detail,
    } };
  }
  return [
    entry(buyer, 'direct-purchased', 'You purchased'),
    entry(item.seller, 'direct-sold', 'Your listing sold'),
  ];
}
