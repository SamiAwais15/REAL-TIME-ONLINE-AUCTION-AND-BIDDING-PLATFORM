import { Dashboard, Submissions } from './Dashboard.jsx';
import { Brand, Catalogue, Dialog, Icon } from './Catalogue.jsx';
import { useCallback, useEffect, useState, useRef } from 'react';
import { AccountDashboard } from './AccountDashboard.jsx';
import { LiveNotifications } from './LiveNotifications.jsx';
import { useLiveListings } from './useLiveListings.js';
import { markSold } from './marketplaceSync.mjs';
import { Login } from './Registration.jsx';
import { LotDetails, Sell } from './Trade.jsx';
import './App.css';
import { useOrderResults } from './useOrderResults.js';
import { useAuctionConnection } from './useAuctionConnection.js';

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

async function api(path, options) {
  const response = await fetch(`/api${path}`, options);
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('The API is unavailable. Check that the server is running.');
  }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message ?? 'Request failed.'), { status: response.status });
  return data;
}


function MyOrders({ email }) {
  const { rows, error } = useOrderResults(email);

  return (
    <section className="order-history">
      <h2>Orders & results</h2>
      {error && (
        <p role="alert">{error}</p>
      )}
      {!rows && !error && (
        <p>Loading results...</p>
      )}
      {rows?.length === 0 && (
        <p>No results yet.</p>
      )}
      {rows?.map(row => (
        <article key={row.listing}>
          <h3>{row.title}</h3>
          <p>
            Result: <strong>{row.result}</strong>
            {row.orderId && (row.contactsExchanged
              ? ' · Contacts exchanged in Notifications'
              : ' · Exchange phone numbers in Notifications')}
          </p>
          {row.amount != null && (
            <p>
              {row.result === 'Outbid'
                ? 'Winning price'
                : 'Final price'}
              {' '}
              {currency.format(row.amount / 100)}
            </p>
          )}
          <p>
            Date: {new Date(row.date).toLocaleString()}
          </p>
          {row.orderId && (
            <small>
              Order ID: {row.orderId}
            </small>
          )}
          <hr />
        </article>
      ))}

    </section>
  );
}

export default function App() {

  const [resume, setResume] = useState(null);
  const [admin, setAdmin] = useState(false);
  const [email, setEmail] = useState(null);
  const [ready, setReady] = useState(false);
  const [accountNotice, setAccountNotice] = useState('');
  const accountChannel = useRef(null);
  const [sessionCheck, setSessionCheck] = useState(0);
  const refreshAccount = useCallback(() => setSessionCheck(value => value + 1), []);
  const { isConnected, privateStatus } = useAuctionConnection(ready, email, refreshAccount);

  // Tabs in the same browser profile share the session cookie. Re-read the
  // server's account on a change without storing or broadcasting credentials.
  useEffect(() => {
    if (!window.BroadcastChannel) return;
    const channel = new BroadcastChannel('auction-session');
    accountChannel.current = channel;
    channel.onmessage = refreshAccount;
    return () => {
      channel.close();
      accountChannel.current = null;
    };
  }, [refreshAccount]);

  useEffect(() => {
    let active = true;
    api('/auth/me')
      .then(account => {
        if (!active) return;
        setAccountNotice('');
        setResume(null);
        setAdmin(account.admin === true);
        setEmail(account.email);
      })
      .catch(error => { if (active) setAccountNotice(error.message); })
      .finally(() => { if (active) setReady(true); });

    return () => { active = false; };
  }, [sessionCheck]);

  function changeAccount(nextEmail, nextAdmin = false, target = null) {
    setResume(target);
    setAdmin(nextAdmin);
    setAccountNotice(nextEmail ? '' : 'Signed out.');
    setEmail(nextEmail);
    accountChannel.current?.postMessage('changed');
  }

  // Discard the previous account's cards, forms and pending UI updates together.
  return <Marketplace admin={admin} resume={resume} key={email} email={email} ready={ready} changeAccount={changeAccount}
    accountNotice={accountNotice} isConnected={isConnected} privateStatus={privateStatus} />;
}

function readSaved() {
  try {
    const list = JSON.parse(localStorage.getItem('lotline.saved'));
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

function Marketplace({ admin, email, ready, changeAccount, accountNotice, isConnected, privateStatus, resume }) {
  const [items, setItems, retry, error, loaded] = useLiveListings(ready, email);
  const [panel, setPanel] = useState(() => {
    const hash = window.location.hash;
    if (admin && ['#gmail', '#gmail-failed'].includes(hash)) {
      return { view: 'admin', gmailReturn: hash };
    }
    if (!email && ['#google', '#google-failed'].includes(hash)) return { view: 'login', googleReturn: hash };
    return email ? resume : null;
  });
  useEffect(() => {
    if (panel?.googleReturn || panel?.gmailReturn) window.history.replaceState(null, '', window.location.pathname);
  }, [panel]);
  const [notice, setNotice] = useState('');
  const [query, search] = useState('');
  const [watching, watch] = useState(false);
  const [saved, setSaved] = useState(readSaved);
  const [order, setOrder] = useState(null);
  const [unread, setUnread] = useState(0);
  const [revision, reset] = useState(0);
  const inbox = useRef(null);
  const account = useRef(null);
  const selected = items.find(item => item._id === panel?.id);
  const close = () => setPanel(null);
  function show(next) {
    account.current?.hidePopover();
    setPanel(next);
  }
  function navigate(toWatchlist) {
    watch(toWatchlist);
    search('');
    reset(n => n + 1);
    window.scrollTo(0, 0);
  }
  function sell() {
    const target = { view: 'sell' };
    show(email ? target : { view: 'login', target });
  }
  function toggle(id) {
    const next = saved.includes(id) ? saved.filter(value => value !== id) : [...saved, id];
    setSaved(next);
    try { localStorage.setItem('lotline.saved', JSON.stringify(next)); }
    catch { setNotice('Storage unavailable. Saved lots will reset on reload.'); }
  }
  function sold(id, orderId) {
    setOrder({ id, orderId });
    setItems(previous => markSold(previous, id));
  }
  async function signOut() {
    account.current?.hidePopover();
    try {
      await api('/auth/logout', { method: 'POST' });
      changeAccount(null);
    } catch (err) {
      setNotice(err.message);
    }
  }

  if (email && admin && panel?.view === 'admin') {
    return <Dashboard gmailReturn={panel.gmailReturn} api={api} email={email} exit={close} signOut={signOut} notice={notice} />;
  }

  return <>
    <header className="mast">
      <div className="wrap head">
        <button className="home" aria-label="Lotline home" onClick={() => navigate(false)}><Brand /></button>
        <nav aria-label="Browse">
          <button aria-pressed={!watching} onClick={() => navigate(false)}>Discover</button>
          <button aria-pressed={watching} onClick={() => navigate(true)}>
            <Icon name="heart" size={17} /> Watchlist{saved.length > 0 && ' (' + saved.length + ')'}
          </button>
        </nav>
        <label className="find">
          <Icon name="search" size={19} />
          <input type="search" aria-label="Search lots" placeholder="Search lots" value={query}
            onChange={event => search(event.target.value)} />
        </label>
        <div className="user">
          <button className="sell-link" disabled={!ready} onClick={sell}><Icon name="plus" size={17} /> Sell<span> an item</span></button>
          {email ? <>
            <button className="alert-button" aria-label={'Notifications, ' + unread + ' unread'} onClick={() => inbox.current.showModal()}>
              <Icon name="bell" />{unread > 0 && <span className="dot" />}
            </button>
            <button className="primary profile" popoverTarget="account" aria-label="My account"><Icon name="account" size={19} /><Icon name="down" size={15} /></button>
          </> : <button className="primary" disabled={!ready} onClick={() => show({ view: 'login' })}>Sign in</button>}
        </div>
      </div>
    </header>
    {email && <>
      <div popover="auto" id="account" ref={account}>
        <small>{email}</small>
        <AccountDashboard email={email} />
        <button onClick={() => show({ view: 'orders' })}>Orders &amp; results</button>
        <button onClick={() => show({ view: 'submissions' })}>My submissions</button>
        {admin && <button onClick={() => show({ view: 'admin' })}>Admin dashboard</button>}
        <button onClick={signOut}>Sign out</button>
      </div>
      <dialog className="modal inbox" ref={inbox} aria-label="Notifications">
        <button type="button" className="round dismiss" onClick={() => inbox.current.close()} aria-label="Close"><Icon name="close" /></button>
        <LiveNotifications email={email} onUnread={setUnread} />
        <small>{privateStatus}</small>
      </dialog>
    </>}
    {(notice || accountNotice) && <p className="notice wrap" role="status">{notice || accountNotice}</p>}
    {ready && !isConnected && <p role="status" className="offline wrap">Connecting to live updates…</p>}
    <Catalogue key={revision} {...{ items, loaded, watching, query, saved, toggle, error, retry, sell }}
      show={id => show({ view: 'lot', id })} clear={() => navigate(false)} />
    <footer className="wrap foot">
      <Brand />
      <a href="/privacy.html">Privacy</a>
      <span>All prices in USD</span>
      <span role="status">{isConnected ? 'Live updates connected' : 'Connecting…'}</span>
    </footer>
    {panel?.view === 'login' && <Login googleReturn={panel.googleReturn} {...{ api, changeAccount, close }} target={panel.target} />}
    {panel?.view === 'lot' && (selected ?
      <LotDetails item={selected} {...{ api, close, email, saved, toggle, retry, sold }}
        order={order?.id === selected._id ? order.orderId : null}
        signIn={() => show({ view: 'login', target: panel })} /> :
      <Dialog name="Lot" close={close}><p role="status">{error || (loaded ? 'This lot is no longer available.' : 'Loading lot…')}</p></Dialog>)}
    {email && panel?.view === 'sell' && <Sell {...{ api, close }} refresh={retry} />}
    {email && panel?.view === 'orders' && <Dialog name="Orders and results" close={close}><MyOrders email={email} /></Dialog>}
    {email && panel?.view === 'submissions' && <Dialog name="My submissions" close={close}><Submissions api={api} /></Dialog>}
  </>;
}
