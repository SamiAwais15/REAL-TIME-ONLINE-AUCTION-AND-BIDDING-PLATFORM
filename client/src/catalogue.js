const usd = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2,
});

export const money = cents => usd.format(cents / 100);
export const price = item => item.highestBidCents ?? item.priceCents;
export const photo = item => '/api/listings/' + item._id + '/image';
export const lot = item => item._id.slice(-6).toUpperCase();
export const bids = item => (item.bidCount ?? 0) + (item.bidCount === 1 ? ' bid' : ' bids');
export const live = (item, now) => item.status === 'active' && item.biddingOpen && item.deadline > now;
export const open = (item, now) => live(item, now) || item.status === 'available';

export function countdown(deadline, now) {
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  const units = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return units.map(n => String(n).padStart(2, '0')).join(':');
}

export function priceLabel(item) {
  if (item.status === 'sold') return 'Sold for';
  if (item.mode === 'direct') return 'Fixed price';
  return item.highestBidCents == null ? 'Starting bid' : 'Current bid';
}

export function results(items, { now, saved, watching, query, tab, sort, low, high }) {
  const search = query.toLowerCase().trim();
  const rows = items.filter(item => {
    if (watching && !saved.includes(item._id)) return false;
    if (tab === 'Live auctions' && !live(item, now)) return false;
    if (tab === 'Buy now' && item.status !== 'available') return false;
    if (tab === 'Closed' && open(item, now)) return false;
    if (low && price(item) < Number(low) * 100) return false;
    if (high && price(item) > Number(high) * 100) return false;
    return [item.title, item.description, lot(item)].some(value => value.toLowerCase().includes(search));
  });
  if (sort === 'Ending soon') {
    const end = item => live(item, now) ? item.deadline : Infinity;
    return rows.sort((a, b) => end(a) - end(b));
  }
  if (sort === 'Lowest price') return rows.sort((a, b) => price(a) - price(b));
  if (sort === 'Highest price') return rows.sort((a, b) => price(b) - price(a));
  if (sort === 'Most bids') return rows.sort((a, b) => (b.bidCount ?? 0) - (a.bidCount ?? 0));
  return rows;
}
