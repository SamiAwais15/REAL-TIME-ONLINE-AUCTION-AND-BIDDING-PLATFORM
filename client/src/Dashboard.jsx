import { useEffect, useState } from 'react';
import { GoogleButton } from './Registration.jsx';
import './adminDashboard.css';

const pages = {
  home: 'Overview', approvals: 'Approvals', products: 'All products', pending: 'Reported products',
  hidden: 'Hidden products', users: 'Users', history: 'Decision history', password: 'Change password',
};
const labels = {
  approve: 'Approve', reject: 'Reject', hide: 'Hide', restore: 'Restore',
  dismiss: 'Dismiss reports', suspend: 'Suspend', reinstate: 'Reinstate',
};
const states = { pending: 'Waiting for approval', available: 'Approved · For sale', active: 'Approved · Auction', hidden: 'Hidden', rejected: 'Rejected', sold: 'Sold', unsold: 'Unsold' };
const money = cents => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const date = value => new Date(value).toLocaleString();

function useData(api, path) {
  const [result, setResult] = useState({});
  useEffect(() => {
    const controller = new AbortController();
    api(path, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ data }); })
      .catch(err => { if (!controller.signal.aborted) setResult({ error: err.message }); });
    return () => controller.abort();
  }, [api, path]);
  return result;
}

export function Submissions({ api }) {
  const [revision, refresh] = useState(0);
  return <details className="review">
    <summary>My submissions</summary>
    <button onClick={() => refresh(n => n + 1)}>Refresh</button>
    <MyListings key={revision} api={api} />
  </details>;
}

function MyListings({ api }) {
  const { data, error } = useData(api, '/listings/mine');
  if (!data) return <p>{error || 'Loading…'}</p>;
  return data.length ? data.map(row => <p key={row.id}><strong>{row.title}</strong> · {states[row.status]}
    {row.reason && <><br />{row.reason}</>}</p>) : <p>No submissions yet.</p>;
}

function GmailSettings({ api }) {
  const { data, error } = useData(api, '/auth/google/sender');
  if (!data) return <p role="status">{error || 'Checking Gmail…'}</p>;
  return <>
    <h2>Outgoing email</h2>
    <article><div>
      <strong>{data.sender ? 'Gmail sender · ' + data.sender : 'Connect a Gmail sender'}</strong>
      <p>Lotline sends signup codes, item approvals and account status updates from this mailbox.</p>
      {!data.enabled ? <small>Configure the Google client ID and secret on the server. Use {data.callback} as the redirect URI.</small> :
        <GoogleButton api={api} sender />}
      {data.failed > 0 && <p role="status">{data.failed} emails awaiting retry. Check Gmail permissions if this persists.</p>}
    </div></article>
  </>;
}

function Overview({ stats, go }) {
  return <>
    <div className="metrics">
      {[
        ['Registered users', stats.users, 'users'], ['Total products', stats.products, 'products'],
        ['Live auctions', stats.auctions], ['Orders', stats.orders],
        ['Sales value', money(stats.total)], ['Suspended users', stats.suspended, 'users'],
      ].map(([name, value, link]) => <div key={name}>
        <span>{name}</span><strong>{value}</strong>
        {link && <button onClick={() => go(link, name === 'Suspended users')}>View →</button>}
      </div>)}
    </div>
    <h2>Review queues</h2>
    <div className="queues">
      {[
        ['approvals', stats.approvals, 'New submissions', 'Approve or reject products before they go on sale.'],
        ['pending', stats.reported, 'Reported products', 'Read reports and decide whether to hide a product.'],
        ['hidden', stats.hidden, 'Hidden products', 'Review previous decisions and restore eligible products.'],
      ].map(([key, count, title, hint]) => <button key={key} onClick={() => go(key)}>
        <b>{count}</b><span><strong>{title}</strong><small>{hint}</small></span><span>→</span>
      </button>)}
    </div>
  </>;
}

function Actions({ actions, row, user, api, done }) {
  const [choice, choose] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const note = new FormData(event.currentTarget).get('note');
    const path = user ? 'users/' + row._id : row._id + '/decision';
    setBusy(true);
    try {
      const result = await api('/moderation/' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: choice, note, version: (user ? row.accessVersion : row.reviewVersion) ?? 0 }),
      });
      done(labels[choice] + ' · ' + result.message);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  if (!choice) return <div className="actions">{actions.map(key =>
    <button key={key} className={key} onClick={() => { choose(key); setError(''); }}>{labels[key]}</button>
  )}</div>;
  return <form onSubmit={submit}>
    <label>{choice === 'reject' ? 'Reason shown to the seller' : 'Reason for the admin record'}
      <textarea name="note" maxLength={400} required />
    </label>
    <button disabled={busy} className={choice}>Confirm · {labels[choice]}</button>
    <button type="button" disabled={busy} onClick={() => choose('')}>Cancel</button>
    {error && <p role="alert">{error}</p>}
  </form>;
}

function History({ records }) {
  return [...records].reverse().map(d => <div className="log" key={d._id}>
    <strong>{labels[d.action]}</strong> · {d.by} · {date(d.at)}
    <p>{d.note}</p>
    {d.reports?.map(r => <p key={r._id}>Report · {r.reason}</p>)}
  </div>);
}

function Person({ row, api, done }) {
  return <article>
    <div className="initial">{row.email[0].toUpperCase()}</div>
    <div><strong>{row.email}</strong>
      <p>{row.admin ? 'Administrator' : row.suspended ? 'Suspended' : 'Active'} · Joined {date(row.createdAt)}</p>
      {!!row.accessLog?.length && <details><summary>Account history</summary><History records={row.accessLog} /></details>}
      {!row.admin && <Actions actions={[row.suspended ? 'reinstate' : 'suspend']} user {...{ row, api, done }} />}
    </div>
  </article>;
}

function Product({ row, api, done, view }) {
  const [opened] = useState(Date.now);
  const expired = row.mode === 'auction' && Date.parse(row.endsAt) <= opened;
  const actions = [];
  if (row.status === 'pending') {
    if (!expired) actions.push('approve');
    actions.push('reject');
  }
  if (row.status === 'hidden' && !expired) actions.push('restore');
  if (row.reports?.length) actions.push('dismiss');
  if (row.status === 'available' || (row.status === 'active' && !row.bidCount && !expired)) actions.push('hide');
  return <article>
    <a href={'/api/moderation/' + row._id + '/image'} target="_blank" rel="noreferrer">
      <img src={'/api/moderation/' + row._id + '/image'} alt={row.title} loading="lazy" />
    </a>
    <div><small>{states[row.status]} · {money(row.priceCents)}{row.mode === 'auction' && ' starting price'}</small>
      <h3>{row.title}</h3>
      <p>{row.description}</p>
      <small>Seller · {row.seller?.email || 'Unavailable'}</small>
      {row.endsAt && <small>{row.bidCount || 0} bids · {expired ? 'Ended' : 'Ends'} {date(row.endsAt)}</small>}
      {view === 'history' ? <History records={row.decisions} /> : <>
        {row.reports?.map(r => <p className="flag" key={r._id}>Report · {date(r.at)}<br />{r.reason}</p>)}
        {row.status === 'hidden' && <p>Hidden because · {row.decisions.at(-1).note}</p>}
        {expired && ['pending','hidden'].includes(row.status) && <p>The auction deadline has passed. It cannot go live.</p>}
        {!!row.reports?.length && !actions.includes('hide') && <p>Existing bids and closed sales are protected.</p>}
        <Actions {...{ actions, row, api, done }} />
      </>}
    </div>
  </article>;
}

function Records({ api, path, view, done, page, setPage }) {
  const { data, error } = useData(api, path);
  if (!data) return <p role="status">{error || 'Loading…'}</p>;
  const Card = view === 'users' ? Person : Product;
  return <>
    {!data.items.length && <p className="empty">No {pages[view].toLowerCase().replace('all ', '')} to show.</p>}
    {data.items.map(row => <Card key={row._id} {...{ row, api, view, done }} />)}
    {(page > 0 || data.more) && <footer>
      <button disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
      Page {page + 1}
      <button disabled={!data.more} onClick={() => setPage(page + 1)}>Next</button>
    </footer>}
  </>;
}

function Workspace({ api, view, go, done, suspended }) {
  const { data, error } = useData(api, '/moderation/stats');
  const [page, setPage] = useState(0);
  const [q, setQ] = useState('');
  const [blocked, setBlocked] = useState(suspended);
  const users = view === 'users';
  const path = '/moderation' + (users ? '/users?' : '?view=' + view + '&') +
    new URLSearchParams({ page, q, suspended: blocked ? 1 : 0 });
  if (view === 'home') return data ? <><Overview stats={data} go={go} /><GmailSettings api={api} /></> : <p>{error || 'Loading…'}</p>;
  return <>
    <form className="search" onSubmit={event => {
      event.preventDefault();
      setQ(new FormData(event.currentTarget).get('q'));
      setPage(0);
    }}>
      <input type="search" name="q" aria-label="Search" maxLength={100} placeholder={users ? 'Email address' : 'Product title'} />
      <button>Search</button>
      {users && <label><input type="checkbox" checked={blocked} onChange={e => { setBlocked(e.target.checked); setPage(0); }} /> Suspended only</label>}
    </form>
    <Records key={path} {...{ api, path, view, done, page, setPage }} />
  </>;
}

function PasswordForm({ api, email }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const { currentPassword, newPassword, confirmation } = Object.fromEntries(new FormData(form));
    if (newPassword !== confirmation) return setMessage('New passwords do not match.');
    setBusy(true);
    setMessage('');
    try {
      await api('/dashboard/password', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dashboard-Account': encodeURIComponent(email) },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      form.reset();
      window.location.reload();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }
  return <article><form onSubmit={submit} style={{ width: '100%', maxWidth: 440, border: 0, margin: 0 }}>
    <input type="hidden" autoComplete="username" value={email} />
    <p>Choose at least 12 characters. You will be signed out on all devices.</p>
    {Object.entries({ currentPassword: 'Current password', newPassword: 'New password', confirmation: 'Confirm new password' }).map(([name, label]) =>
      <label key={name}>{label}
        <input type="password" name={name} required minLength={12} disabled={busy}
          autoComplete={name === 'currentPassword' ? 'current-password' : 'new-password'}
          style={{ display: 'block', width: '100%', margin: '4px 0 16px' }} />
      </label>)}
    <button className="approve" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button>
    <p role="status" hidden={!message}>{message}</p>
  </form></article>;
}

export function Dashboard({ api, email, exit, signOut, notice, gmailReturn }) {
  const [view, setView] = useState('home');
  const [revision, update] = useState(0);
  const [message, setMessage] = useState(gmailReturn === '#gmail' ? 'Gmail connected.' :
    gmailReturn === '#gmail-failed' ? 'Gmail connection failed. Check the sender and grant permission to send mail.' : '');
  const [suspended, setSuspended] = useState(false);
  function done(text) {
    setMessage(text);
    update(n => n + 1);
  }
  function go(key, filter = false) {
    setView(key);
    setSuspended(filter);
    done('');
  }
  return <main className="admin">
    <aside>
      <div className="brand"><b>L</b> Lotline</div>
      <nav aria-label="Administration">{Object.entries(pages).map(([key, name]) =>
        <button key={key} aria-current={view === key ? 'page' : undefined} onClick={() => go(key)}>{name}</button>
      )}</nav>
      <div className="account"><small>{email}</small>
        <button onClick={exit}>Marketplace ↗</button><button onClick={signOut}>Sign out</button>
      </div>
    </aside>
    <section>
      <header><div><small>ADMINISTRATION</small><h1>{pages[view]}</h1></div>
        {view !== 'password' && <button onClick={() => done('')}>↻ Refresh</button>}
      </header>
      {(notice || message) && <p role="status">{notice || message}</p>}
      {view === 'password' ? <PasswordForm api={api} email={email} /> : <Workspace key={revision} {...{ api, view, go, done, suspended }} />}
    </section>
  </main>;
}
