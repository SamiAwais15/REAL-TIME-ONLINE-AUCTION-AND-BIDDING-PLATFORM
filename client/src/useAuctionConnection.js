import { useEffect, useState } from 'react';
import { socket } from './socket.js';

const messages = {
  joined: 'Private alerts connected',
  guest: 'Guest connection',
  'missing-session': 'Login session missing on the socket',
  'missing-middleware': 'No Express session on the socket',
  'account-mismatch': 'Account changed. Refresh this tab.',
  'join-failed': 'Private room join failed',
};

export function useAuctionConnection(ready, email, refreshAccount) {
  const [state, setState] = useState({});
  useEffect(() => {
    if (!ready) return;
    // A guest handshake cannot acquire a login cookie retroactively.
    socket.disconnect();
    socket.auth = { accountEmail: email ?? null };
    function connected() {
      setState({ email, connected: true, status: 'Checking private room…' });
    }
    function status(code) {
      setState({ email, connected: true, status: messages[code] ?? 'Unknown room status' });
      if (code === 'missing-session' || code === 'account-mismatch') refreshAccount();
    }
    function disconnected(reason) {
      setState({ email, connected: false, status: 'Socket offline' });
      console.warn('[socket] disconnected', reason);
    }
    function failed(error) {
      setState({ email, connected: false, status: 'Socket connection failed' });
      console.warn('[socket] connection failed', error.message);
    }
    function received(note) {
      if (import.meta.env.DEV) console.info('[private] received', note.type);
    }
    socket.on('connect', connected);
    socket.on('notification:status', status);
    socket.on('notification:new', received);
    socket.on('disconnect', disconnected);
    socket.on('connect_error', failed);
    socket.connect();
    return () => {
      socket.off('connect', connected);
      socket.off('notification:status', status);
      socket.off('notification:new', received);
      socket.off('disconnect', disconnected);
      socket.off('connect_error', failed);
      socket.disconnect();
    };
  }, [ready, email, refreshAccount]);

  const current = ready && state.email === email;
  return {
    isConnected: Boolean(current && state.connected),
    privateStatus: current ? state.status : 'Connecting…',
  };
}
