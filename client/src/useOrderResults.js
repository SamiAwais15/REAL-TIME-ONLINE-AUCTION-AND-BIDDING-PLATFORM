import { useEffect, useState } from 'react';
import { socket } from './socket.js';

const results = new Set(['contacts-ready', 'auction-sold', 'auction-unsold', 'auction-won', 'auction-lost', 'direct-purchased', 'direct-sold']);

export function useOrderResults(email) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let pending;
    let timer;
    async function refresh() {
      pending?.abort();
      const request = new AbortController();
      pending = request;
      try {
        const response = await fetch('/api/orders', {
          credentials: 'same-origin', cache: 'no-store', signal: request.signal,
          headers: { 'X-Inbox-Account': encodeURIComponent(email) },
        });
        if (response.status === 401 || response.status === 409) {
          if (!request.signal.aborted) setRows(null);
          throw new Error('Session changed. Refresh and sign in again.');
        }
        if (!response.ok) throw new Error('Unable to load results (HTTP ' + response.status + ').');
        const data = await response.json();
        if (!Array.isArray(data)) throw new Error('Unexpected orders response.');
        if (!request.signal.aborted) {
          setRows(data);
          setError('');
        }
      } catch (err) {
        if (!request.signal.aborted) setError(err.message);
      }
    }
    function schedule() {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        refresh();
      }, 100);
    }
    function onStatus(status) {
      if (status === 'joined') schedule();
    }
    function onAlert(note) {
      if (results.has(note.type)) schedule();
    }
    function visible() {
      if (document.visibilityState === 'visible') schedule();
    }
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', schedule);
    socket.on('notification:status', onStatus);
    socket.on('notification:new', onAlert);
    schedule();
    return () => {
      clearTimeout(timer);
      pending?.abort();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', schedule);
      socket.off('notification:status', onStatus);
      socket.off('notification:new', onAlert);
    };
  }, [email]);

  return { rows, error };
}
