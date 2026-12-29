import { useEffect, useState } from 'react';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function formatTime(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const pad = number => String(number).padStart(2, '0');
  return [hours, minutes, seconds % 60].map(pad).join(':');
}

export function AuctionStatus({ item, children }) {
  const [seconds, setSeconds] = useState(null);
  const { status, deadline, biddingOpen } = item;
  const running = status === 'active' && biddingOpen && Number.isFinite(deadline);

  useEffect(() => {
    if (!running) return;
    function tick() {
      const remaining = deadline - performance.now();
      const left = Math.max(0, Math.ceil(remaining / 1000));
      setSeconds(left);
      // Align each tick to the next second boundary, including zero.
      if (left > 0) timer = setTimeout(tick, Math.ceil(remaining - (left - 1) * 1000));
    }
    let timer = setTimeout(tick, 0);
    return () => clearTimeout(timer);
  }, [running, deadline]);

  if (status === 'sold') {
    return (
      <p role="status" className="auction-result">
        Sold · {money.format(item.highestBidCents / 100)} · {item.bidCount} {item.bidCount === 1 ? 'bid' : 'bids'}
      </p>
    );
  }
  if (status === 'unsold') return <p role="status" className="auction-result">Ended without bids</p>;

  if (!biddingOpen || seconds === 0) {
    return <p role="status">Bidding closed. Confirming result…</p>;
  }
  if (!running || seconds === null) return <p role="status">Syncing auction clock…</p>;
  return (
    <>
      <p role="timer">Time left {formatTime(seconds)}</p>
      {children}
    </>
  );
}
