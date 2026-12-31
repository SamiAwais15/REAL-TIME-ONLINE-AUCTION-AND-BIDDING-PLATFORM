import { useRef, useState, useEffect } from 'react';
import { Dialog, Icon, Photo, Save } from './Catalogue.jsx';
import { bids, lot, money, price, priceLabel } from './catalogue.js';
import { AuctionStatus } from './AuctionStatus.jsx';
import { ReportListing } from './Moderation.jsx';

function BidForm({ item, api, retry }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(null);
  const minimum = item.highestBidCents == null ? item.priceCents : item.highestBidCents + 100;

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const amountCents = Math.round(Number(form.elements.amount.value) * 100);
    setBusy(true);
    setMessage('');
    setError('');
    try {
      // Keep the request ID on retries of the same amount.
      if (pending.current?.amountCents !== amountCents) {
        pending.current = { amountCents, requestId: crypto.randomUUID() };
      }
      const bid = await api('/auctions/' + item._id + '/bids', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pending.current),
      });
      pending.current = null;
      form.reset();
      setMessage('Bid accepted at ' + money(bid.amountCents));
    } catch (err) {
      setError(err.message);
    } finally {
      retry();
      setBusy(false);
    }
  }
  if (minimum > 999999999) return <p>Maximum bid reached.</p>;
  return <form className="fields" onSubmit={submit}>
    <label>Your bid (USD) · Minimum {money(minimum)}
      <input name="amount" type="number" min={minimum / 100} max="9999999.99"
        step="0.01" inputMode="decimal" placeholder={(minimum / 100).toFixed(2)} required disabled={busy} />
    </label>
    <button disabled={busy} className="primary">{busy ? 'Placing bid…' : 'Place bid'}</button>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </form>;
}

function Purchase({ item, api, sold, retry }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function buy() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const order = await api('/listings/' + item._id + '/purchase', { method: 'POST' });
      sold(item._id, order.orderId);
    } catch (err) {
      setError(err.message);
    } finally {
      retry();
      setBusy(false);
    }
  }
  return confirm ? <div className="fields">
    <p>Place an order for {money(item.priceCents)}?</p>
    <button className="primary" disabled={busy} onClick={buy}>{busy ? 'Ordering…' : 'Confirm purchase'}</button>
    <button className="link" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
    {error && <p role="alert">{error}</p>}
  </div> : <button className="primary" onClick={() => setConfirm(true)}>Buy now</button>;
}

export function LotDetails({ item, close, email, saved, toggle, api, retry, sold, signIn, order }) {
  const [zoom, setZoom] = useState(false);
  const auction = item.mode === 'auction';
  const action = item.isOwner ? <p>Your listing</p> : !email ?
    <button className="primary" onClick={signIn}>Sign in to {auction ? 'bid' : 'buy'}</button> :
    auction ? <BidForm {...{ item, api, retry }} /> : <Purchase {...{ item, api, sold, retry }} />;
  return <Dialog name={item.title} kind="detail" close={close}>
    <div className="detail-grid">
      <button className="enlarge" aria-label="Enlarge photo" onClick={() => setZoom(true)}>
        <Photo item={item} /><span className="round"><Icon name="expand" /></span>
      </button>
      <div className="detail-copy">
        <div className="kicker">Lot {lot(item)} · {auction ? 'Auction' : 'Buy now'}</div>
        <h2>{item.title}</h2>
        <div className="quote">
          <div aria-live="polite"><small>{priceLabel(item)}{auction && ' · ' + bids(item)}</small>
            <strong>{money(price(item))}</strong></div>
          <Save {...{ item, saved, toggle }} />
        </div>
        <div className="transaction">
          {auction ? <AuctionStatus item={item}>{action}</AuctionStatus> :
            order ? <p role="status">Order placed · {order}</p> : item.status === 'available' ? action : <p>Sold</p>}
        </div>
        <h3>About this lot</h3>
        <p className="description">{item.description}</p>
        {auction && <p className="muted">Starting bid {money(item.priceCents)}<br />
          Ends {new Date(item.endsAt).toLocaleString()}</p>}
        {email && !item.isOwner && <ReportListing api={api} id={item._id} />}
      </div>
    </div>
    {zoom && <Dialog kind="zoom" name="Full photo" close={() => setZoom(false)}><Photo item={item} /></Dialog>}
  </Dialog>;
}

export function Sell({ api, close, refresh }) {
  const [auction, setAuction] = useState(true);
  const [image, setImage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => () => { if (image) URL.revokeObjectURL(image); }, [image]);
  function preview(event) {
    const file = event.target.files[0];
    const invalid = file && file.size > 3 * 1024 * 1024;
    event.target.setCustomValidity(invalid ? 'Choose an image up to 3 MB.' : '');
    event.target.reportValidity();
    setImage(file && !invalid ? URL.createObjectURL(file) : '');
  }
  async function publish(event) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setError('');
    setBusy(true);
    try {
      if (auction) data.set('endsAt', new Date(data.get('endsAt')).toISOString());
      await api('/listings', { method: 'POST', body: data });
      refresh();
      setDone(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return <Dialog name="Sell an item" kind="sell" close={close}>
    {done ? <><h2>Listing submitted</h2><p role="status">We’ll email you when your item is approved. You can also check My submissions.</p>
      <button className="primary" onClick={close}>Done</button></> :
      <><h2>Sell an item</h2>
        <form className="fields" onSubmit={publish}>
          <label>Title<input name="title" maxLength={100} required /></label>
          <label>Description<textarea name="description" placeholder="Include condition, dimensions and any defects." rows="3" maxLength={1000} required /></label>
          <div className="pair">
            <label>Sale type<select name="mode" onChange={event => setAuction(event.target.value === 'auction')}>
              <option value="auction">Auction</option><option value="direct">Fixed price</option>
            </select></label>
            <label>{auction ? 'Starting bid' : 'Price'} (USD)
              <input name="price" type="number" min="0.01" max="9999999.99" step="0.01" inputMode="decimal" required />
            </label>
          </div>
          {auction && <label>Ends at (local time)<input name="endsAt" type="datetime-local" required /></label>}
          <label>Photo · JPEG, PNG or WebP up to 3 MB
            <input type="file" name="image" required accept="image/jpeg,image/png,image/webp" onChange={preview} />
          </label>
          {image && <img className="preview" src={image} alt="Listing preview" />}
          {error && <p role="alert">{error}</p>}
          <button className="primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit for approval'}</button>
        </form></>}
  </Dialog>;
}
