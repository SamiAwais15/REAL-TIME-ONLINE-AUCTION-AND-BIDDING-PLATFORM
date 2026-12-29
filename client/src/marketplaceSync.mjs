// The server returns the latest 50 listings in display order and computes isOwner.
export function keepLatest(previous, incoming) {
  if (!previous) return incoming;
  if (previous.mode === 'direct') {
    return previous.status === 'sold' ? { ...incoming, status: 'sold' } : incoming;
  }
  const merged = { ...incoming };
  if (previous.endsAt === incoming.endsAt && incoming.deadline == null) {
    merged.deadline = previous.deadline;
  }
  if ((previous.bidCount ?? 0) > (incoming.bidCount ?? 0)) {
    merged.bidCount = previous.bidCount;
    merged.highestBidCents = previous.highestBidCents;
  }
  if (previous.biddingOpen === false) merged.biddingOpen = false;
  if (previous.status === 'sold' || previous.status === 'unsold') {
    merged.status = previous.status;
    merged.biddingOpen = false;
  }
  return merged;
}

export function mergeListings(previous, incoming) {
  const old = new Map(previous.map(item => [item._id, item]));
  const rows = new Map();
  for (const item of incoming) {
    rows.set(item._id, keepLatest(rows.get(item._id) ?? old.get(item._id), item));
  }
  return [...rows.values()];
}

export function markSold(items, id) {
  return items.map(item => item._id === id && item.mode === 'direct'
    ? { ...item, status: 'sold' } : item);
}

// Coalesce event bursts. A change during a read always causes one follow-up read.
export function startMarketSync({ socket, load, onRows, onSold, onError, delay = 100 }) {
  let timer;
  let retry;
  let pending;
  let dirty = false;
  let stopped = false;
  let failures = 0;
  const soldDuringRead = new Set();

  function refresh() {
    if (stopped) return;
    clearTimeout(retry);
    if (pending) {
      dirty = true;
      return;
    }
    if (timer === undefined) timer = setTimeout(read, delay);
  }
  async function read() {
    timer = undefined;
    if (stopped) return;
    pending = new AbortController();
    const timeout = setTimeout(() => pending.abort(), 12000);
    try {
      const rows = await load(pending.signal);
      if (stopped) return;
      if (!Array.isArray(rows)) throw new Error('Unexpected marketplace response.');
      for (const id of soldDuringRead) {
        const item = rows.find(row => row._id === id && row.mode === 'direct');
        if (item) item.status = 'sold';
      }
      onRows(rows);
      failures = 0;
      onError('');
    } catch {
      if (!stopped) {
        onError('Unable to refresh the marketplace. Retrying…');
        retry = setTimeout(refresh, Math.min(30000, 1000 * 2 ** failures++));
      }
    } finally {
      clearTimeout(timeout);
      pending = undefined;
      soldDuringRead.clear();
      if (dirty && !stopped) {
        dirty = false;
        refresh();
      }
    }
  }
  function changed(event) {
    if (event?.kind === 'sold' && typeof event.listingId === 'string') {
      if (pending) soldDuringRead.add(event.listingId);
      onSold(event.listingId);
    }
    refresh();
  }
  socket.on('marketplace:changed', changed);
  socket.on('connect', refresh);
  refresh();
  return {
    refresh,
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(retry);
      pending?.abort();
      socket.off('marketplace:changed', changed);
      socket.off('connect', refresh);
    },
  };
}
