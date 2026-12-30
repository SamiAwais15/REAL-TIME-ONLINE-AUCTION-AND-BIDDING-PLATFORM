import { moderation } from './moderation.js';
import express from 'express';
import { auctions, Bid } from './auctions.js';
import session from 'express-session';
import MongoStore from 'connect-mongo';
import mongoose from 'mongoose';
import { auth, initializeUsers } from './auth.js';
import { sales, Order, startWorker } from './sales.js';
import { listings, Listing } from './listings.js';
import { createServer } from 'node:http';
import { initializeSocket } from './socket.js';
import { inbox } from './inbox.js';
import { Notification } from './inboxStore.js';
import { installDashboard } from './dashboard.js';

try {
  process.loadEnvFile(new URL('../.env', import.meta.url));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const app = express();
const server = createServer(app);
const port = Number(process.env.PORT ?? 5000);
const mongoUri = process.env.MONGODB_URI;

app.use(express.json({ limit: '32kb' }));

app.get('/api/health', async (_request, response) => {
  try {
    await mongoose.connection.db.admin().command({ ping: 1 });
    response.json({ api: 'ok', database: 'connected' });
  } catch (error) {
    console.error('MongoDB health check failed:', error.message);
    response.status(503).json({ api: 'ok', database: 'unavailable' });
  }
});

async function start() {
  const { APP_ORIGIN, SESSION_SECRET, NODE_ENV } = process.env;

  if (!mongoUri || !APP_ORIGIN || !SESSION_SECRET) {
    throw new Error('Set MONGODB_URI, APP_ORIGIN, and SESSION_SECRET in server/.env');
  }

  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });

  await initializeUsers();

  await Bid.init();

  await Order.init();
  await Notification.init();

  await Listing.collection.createIndex({
    mode: 1,
    status: 1,
    endsAt: 1,
  });

  // Support the newest 50 public listings in deterministic order.
  await Listing.collection.createIndex({ status: 1, createdAt: -1, _id: -1 });

  await Bid.collection.createIndex({
    bidder: 1,
    auction: 1,
  });

  app.use('/api', (request, response, next) => {
    if (request.method === 'POST' && request.get('origin') !== APP_ORIGIN) {
      return response.status(403).json({ message: 'Request origin is not allowed.' });
    }
    next();
  });

  const sessionMiddleware = session({
    name: 'auction.sid',
    secret: SESSION_SECRET,
    store: MongoStore.create({
      client: mongoose.connection.getClient(),
      dbName: mongoose.connection.name,
    }),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  });

  app.use('/api', sessionMiddleware);
  const io = initializeSocket(server, sessionMiddleware);
  app.set('io', io);
  await installDashboard(app, io);

  app.use('/api/auth', auth);
  app.use('/api/moderation', moderation);
  app.use('/api/listings', listings);
  app.use('/api/auctions', auctions);
  app.use('/api/notifications', inbox);
  app.use('/api', sales);

  app.use((error, _request, response, next) => {
    if (response.headersSent) return next(error);
    if (error.code === 'LIMIT_FILE_SIZE') {
      return response.status(413).json({ message: 'Images must be 3 MB or smaller.' });
    }
    if (error.name === 'MulterError' || error.type === 'entity.parse.failed') {
      return response.status(400).json({ message: 'Invalid request data.' });
    }
    if (error.type === 'entity.too.large') {
      return response.status(413).json({ message: 'Request is too large.' });
    }

    console.error(error);
    response.status(500).json({ message: 'Something went wrong. Try again.' });
  });

  server.listen(port, () => {
    console.log(`API listening at http://localhost:${server.address().port}`);
    console.log('Socket.IO server initialized.');
    console.log('Auction background worker started.');
    startWorker(io);
  });
}

start().catch(async (error) => {
  const message = error.message.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[redacted]');
  console.error('Server startup failed:', message);
  if (error.name === 'MongooseServerSelectionError') {
    console.error(mongoUri.includes('localhost')
      ? 'MONGODB_URI targets localhost. For Atlas, copy the Drivers URI into server/.env.'
      : 'Check your cluster address, network connection and Atlas IP access list.');
  }
  await mongoose.disconnect();
  process.exitCode = 1;
});
