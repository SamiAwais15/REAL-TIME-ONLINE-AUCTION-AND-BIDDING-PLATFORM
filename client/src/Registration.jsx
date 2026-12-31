import { useEffect, useState } from 'react';
import { Dialog } from './Catalogue.jsx';

const post = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export function GoogleButton({ api, sender = false, disabled = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function start() {
    setBusy(true);
    try {
      const { url } = await api('/auth/google/start', post({ purpose: sender ? 'sender' : 'profile' }));
      window.location.assign(url);
    } catch (err) {
      setBusy(false);
      setError(err.message);
    }
  }
  return <>
    <button type="button" className="google-connect" disabled={busy || disabled} onClick={start}>
      {busy ? 'Opening Google…' : sender ? 'Connect Gmail' : 'Use my Google name and email'}
    </button>
    {error && <p role="alert">{error}</p>}
  </>;
}

export function Login({ api, changeAccount, close, target, googleReturn }) {
  const [mode, setMode] = useState(googleReturn ? 'register' : 'login');
  const [profile, setProfile] = useState(null);
  const [message, setMessage] = useState(googleReturn === '#google-failed' ? 'Could not import your profile. Try again or enter your email.' : '');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null);
  const [seconds, setSeconds] = useState(0);
  const register = mode === 'register';
  const verify = mode === 'verify';

  useEffect(() => {
    if (!register) return;
    const controller = new AbortController();
    api('/auth/google/profile', { signal: controller.signal }).then(setProfile).catch(() => {});
    return () => controller.abort();
  }, [api, register]);

  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);

  async function send(action, values) {
    if (busy) return;
    setMessage('');
    setBusy(true);
    try {
      const result = await api('/auth/' + action, post(values));
      if (action === 'register' || action === 'resend') {
        setPending(result);
        setSeconds(60);
        setMode('verify');
        if (action === 'resend') setMessage('New code sent. Only the latest code works.');
      } else if (action === 'verify') {
        setMode('login');
        setMessage('Email verified. You can sign in now.');
      } else {
        changeAccount(result.email, result.admin, target);
      }
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (verify) values.challenge = pending.challenge;
    send(mode, values);
  }

  const title = verify ? 'Verify your email' : register ? 'Create an account' : 'Sign in';
  return <Dialog name={title} close={close}>
    <div className="kicker">Lotline</div><h2>{title}</h2>
    <form className="fields" key={mode} onSubmit={submit}>
      {verify ? <>
        <p>Enter the six-digit code sent to <strong>{pending.email}</strong>. It expires in 10 minutes.</p>
        <label>Verification code<input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
          autoComplete="one-time-code" placeholder="000000" required /></label>
      </> : <>
        {register && profile?.enabled && <GoogleButton api={api} disabled={busy} />}
        {register && profile?.name && <p>Google display name · <strong>{profile.name}</strong></p>}
        <label>Email<input key={profile?.email ?? mode} type="email" name="email" autoComplete="email" required
          defaultValue={register ? profile?.email : pending?.email} readOnly={register && !!profile?.email} /></label>
        {register && profile?.email && <button type="button" className="link"
          onClick={() => setProfile({ enabled: true })}>Use a different email</button>}
        <label>Password<input type="password" name="password" autoComplete={register ? 'new-password' : 'current-password'}
          minLength={register ? 12 : undefined} required /></label>
        {register && <small>Use at least 12 characters. We’ll email you a six-digit signup code.</small>}
      </>}
      {message && <p role="status">{message}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Please wait…' : register ? 'Send verification code' : title}</button>
      {verify && <button type="button" className="link" disabled={busy || seconds > 0}
        onClick={() => send('resend', { challenge: pending.challenge })}>
        {seconds ? 'Resend code in ' + seconds + 's' : 'Resend code'}
      </button>}
      <button className="link" type="button" disabled={busy}
        onClick={() => { setMode(register ? 'login' : 'register'); setMessage(''); }}>
        {verify ? 'Restart registration' : register ? 'Back to sign in' : 'Create an account'}
      </button>
    </form>
  </Dialog>;
}
