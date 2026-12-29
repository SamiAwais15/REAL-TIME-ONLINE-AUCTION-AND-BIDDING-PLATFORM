import { useCallback, useEffect, useState } from 'react';
import { socket } from './socket.js';

// Map the database clock to the browser's monotonic clock for both REST
// and socket snapshots. A change to the computer's date cannot move a bid.
export function withDeadlines(rows, started) {
  const midpoint = (started + performance.now()) / 2;
  return rows.map(({ serverNow, ...item }) => {
    if (item.status === 'active') {
      const remaining = Date.parse(item.endsAt) - Date.parse(serverNow);
      if (Number.isFinite(remaining)) item.deadline = midpoint + remaining;
    }
    return item;
  });
}

// One accepted bid adds exactly one to bidCount. Ignore older responses.
function keepLatest(previous, incoming) {
  if (!previous || previous.mode !== 'auction') return incoming;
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
  }
  return merged;
}

export function useLiveListings() {
  const [items, update] = useState([]);

  // Keep the same interface as useState so publish(), buy() and BidForm still work.
  const setItems = useCallback(next => {
    update(previous => {
      const rows = typeof next === 'function' ? next(previous) : next;
      const byId = new Map(previous.map(item => [item._id, item]));
      return rows.map(item => keepLatest(byId.get(item._id), item));
    });
  }, []);

  // The worker can take another scan to settle after bidding closes.
  const selection = items
    .filter(item => item.mode === 'auction' && item.status === 'active')
    .map(item => item._id)
    .sort()
    .join(',');

  useEffect(() => {
    const ids = selection ? selection.split(',') : [];
    let disposed = false;
    let retry;
    let revision = 0;

    function merge(changes) {
      const byId = new Map(changes.map(({ auctionId, ...fields }) => [auctionId, fields]));
      update(previous => previous.map(item => {
        const change = byId.get(item._id);
        if (!change || item.mode !== 'auction') return item;
        return keepLatest(item, { ...item, ...change });
      }));
    }

    function onUpdate(change) {
      merge([change]);
    }

    function watch() {
      clearTimeout(retry);
      if (disposed || !socket.connected) return;
      const current = ++revision;
      const started = performance.now();
      socket.timeout(8000).emit('auctions:watch', ids, (error, result) => {
        if (disposed || current !== revision || !socket.connected) return;
        if (error || !result?.ok) {
          console.warn(result?.message ?? 'Auction sync timed out. Retrying.');
          retry = setTimeout(watch, 3000);
          return;
        }
        const changes = withDeadlines(result.auctions, started);
        merge(changes);
        // Retry pending results even if a broadcast is missed after commit.
        const next = Math.min(...changes.filter(item => item.status === 'active')
          .map(item => item.deadline ?? 0));
        if (Number.isFinite(next)) {
          const delay = Math.max(5000, next - performance.now() + 1500);
          retry = setTimeout(watch, Math.min(delay, 2147483647));
        }
      });
    }

    socket.on('bid:updated', onUpdate);
    socket.on('auction:closed', onUpdate);
    function resume() {
      if (document.visibilityState === 'visible') watch();
    }
    document.addEventListener('visibilitychange', resume);
    socket.on('connect', watch);
    watch();

    return () => {
      disposed = true;
      clearTimeout(retry);
      document.removeEventListener('visibilitychange', resume);
      socket.off('connect', watch);
      socket.off('bid:updated', onUpdate);
      socket.off('auction:closed', onUpdate);
      if (socket.connected) socket.emit('auctions:watch', [], () => {});
    };
  }, [selection]);

  return [items, setItems];
}
