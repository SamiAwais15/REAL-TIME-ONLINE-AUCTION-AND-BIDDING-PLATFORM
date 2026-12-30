import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { socket } from './socket.js';
import './dashboard.css';

const views = {
  listings: 'My listings', active: 'Active bids', bids: 'Bid history',
  wins: 'Auctions won', purchases: 'Purchases', sales: 'Sales',
};
const filters = {
  all: 'All listings', live: 'Live auctions', available: 'Available now',
  sold: 'Sold', unsold: 'Unsold',
};
const notes = {
  listings: 'Auction and fixed-price listings, newest first.',
  active: 'Your highest bid on each open auction, ending soonest first.',
  bids: 'Every accepted bid. Status reflects the current auction result.',
  wins: 'Winning orders from completed auctions.',
  purchases: 'Your fixed-price orders. Auction purchases appear in Auctions won.',
  sales: 'Fixed-price and auction orders. Amounts show order value before any fees.',
};
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const usd = cents => money.format(cents / 100);
const date = value => value ? new Date(value).toLocaleString(undefined, {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
}) : 'Date unavailable';

function Icon({ name }) {
  const paths = {
    menu: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    settings: 'M4 6h6m4 0h6M4 12h10m4 0h2M4 18h2m4 0h10M10 4v4m6 2v4m-8 2v4',
    close: 'M6 6l12 12M6 18L18 6',
    refresh: 'M20 10a8 8 0 1 0-2 8M20 4v6h-6',
    box: 'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
    gavel: 'M4 21h12M10 4l4-3 8 8-4 4z M8 6l8 8-4 4-8-8z M9 15l-6 6',
    trophy: 'M7 3h10v6a5 5 0 0 1-10 0zM7 5H3v2q0 5 5 5M17 5h4v2q0 5-5 5M12 14v6m-5 1h10',
    sales: 'M3 20h18M5 16v-4m6 4V8m6 8V4',
  };
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

async function api(email, path, body, signal) {
  const response = await fetch('/api/dashboard' + path, {
    credentials: 'same-origin', cache: 'no-store', signal,
    method: body ? 'POST' : 'GET',
    headers: { 'X-Dashboard-Account': encodeURIComponent(email),
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.message || 'Could not reach your dashboard. Try again.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function Settings({ email, profile, onSaved, expire }) {
  // Follow updates from other tabs without overwriting an edit in progress.
  const [draft, setDraft] = useState(null);
  const name = draft ?? profile.displayName;
  const [saving, setSaving] = useState('');
  const [notice, setNotice] = useState(null);
  async function save(e, field) {
    e.preventDefault();
    const form = e.currentTarget;
    if (saving) return;
    const values = Object.fromEntries(new FormData(form));
    setSaving(field);
    setNotice(null);
    try {
      if (field === 'password' && values.newPassword !== values.confirm) {
        throw new Error('The new passwords must match.');
      }
      delete values.confirm;
      const result = await api(email, '/' + field, values);
      if (field === 'password') return expire();
      onSaved(result.profile);
      setDraft(null);
      setNotice({ field, message: 'Display name saved.' });
    } catch (err) {
      if ([401,409].includes(err.status)) return expire();
      setNotice({ field, message: err.message, error: true });
    } finally {
      setSaving('');
    }
  }
  function feedback(field) {
    return notice?.field === field && <p role={notice.error ? 'alert' : 'status'}>{notice.message}</p>;
  }
  return <div className="ad-settings">
    <form onSubmit={e => save(e, 'profile')}>
      <h3>Profile</h3>
      {profile.joined && <p>Member since {new Date(profile.joined).toLocaleDateString(undefined, {
        month: 'long', year: 'numeric',
      })}</p>}
      <label>Account email<input value={email} readOnly autoComplete="username" /></label>
      <label>Display name<input value={name} name="displayName" required maxLength={50}
        disabled={saving === 'profile'} autoComplete="nickname"
        onChange={e => setDraft(e.target.value)} /></label>
      <p>This name appears on your dashboard.</p>
      <button disabled={!!saving || !name.trim() || name.trim() === profile.displayName}>
        {saving === 'profile' ? 'Saving…' : 'Save name'}</button>
      {feedback('profile')}
    </form>
    <form onSubmit={e => save(e, 'password')}>
      <h3>Change password</h3>
      <input hidden readOnly name="" value={email} autoComplete="username" />
      <label>Current password<input type="password" name="currentPassword" autoComplete="current-password" required /></label>
      <label>New password<input type="password" name="newPassword" autoComplete="new-password" minLength={12} required /></label>
      <label>Confirm new password<input type="password" name="confirm" autoComplete="new-password" minLength={12} required /></label>
      <p>Use at least 12 characters and at most 72 UTF-8 bytes. Changing your password signs you out on all devices.</p>
      <button disabled={!!saving}>{saving === 'password' ? 'Saving…' : 'Change password and sign out'}</button>
      {feedback('password')}
    </form>
  </div>;
}

function ActivityRow({ row, view }) {
  const listing = view === 'listings';
  const bid = view === 'active' || view === 'bids';
  const state = row.status.toLowerCase();
  const when = view === 'active' || (listing && state === 'active') ? 'Ends' : state === 'finalizing' && listing ? 'Ended' :
    view === 'bids' ? 'Bid placed' : listing ? (state === 'available' ? 'Listed' : 'Closed') : 'Ordered';
  const label = listing && row.mode === 'auction'
    ? (row.bidCount ? 'Highest bid' : 'Starting price') : 'Order value';
  return <li>
    <img src={'/api/listings/' + row.listingId + '/image'} alt="" loading="lazy" />
    <div className="ad-title">
      <strong>{row.title}</strong>
      <small>{row.mode === 'auction' ? 'Auction' : 'Fixed price'} · {when} {date(row.date)}</small>
    </div>
    <div className="ad-price" aria-label={bid ? 'Your bid' : undefined}>
      <strong>{bid ? 'You ' : ''}{usd(row.amountCents)}</strong>
      <small>{bid && row.highestBidCents != null ? 'High ' + usd(row.highestBidCents)
        : listing && row.mode === 'direct' ? 'Price' : label}</small>
    </div>
    <span className="ad-state" data-state={state}>{state === 'active' ? 'Live' : state[0].toUpperCase() + state.slice(1)}</span>
  </li>;
}

function Panel({ email, close, expire }) {
  const [view, setView] = useState('listings');
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  function profileSaved(profile) {
    setResult(previous => previous && { ...previous, profile });
    refresh();
  }
  const query = new URLSearchParams({view: view === 'settings' ? 'listings' : view, filter, page}).toString();
  function choose(next, category = 'all') {
    setView(next); setPage(1); setFilter(category);
  }
  useEffect(() => {
    let timer;
    const queue = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; setRevision(n => n + 1); }, 250);
    };
    const events = ['connect', 'profile:changed', 'notification:new', 'marketplace:changed', 'auction:closed', 'bid:updated'];
    const resume = () => { if (document.visibilityState === 'visible') queue(); };
    events.forEach(event => socket.on(event, queue));
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', queue);
    const fallback = setInterval(resume, 30000);
    return () => {
      clearTimeout(timer); clearInterval(fallback);
      events.forEach(event => socket.off(event, queue));
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', queue);
    };
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    api(email, '?' + query, undefined, ctrl.signal).then(data => {
      if (ctrl.signal.aborted) return;
      setResult({ ...data, query });
      setError(null);
    }).catch(err => {
      if (ctrl.signal.aborted) return;
      if ([401,409].includes(err.status)) setResult(null);
      setError(err);
    });
    return () => ctrl.abort();
  }, [query, revision, email]);
  const current = result?.query === query ? result : null;
  const name = result?.profile.displayName || email.split('@')[0];
  const stats = result?.stats;
  const cards = [
    ['box', 'Open listings', stats?.open], ['gavel', 'Active bids', stats?.active],
    ['trophy', 'Auctions won', stats?.won], ['sales', 'Sales value', stats && usd(stats.salesCents)],
  ];
  return <>
    <div className="ad-head">
      <span className="ad-avatar" aria-hidden="true">{Array.from(name)[0]?.toUpperCase()}</span>
      <div><small>My dashboard</small><h2 id="ad-heading">{name}</h2></div>
      <button aria-label="Account settings" aria-pressed={view === 'settings'} onClick={() => choose('settings')}><Icon name="settings" /><span>Settings</span></button>
      <button aria-label="Close dashboard" onClick={close}><Icon name="close" /></button>
    </div>
    <div className="ad-body">
      <div className="ad-cards">
        {cards.map(([icon,label,number]) => <div key={label}>
          <small><Icon name={icon} />{label}</small><strong>{number ?? '—'}</strong>
        </div>)}
      </div>
      <nav aria-label="Dashboard sections">
        {Object.entries(views).map(([key,title]) =>
          <button key={key} aria-pressed={view === key} onClick={() => choose(key)}>{title}</button>)}
      </nav>
      {error && <div role="alert">{error.message}{' '}
        {[401,409].includes(error.status) ? <button onClick={expire}>Reload</button> : <button onClick={refresh}>Retry</button>}
      </div>}
      {view === 'settings' ? (result && <Settings email={email} profile={result.profile} onSaved={profileSaved} expire={expire} />)
        : <>
        <div className="ad-tools">
          <p>{notes[view]}</p>
          {view === 'listings' && <select value={filter} aria-label="Filter listings"
            onChange={e => choose('listings', e.target.value)}>
            {Object.entries(filters).map(([key,title]) => <option key={key} value={key}>{title}</option>)}
          </select>}
          <button aria-label="Refresh dashboard" onClick={refresh}><Icon name="refresh" /></button>
        </div>
        {!current && !error && <p role="status">Loading activity…</p>}
        {current && (current.rows.length ? <ul>{current.rows.map((row,index) =>
          <ActivityRow key={row.listingId + '-' + index} row={row} view={view} />)}</ul>
          : <p className="ad-empty">{page > 1 ? 'No more results.' : 'No activity in this view yet.'}</p>)}
        {current && (page > 1 || current.hasMore) && <div className="ad-pages">
          <button disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page}</span>
          <button disabled={!current.hasMore} onClick={() => setPage(page + 1)}>Next</button>
        </div>}
      </>}
    </div>
  </>;
}

function expire() { window.location.reload(); }

export function AccountDashboard({ email }) {
  const dialog = useRef(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    // An offline device can miss account:expired and reconnect with a revoked cookie.
    function connectionFailed(error) {
      if (error.data?.code === 'SESSION_EXPIRED') expire();
    }
    socket.on('account:expired', expire);
    socket.on('connect_error', connectionFailed);
    return () => {
      socket.off('account:expired', expire);
      socket.off('connect_error', connectionFailed);
    };
  }, []);
  return <>
    <button className="ad-open" type="button" aria-haspopup="dialog" onClick={event => {
      event.currentTarget.closest('[popover]')?.hidePopover();
      setOpen(true);
      dialog.current.showModal();
    }}><Icon name="menu" />My dashboard</button>
    {createPortal(<dialog className="account-dash" aria-labelledby="ad-heading" ref={dialog} onClose={() => setOpen(false)}>
      {open && <Panel email={email} close={() => dialog.current.close()} expire={expire} />}
    </dialog>, document.body)}
  </>;
}
