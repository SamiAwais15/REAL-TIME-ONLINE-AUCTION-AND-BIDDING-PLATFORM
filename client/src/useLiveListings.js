import { useCallback, useEffect, useRef, useState } from 'react';
import { socket } from './socket.js';
import { keepLatest, markSold, mergeListings, startMarketSync } from './marketplaceSync.mjs';

// Map the database clock to the browser's monotonic clock for both REST
// and socket snapshots. A change to the computer's date cannot move a bid.
function withDeadlines(rows, started) {
  const midpoint = (started + performance.now()) / 2;
  return rows.map(({ serverNow, ...item }) => {
    if (item.status === 'active') {
      const remaining = Date.parse(item.endsAt) - Date.parse(serverNow);
      if (Number.isFinite(remaining)) item.deadline = midpoint + remaining;
    }
    return item;
  });
}

async function loadListings(signal) {
  const started = performance.now();
  const response = await fetch('/api/listings', {
    credentials: 'same-origin', cache: 'no-store', signal,
  });
  if (!response.ok) throw new Error('Marketplace HTTP ' + response.status);
  return withDeadlines(await response.json(), started);
}

export function useLiveListings(ready = true, email = null) {
  const [loaded, setLoaded] = useState(false);
  const [items, update] = useState([]);
  const [marketplaceError, setError] = useState('');
  const sync = useRef(null);
  const refreshListings = useCallback(() => sync.current?.refresh(), []);
  const setItems = useCallback(next => {
    update(previous => mergeListings(previous,
      typeof next === 'function' ? next(previous) : next));
  }, []);

  useEffect(() => {
    if (!ready) return;
    const controller = startMarketSync({
      socket, load: loadListings, onRows: rows => { setItems(rows); setLoaded(true); }, onError: setError,
      onSold: id => update(previous => markSold(previous, id)),
    });
    sync.current = controller;
    function resume() {
      if (document.visibilityState === 'visible') controller.refresh();
    }
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', controller.refresh);
    return () => {
      sync.current = null;
      controller.stop();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', controller.refresh);
    };
  }, [ready, email, setItems]);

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

  return [items, setItems, refreshListings, marketplaceError, loaded];
}
