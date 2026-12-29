import { saveAlerts } from './inboxStore.js';

// For one Socket.IO server and the shared Express session middleware.
export async function registerPrivateRoom(socket) {
  const session = socket.request.session;
  const expected = socket.handshake.auth?.accountEmail;
  const report = status => {
    if (process.env.NODE_ENV !== 'production') {
      console.log('[private]', socket.id, status);
    }
    socket.emit('notification:status', status);
  };
  if (!session) return report('missing-middleware');
  if (!session.userId) return report(expected ? 'missing-session' : 'guest');
  // React supplies its current account to detect a stale tab. A session
  // cookie alone is sufficient for clients that omit this optional check.
  if (expected !== undefined && expected !== session.email) return report('account-mismatch');

  // Only the verified server-side session selects the room.
  await socket.join('user:' + String(session.userId));
  if (socket.connected) report('joined');
}

export async function emitPrivate(io, userId, event, alert) {
  const room = 'user:' + String(userId);
  const sockets = await io.in(room).fetchSockets();
  const sent = await Promise.all(sockets.map(async socket => {
    const req = socket.request;
    // A logout or session rotation can invalidate an already open socket.
    const current = await new Promise((resolve, reject) => {
      req.sessionStore.get(req.sessionID, (error, session) => {
        if (error) reject(error);
        else resolve(session);
      });
    });
    if (!socket.connected) return false;
    if (!current?.userId || String(current.userId) !== String(userId) ||
        current.email !== req.session.email ||
        (current.cookie?.expires && new Date(current.cookie.expires) <= new Date())) {
      await socket.leave(room);
      socket.emit('notification:status', 'missing-session');
      return false;
    }
    socket.emit(event, alert);
    return true;
  }));
  if (process.env.NODE_ENV !== 'production' && event === 'notification:new' && alert.type !== 'ending') {
    console.log('[private]', alert.type, 'in room', sockets.length, 'sent', sent.filter(Boolean).length);
  }
  return sent.some(Boolean);
}

// Reminders come from the scheduled scan. An offline inbox is also a success.
export async function notifyUser(io, user, alert) {
  const inserted = await saveAlerts([{ user, alert }]);
  if (inserted) await emitAlerts(io, [{ user, alert }]);
  return true;
}

export async function emitAlerts(io, entries) {
  for (let i = 0; i < entries.length; i += 20) {
    await Promise.all(entries.slice(i, i + 20).map(async ({ user, alert }) => {
      try {
        await emitPrivate(io, user, 'notification:new', alert);
      } catch (error) {
        console.error('Saved alert could not be pushed', alert.type, error.name);
      }
    }));
  }
}

export function bidAlerts(receipt, update, people) {
  const amount = (receipt.amountCents / 100).toFixed(2);
  const text = people.title + ' · $' + amount;
  function entry(user, type, message) {
    return { user, alert: {
      id: receipt.bidId + ':' + type,
      auctionId: update.auctionId,
      type,
      message: message + ' · ' + text,
    } };
  }
  const tasks = [
    entry(people.bidder, 'leading', 'You placed the highest bid'),
    entry(people.seller, 'new-bid', 'New bid on your listing'),
  ];
  if (people.previous && people.previous !== people.bidder) {
    tasks.push(entry(people.previous, 'outbid', 'You were outbid'));
  }
  return tasks;
}
