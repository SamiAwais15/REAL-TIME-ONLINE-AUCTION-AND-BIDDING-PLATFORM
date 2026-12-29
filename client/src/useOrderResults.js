import { useEffect, useState } from 'react';
import { socket } from './socket.js';

const results = new Set(['auction-sold', 'auction-unsold', 'auction-won', 'auction-lost']);

export function useOrderResults() {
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
        });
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
      clearTimeout(timer);
      timer = setTimeout(refresh, 100);
    }
    function onStatus(status) {
      if (status === 'joined') schedule();
    }
    function onAlert(note) {
      if (results.has(note.type)) schedule();
    }
    socket.on('notification:status', onStatus);
    socket.on('notification:new', onAlert);
    schedule();
    return () => {
      clearTimeout(timer);
      pending?.abort();
      socket.off('notification:status', onStatus);
      socket.off('notification:new', onAlert);
    };
  }, []);

  return { rows, error };
}
