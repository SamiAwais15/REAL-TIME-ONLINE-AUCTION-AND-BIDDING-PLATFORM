// Run from client with Node 24. Guest only, no database writes or credentials.
import { io } from 'socket.io-client';
const origin = process.env.MARKETPLACE_ORIGIN || 'http://localhost:5173';
const socket = io(origin, { extraHeaders: { Origin: origin } });
socket.on('connect', () => console.log('Watching public changes through', origin, '• Ctrl+C to stop'));
socket.on('connect_error', err => console.error('Could not connect:', err.message));
socket.on('disconnect', reason => console.warn('Disconnected:', reason));
socket.on('notification:new', () => console.error('FAIL • a guest received a private alert.'));
socket.on('marketplace:changed', async event => {
  if (!event || !['created','sold'].includes(event.kind) ||
      !/^[a-f0-9]{24}$/i.test(event.listingId) ||
      Object.keys(event).sort().join(',') !== 'kind,listingId') {
    console.error('FAIL • unexpected public event shape. Review server/src/marketplace.js.');
    return;
  }
  console.log('marketplace:changed', event.kind, event.listingId);
  try {
    const response = await fetch(new URL('/api/listings',origin), { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const rows = await response.json();
    const row = rows.find(item => item._id === event.listingId);
    if (!row) return console.warn('Listing outside the latest marketplace page or missing.');
    if (event.kind === 'sold' && row.status !== 'sold') {
      console.error('FAIL • purchase event arrived before the sold status was visible.');
    } else {
      console.log('PASS • GET /api/listings returned', row.mode, row.status);
    }
  } catch (err) {
    console.error('Could not verify listings:',err.message);
  }
});
