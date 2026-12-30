import { useEffect, useRef, useState } from 'react';
import { bids, countdown, live, lot, money, photo, price, priceLabel, results } from './catalogue.js';

const strokes = {
  back: 'M20 12H4m7-7-7 7 7 7',
  forward: 'M4 12h16m-7-7 7 7-7 7',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  heart: 'M12 21 3.7 13C-2.4 6.1 6.7-.7 12 6.5 17.3-.7 26.4 6.1 20.3 13Z',
  close: 'M5 5l14 14M5 19 19 5',
  plus: 'M4 12h16M12 4v16',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',
  down: 'm6 9 6 6 6-6',
  filter: 'M3 7h5m4 0h9M3 17h10m4 0h4M8 4v6h4V4zM13 14v6h4v-6z',
  account: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0',
  bell: 'M10 20q2 3 4 0M5 10a7 7 0 0 1 14 0q0 4 2 7H3q2-3 2-7ZM12 2v1',
  expand: 'M4 10V4h6m4 0h6v6M4 14v6h6m4 0h6v-6',
};

export function Icon({ name, size = 20, filled = false }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
    fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round"><path d={strokes[name]} /></svg>;
}

export function Brand() {
  return <span className="logo"><svg width="32" height="34" viewBox="0 0 32 34" aria-hidden="true" fill="currentColor">
    <path d="M0 28h25l-2 5H0zM1 24 10 2h6L7 24zm9 0 7-17h6l-7 17zm9 0 5-12h6l-5 12z"/>
  </svg>Lotline</span>;
}

export function Dialog({ name, close, children, kind = '' }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-label={name} className={'modal ' + kind}
    onCancel={e => { e.preventDefault(); e.stopPropagation(); close(); }}>
    <button type="button" className="round dismiss" onClick={close} aria-label="Close"><Icon name="close" /></button>
    {children}
  </dialog>;
}

export function Save({ item, saved, toggle }) {
  const active = saved.includes(item._id);
  return <button className="round save" aria-pressed={active} aria-label={'Watch ' + item.title}
    title={active ? 'Remove from watchlist' : 'Save to watchlist'} onClick={() => toggle(item._id)}>
    <Icon name="heart" size={19} filled={active} />
  </button>;
}

export function Photo({ item, lazy }) {
  const [broken, setBroken] = useState(false);
  return broken ? <span className="missing">Photo unavailable</span> :
    <img loading={lazy ? 'lazy' : 'eager'} src={photo(item)} alt={item.title} onError={() => setBroken(true)} />;
}

function Spotlight({ items, now, show, saved, toggle }) {
  const running = items.filter(item => live(item, now));
  // Start with the most contested auction and keep it stable as new bids arrive.
  const [first] = useState(() => running.reduce((best, item) =>
    item.bidCount > best.bidCount ? item : best, running[0])?._id);
  const choices = running.sort((a, b) => Number(b._id === first) - Number(a._id === first));
  const [selection, select] = useState(first);
  if (!choices.length) return null;
  const index = Math.max(0, choices.findIndex(row => row._id === selection));
  const item = choices[index];
  function step(by) {
    select(choices[(index + by + choices.length) % choices.length]._id);
  }
  return <section className="spotlight" aria-label="Featured auctions">
    <div className="cover">
      <button className="cover-photo" aria-label={'Open ' + item.title} onClick={() => show(item._id)}>
        <Photo key={item._id} item={item} />
      </button>
      <Save {...{ item, saved, toggle }} />
      {choices.length > 1 && <div className="pager">
        <button aria-label="Previous auction" onClick={() => step(-1)}><Icon name="back" size={18} /></button>
        <span>{String(index + 1).padStart(2, '0')} <i>/</i> {String(choices.length).padStart(2, '0')}</span>
        <button aria-label="Next auction" onClick={() => step(1)}><Icon name="forward" size={18} /></button>
      </div>}
    </div>
    <div className="cover-info">
      <div className="kicker"><span className="dot" /> Featured auction <span>Lot {lot(item)}</span></div>
      <h1>{item.title}</h1>
      <div className="numbers">
        <div><small>{priceLabel(item)}</small><strong>{money(price(item))}</strong></div>
        <div><small>Ends in</small><strong role="timer">{countdown(item.deadline, now)}</strong></div>
      </div>
      <div className="view-lot">
        <button className="primary" onClick={() => show(item._id)}>View lot <Icon name="forward" size={18} /></button>
        <span>{bids(item)}</span>
      </div>
    </div>
  </section>;
}

function LotCard({ item, now, show, saved, toggle }) {
  const running = live(item, now);
  const direct = item.mode === 'direct';
  const label = item.status === 'available' ? 'Buy now' : item.status === 'sold' ? 'Sold' :
    item.status === 'active' && item.biddingOpen && item.deadline == null ? 'Syncing' : 'Closed';
  return <article className="lot-card">
    <button className="lot-link" onClick={() => show(item._id)} aria-label={'View ' + item.title}>
      <span className="lot-photo">
        <Photo item={item} lazy />
        {running ? <span role="timer" className={'stamp' + (item.deadline - now < 3600000 ? ' urgent' : '')}>
          <Icon name="clock" size={15} />{countdown(item.deadline, now)}
        </span> : <span className="stamp">{label}</span>}
      </span>
      <span className="lot-meta">Lot {lot(item)} {item.isOwner && ' · Yours'}</span>
      <strong className="lot-title">{item.title}</strong>
      <span className="lot-price"><span>{priceLabel(item)}</span><b>{money(price(item))}</b>
        {!direct && <span>{bids(item)}</span>}
      </span>
    </button>
    <Save {...{ item, saved, toggle }} />
  </article>;
}

function Filters({ low, high, apply, close }) {
  const [error, setError] = useState('');
  function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (values.high && Number(values.low) > Number(values.high)) return setError('Maximum must be at least the minimum.');
    apply(values);
  }
  return <Dialog name="Price filter" close={close}>
    <h2>Price range</h2>
    <form className="fields" onSubmit={submit}>
      <div className="pair">
        <label>Min (USD)<input name="low" defaultValue={low} type="number" min="0" step="0.01" placeholder="0" /></label>
        <label>Max (USD)<input name="high" defaultValue={high} type="number" min="0" step="0.01" placeholder="Any" /></label>
      </div>
      {error && <p role="alert">{error}</p>}
      <button className="primary">Apply filter</button>
      <button type="button" className="link" onClick={() => apply({ low: '', high: '' })}>Clear price range</button>
    </form>
  </Dialog>;
}

const defaults = { low: '', high: '', tab: 'All lots', sort: 'Newest' };

export function Catalogue({ items, loaded, watching, query, clear, show, saved, toggle, error, retry, sell }) {
  const [now, setNow] = useState(() => performance.now());
  const [filters, setFilters] = useState(defaults);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const { low, high, tab, sort } = filters;
  const rows = results(items, { now, saved, watching, query, ...filters });
  const filtered = low || high || query.trim() || tab !== 'All lots' || sort !== 'Newest';
  const spotlight = !watching && !filtered && items.some(item => live(item, now));
  const actions = { now, show, saved, toggle };
  const Title = spotlight ? 'h2' : 'h1';
  function reset() {
    setFilters(defaults);
    clear();
  }
  return <main className="wrap catalogue">
    {error && <p role="alert" className="notice">{error} <button className="link" onClick={retry}>Retry now</button></p>}
    {spotlight && <Spotlight items={items} {...actions} />}
    <section aria-label="Listings">
      <div className="toolbar">
        <Title>{watching ? 'Watchlist' : query.trim() ? 'Search results' : 'Marketplace'}</Title>
        <nav aria-label="Listing status">
          {['All lots', 'Live auctions', 'Buy now', 'Closed'].map(name =>
            <button key={name} aria-pressed={tab === name} onClick={() => setFilters({ ...filters, tab: name })}>{name}</button>)}
        </nav>
        <div className="tools">
          <button className="outline" onClick={() => setEditing(true)}><Icon name="filter" size={17} />Filter{(low || high) && ' (1)'}</button>
          <label className="outline sort">{sort}<Icon name="down" size={16} />
            <select aria-label="Sort lots" value={sort} onChange={e => setFilters({ ...filters, sort: e.target.value })}>
              {['Newest', 'Ending soon', 'Lowest price', 'Highest price', 'Most bids'].map(name => <option key={name}>{name}</option>)}
            </select>
          </label>
        </div>
      </div>
      {watching && <p className="muted">Saved in this browser. Only lots in the current catalogue appear here.</p>}
      {filtered && loaded && <div className="summary" role="status">{rows.length} {rows.length === 1 ? 'lot' : 'lots'}
        {(low || high) && ' · ' + money(low * 100) + (high ? ' to ' + money(high * 100) : ' and up')}
        <button className="link" onClick={reset}>Reset</button></div>}
      <div className="lots">{rows.map(item => <LotCard key={item._id} item={item} {...actions} />)}</div>
      {!loaded && !error && <p role="status" className="empty">Loading listings…</p>}
      {loaded && !rows.length && <div className="empty">
        <h2>{filtered ? 'No matching lots' : watching ? 'No saved lots here yet' : 'The catalogue is empty'}</h2>
        <p>{filtered ? 'Try a different search or adjust your filters.' : watching ? 'Select the heart on a lot to follow it here.' : 'Be the first to list an item for sale.'}</p>
        <button className="primary" onClick={filtered || watching ? reset : sell}>
          {filtered ? 'Clear filters' : watching ? 'Explore lots' : 'Sell an item'}
        </button>
      </div>}
    </section>
    {editing && <Filters {...{ low, high }} close={() => setEditing(false)}
      apply={range => { setFilters({ ...filters, ...range }); setEditing(false); }} />}
  </main>;
}
