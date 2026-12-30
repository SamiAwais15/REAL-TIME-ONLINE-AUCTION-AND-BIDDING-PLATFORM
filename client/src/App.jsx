import { Dashboard, Submissions } from './Dashboard.jsx';
import { ReportListing } from './Moderation.jsx';
import { useCallback, useEffect, useState, useRef } from 'react';
import { AccountDashboard } from './AccountDashboard.jsx';
import { LiveNotifications } from './LiveNotifications.jsx';
import { useLiveListings } from './useLiveListings.js';
import { markSold } from './marketplaceSync.mjs';
import { AuctionStatus } from './AuctionStatus.jsx';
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
  if (!response.ok) throw new Error(data.message ?? 'Request failed.');
  return data;
}


function BidForm({ item, email, refreshListings }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const pending = useRef(null);

  const minimum = item.highestBidCents == null
    ? item.priceCents
    : item.highestBidCents + 100;

  async function submit(event) {
    event.preventDefault();

    if (busy) return;

    const form = event.currentTarget;

    const amountCents = Math.round(
      Number(form.elements.amount.value) * 100
    );

    // Reuse the request ID when retrying the same bid

    if (pending.current?.amountCents !== amountCents) {
      pending.current = {
        amountCents,
        requestId: crypto.randomUUID(),
      };
    }

    setBusy(true);
    setMessage('');

    try {
      const bid = await api(
        '/auctions/' + item._id + '/bids',
        {
          method: 'POST',

          headers: {
            'Content-Type': 'application/json',
          },

          body: JSON.stringify(pending.current),
        }
      );

      pending.current = null;

      form.reset();

      setMessage(
        'Bid accepted: ' +
        currency.format(bid.amountCents / 100)
      );

    } catch (error) {
      setMessage(error.message);
    } finally {
      refreshListings();
      setBusy(false);
    }
  }

  return (
    <div className="bid-section">

      <p>
        Bids received {item.bidCount ?? 0}
      </p>

      {item.highestBidCents != null && (
        <p>
          <strong>
            Highest bid:{' '}
            {currency.format(item.highestBidCents / 100)}
          </strong>
        </p>
      )}

      {item.isOwner ? (
        <p>Your listing</p>
      ) : email ? (
        <form onSubmit={submit}>
          <label>
            Bid (minimum {currency.format(minimum / 100)}){' '}

            <input
              name="amount"
              type="number"
              min={minimum / 100}
              max="9999999.99"
              step="0.01"
              placeholder="Enter bid amount"
              required
              disabled={busy}
            />
          </label>

          <button
            type="submit"
            disabled={busy}
          >
            {busy ? 'Placing bid...' : 'Place bid'}
          </button>

        </form>

      ) : (
        <p>Sign in to place a bid.</p>
      )}

      <p role="status">
        {message}
      </p>

    </div>
  );
}

function MyOrders({ email }) {
  const { rows, error } = useOrderResults(email);

  return (
    <section className="order-history">

      <h2>My Orders and Auction Results</h2>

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
        setAdmin(account.admin === true);
        setEmail(account.email);
      })
      .catch(error => { if (active) setAccountNotice(error.message); })
      .finally(() => { if (active) setReady(true); });

    return () => { active = false; };
  }, [sessionCheck]);

  function changeAccount(nextEmail, nextAdmin = false) {
    setAdmin(nextAdmin);
    setAccountNotice(nextEmail ? '' : 'Signed out.');
    setEmail(nextEmail);
    accountChannel.current?.postMessage('changed');
  }

  // Discard the previous account's cards, forms and pending UI updates together.
  return <Marketplace admin={admin} key={email} email={email} ready={ready} changeAccount={changeAccount}
    accountNotice={accountNotice} isConnected={isConnected} privateStatus={privateStatus} />;
}

function Marketplace({ admin, email, ready, changeAccount, accountNotice, isConnected, privateStatus }) {
  const [dashboard, setDashboard] = useState(true);
  const [submitted, setSubmitted] = useState(0);
  const [registering, setRegistering] = useState(false);
  const [mode, setMode] = useState('auction');
  const [items, setItems, refreshListings, marketplaceError] = useLiveListings(ready, email);
  const [message, setMessage] = useState('');
  const [buying, setBuying] = useState(null);
  const [lastOrder, setLastOrder] = useState('');

  async function submitAccount(event) {
    event.preventDefault();
    const form = event.currentTarget;
    setMessage('');

    try {
      const account = await api(registering ? '/auth/register' : '/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      });
      form.reset();

      if (registering) {
        setRegistering(false);
        setMessage('Account created. Sign in to submit a listing.');
      } else {
        changeAccount(account.email, account.admin);
      }
    } catch (error) {
      setMessage(error.message);
    }
  }

  async function signOut() {
    try {
      await api('/auth/logout', { method: 'POST' });
      changeAccount(null);
    } catch (error) {
      setMessage(error.message);
    }
  }

  async function publish(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setMessage('');

    try {
      if (mode === 'auction') {
        data.set('endsAt', new Date(data.get('endsAt')).toISOString());
      }
      await api('/listings', { method: 'POST', body: data });
      refreshListings();
      form.reset();
      setMode('auction');
      setSubmitted(n => n + 1);
      setMessage('Submitted for admin approval.');
    } catch (error) {
      setMessage(error.message);
    }
  }

  async function buy(item) {
    const price = currency.format(item.priceCents / 100);
    if (buying || !window.confirm('Buy ' + item.title + ' for ' + price + '?')) return;

    setBuying(item._id);
    try {
      const order = await api('/listings/' + item._id + '/purchase', { method: 'POST' });
      setLastOrder(order.orderId);
      setMessage('Order placed for ' + item.title);
      setItems(previous => markSold(previous, item._id));
    } catch (error) {
      setMessage(error.message);
    } finally {
      // The other buyer may have won the race even when this request failed.
      refreshListings();
      setBuying(null);
    }
  }

  if (email && admin && dashboard) return <Dashboard api={api} email={email} exit={() => setDashboard(false)} signOut={signOut} notice={message} />;

  return (
    <main>
      <h1>Live Auction Platform</h1>
      <p role="status">{message || accountNotice}</p>
      <p role="status" style={{ color: isConnected ? '#16803c' : '#d33737', fontWeight: 'bold' }}>
        {isConnected ? '● Live connection established' : '● Connecting to live server...'}
      </p>
      {email && (
        <>
          <p role="status">{privateStatus}</p>
          <LiveNotifications key={email} email={email} />
        </>
      )}

      {ready && (email ? (
        <section>
          <p>Signed in as {email}</p>
          <AccountDashboard key={'dashboard-' + email} email={email} />
          <button onClick={signOut}>Sign out</button>

          {admin && <button onClick={() => setDashboard(true)}>Admin dashboard</button>}
          <Submissions api={api} key={submitted} />
          <h2>Submit a listing</h2>
          <form onSubmit={publish}>
            <p><label>Title <input name="title" maxLength={100} required /></label></p>
            <p><label>Description <textarea name="description" maxLength={1000} required /></label></p>
            <p>
              <label>
                Sale type{' '}
                <select name="mode" value={mode} onChange={event => setMode(event.target.value)}>
                  <option value="auction">Auction</option>
                  <option value="direct">Fixed price</option>
                </select>
              </label>
            </p>
            <p>
              <label>
                {mode === 'auction' ? 'Starting price' : 'Fixed price'} (USD){' '}
                <input name="price" type="number" min="0.01" step="0.01" required />
              </label>
            </p>
            {mode === 'auction' && (
              <p><label>Ends at <input name="endsAt" type="datetime-local" required /></label></p>
            )}
            <p>
              <label>
                Product image{' '}
                <input name="image" type="file" accept="image/jpeg,image/png,image/webp" required />
              </label>
            </p>
            <button type="submit">Submit for approval</button>
          </form>
        </section>
      ) : (
        <section>
          <h2>{registering ? 'Create an account' : 'Sign in'}</h2>
          <form key={String(registering)} onSubmit={submitAccount}>
            <p><label>Email <input name="email" type="email" autoComplete="email" required /></label></p>
            <p>
              <label>
                Password{' '}
                <input
                  name="password"
                  type="password"
                  autoComplete={registering ? 'new-password' : 'current-password'}
                  minLength={registering ? 12 : undefined}
                  required
                />
              </label>
            </p>
            <button type="submit">{registering ? 'Register' : 'Sign in'}</button>
          </form>
          <button onClick={() => { setRegistering(!registering); setMessage(''); }}>
            {registering ? 'Back to sign in' : 'Create an account'}
          </button>
        </section>
      ))}
        
      {email && <MyOrders key={lastOrder} email={email} />}

     <section>

  <h2>Marketplace</h2>

  {marketplaceError && (
    <p role="alert">
      {marketplaceError}{' '}
      <button type="button" onClick={refreshListings}>Retry now</button>
    </p>
  )}

  {items.map(item => (

    <article
      key={item._id}
      className="product-card"
    >

      <h3>{item.title}</h3>

      <img
        src={`/api/listings/${item._id}/image`}
        alt={item.title}
        width="240"
        loading="lazy"
      />

      <p>{item.description}</p>
      {email && !item.isOwner && <ReportListing api={api} id={item._id} />}

      <p>
        {item.mode === 'auction'
          ? 'Starting price'
          : 'Fixed price'}

        {' '}

        {currency.format(item.priceCents / 100)}
      </p>

      {item.endsAt && (
        <p>
          Ends: {new Date(item.endsAt).toLocaleString()}
        </p>
      )}

      {/* Product status */}

      {item.mode === 'direct' && item.status === 'sold' && (
        <p>
          <strong>Sold</strong>
        </p>
      )}

      {/* Direct purchasing */}

      {item.mode === 'direct' &&
        item.status === 'available' && (

          item.isOwner ? (

            <p>Your listing</p>

          ) : !email ? (

            <p>Sign in to buy.</p>

          ) : (

            <button
              type="button"
              disabled={Boolean(buying)}
              onClick={() => buy(item)}
            >

              {buying === item._id
                ? 'Placing order...'
                : 'Buy Now'}

            </button>
          )
        )
      }

      {item.mode === 'auction' && (
        <AuctionStatus item={item}>
          <BidForm item={item} email={email} refreshListings={refreshListings} />
        </AuctionStatus>
      )}

      <hr />

    </article>

  ))}

</section>
    </main>
  );
}
