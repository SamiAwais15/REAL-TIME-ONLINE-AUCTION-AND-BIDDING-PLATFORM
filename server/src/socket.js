import { Server } from 'socket.io';
import { registerAuctionRooms } from './auctionRooms.js';
import { registerPrivateRoom } from './notifications.js';

export function initializeSocket(server, sessionMiddleware) {
  if (typeof sessionMiddleware !== 'function') {
    throw new TypeError('Pass the Express session middleware to initializeSocket(server, sessionMiddleware).');
  }
  if (!process.env.APP_ORIGIN) throw new Error('APP_ORIGIN is required.');
  const io = new Server(server, {
    cors: { origin: process.env.APP_ORIGIN, methods: ['GET', 'POST'], credentials: true },
    allowRequest(req, callback) {
      const origin = req.headers.origin;
      callback(null, origin === process.env.APP_ORIGIN ||
        (!origin && req.headers['sec-fetch-site'] !== 'cross-site'));
    },
  });
  io.engine.use((req, res, next) => {
    if (req._query?.sid !== undefined) return next();
    sessionMiddleware(req, res, next);
  });
  io.on('connection', socket => {
    console.log('Client connected:', socket.id);
    registerAuctionRooms(socket);
    registerPrivateRoom(socket).catch(error => {
      console.error('[private] Room join failed', error.name);
      socket.emit('notification:status', 'join-failed');
    });
    socket.emit('connection-success', {
      message: 'Real-time connection established.',
      socketId: socket.id, serverTime: new Date().toISOString(),
    });
    socket.on('disconnect', reason => console.log('Disconnect',reason));
  });
  return io;
}
