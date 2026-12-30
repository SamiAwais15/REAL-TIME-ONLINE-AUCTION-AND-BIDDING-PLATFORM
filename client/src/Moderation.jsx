import { useState } from 'react';
import './moderation.css';

function post(api, path, body) {
  return api('/moderation/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

export function ReportListing({ api, id }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const reason = new FormData(event.currentTarget).get('reason');
      const result = await post(api, id + '/report', { reason });
      setMessage(result.message);
    } catch (error) {
      setMessage(error.message);
      setBusy(false);
    }
  }
  return <details className="review report">
    <summary>Report listing</summary>
    <form onSubmit={submit}>
      <label>What’s wrong with this listing?
        <textarea required name="reason" maxLength={400} disabled={busy} />
      </label>
      <button disabled={busy}>Submit report</button>
      <span role="status">{message}</span>
    </form>
  </details>;
}
