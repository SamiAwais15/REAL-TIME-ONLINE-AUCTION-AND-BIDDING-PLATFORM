import { useEffect, useState } from 'react';
import { socket } from './socket.js';
import './inbox.css';

const labels = {
  'contacts-ready': 'Contacts exchanged',
  'direct-purchased': 'Purchased', 'direct-sold': 'Sold',
  'new-bid': 'New bid', leading: 'Leading', outbid: 'Outbid', ending: 'Ending soon',
  'auction-sold': 'Sold', 'auction-unsold': 'Unsold',
  'auction-won': 'Won', 'auction-lost': 'Auction ended',
};

async function request(email, path, { body, signal } = {}) {
  const response = await fetch('/api/notifications' + path, {
    method: body ? 'POST' : 'GET',
    signal, credentials: 'same-origin', cache: 'no-store',
    headers: {
      'X-Inbox-Account': encodeURIComponent(email),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401 || response.status === 409) {
    throw new Error('Session changed. Refresh and sign in again.');
  }
  if (response.status === 400 || response.status === 404) {
    throw new Error((await response.json()).message);
  }
  if (!response.ok) throw new Error('Inbox request failed (HTTP ' + response.status + ').');
  return response.json();
}

function DealContact({ note, saving, change }) {
  const [editing, setEditing] = useState(false);
  const { party, submitted, ready, phone } = note.contact;
  if (phone) return (
    <p className="deal-contact">
      {party === 'seller' ? 'Seller' : party === 'winner' ? 'Winner' : 'Buyer'}’s phone{' '}
      <a href={'tel:' + phone}>{phone}</a>
    </p>
  );

  if (submitted && !editing) return (
    <div className="deal-contact" role="status">
      Number saved. Waiting for the {party}.{' '}
      <button type="button" onClick={() => setEditing(true)}>Change number</button>
    </div>
  );

  async function submit(event) {
    event.preventDefault();
    const phone = new FormData(event.currentTarget).get('phone');
    if (await change('/deals/' + (note.auctionId ?? note.listingId) + '/contact', { phone })) {
      setEditing(false);
    }
  }

  return (
    <form className="deal-contact" onSubmit={submit}>
      <label>
        Your phone number
        <input type="tel" name="phone" autoComplete="tel" required maxLength={32}
          placeholder="+1 202 555 0123" />
      </label>
      <p>{ready && <>The {party} has added their number. </>}
        Only you and the {party} will see each other’s numbers once you both submit for this order.
      </p>
      <button type="submit" disabled={saving}>{submitted ? 'Update number' : 'Share my number'}</button>
      {editing && <button type="button" disabled={saving} onClick={() => setEditing(false)}>Cancel</button>}
    </form>
  );
}

// Mount with key={email} so an account change also clears the previous page.
export function LiveNotifications({ email, onUnread }) {
  const [cursors, setCursors] = useState([]);
  const before = cursors.at(-1) ?? '';
  const [page, setPage] = useState(null);
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [writeError, setWriteError] = useState('');
  const data = page?.before === before && page?.email === email ? page : null;

  useEffect(() => {
    let timer;
    function refresh() {
      // Coalesce a burst of alerts without postponing the refresh indefinitely.
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        setRevision(n => n + 1);
      }, 100);
    }
    function visible() {
      if (document.visibilityState === 'visible') refresh();
    }
    socket.on('notification:new', refresh);
    socket.on('inbox:changed', refresh);
    socket.on('notification:status', refresh);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', refresh);
    return () => {
      clearTimeout(timer);
      socket.off('notification:new', refresh);
      socket.off('inbox:changed', refresh);
      socket.off('notification:status', refresh);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', refresh);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    request(email, before ? '?before=' + before : '', { signal }).then(result => {
      if (signal.aborted) return;
      setPage({ ...result, before, email });
      onUnread(result.unreadCount);
      setError('');
    }).catch(err => {
      if (signal.aborted) return;
      setPage(null);
      setError(err.message);
    });
    return () => controller.abort();
  }, [email, before, revision, onUnread]);

  async function change(path, body) {
    setSaving(true);
    setWriteError('');
    try {
      await request(email, path, { body });
      return true;
    } catch (err) {
      setWriteError(err.message);
    } finally {
      setSaving(false);
      setRevision(n => n + 1);
    }
  }

  return (
    <section className="auction-inbox" aria-label="Notifications">
      <header>
        <h2>Notifications</h2>
        {data && <span className="inbox-count" role="status">{data.unreadCount} unread</span>}
        {data && !before && data.items.length > 0 && (
          <button type="button" disabled={saving || !data.unreadCount}
            onClick={() => change('/read-all', { through: data.items[0].id })}>
            Mark all as read
          </button>
        )}
      </header>
      {error && <p role="alert">{error} <button type="button"
        onClick={() => setRevision(n => n + 1)}>Retry</button></p>}
      {writeError && !error && <p role="alert">{writeError} Please try again.</p>}
      {!error && !data && <p>Loading notifications…</p>}
      {data?.items.length === 0 && <p>Your bid updates, reminders and auction results will appear here.</p>}
      <ol>
        {data?.items.map(note => (
          <li key={note.id} data-unread={!note.readAt} data-kind={note.type}>
            <div>
              <strong>{labels[note.type] ?? 'Auction update'}</strong>
              <time dateTime={note.createdAt}>{new Date(note.createdAt).toLocaleString()}</time>
              <p>{note.message}</p>
              {note.contact && <DealContact note={note} saving={saving} change={change} />}
            </div>
            <button type="button" disabled={saving} onClick={() =>
              change('/' + note.id + '/read', { read: !note.readAt })}>
              {note.readAt ? 'Mark unread' : 'Mark read'}
            </button>
          </li>
        ))}
      </ol>
      {data && (before || data.next) && (
        <footer>
          {before && <button type="button" disabled={saving} onClick={() => setCursors([])}>Latest</button>}
          {before && <button type="button" disabled={saving}
            onClick={() => setCursors(cursors.slice(0, -1))}>Newer</button>}
          <span>Page {cursors.length + 1}</span>
          {data.next && <button type="button" disabled={saving}
            onClick={() => setCursors([...cursors, data.next])}>Older</button>}
        </footer>
      )}
    </section>
  );
}
