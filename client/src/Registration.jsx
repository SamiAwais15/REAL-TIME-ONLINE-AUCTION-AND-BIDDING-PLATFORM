import { useEffect, useState } from 'react';
import { Dialog } from './Catalogue.jsx';

const post = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export function GoogleButton({ api, sender = false, disabled = false, switchAccount = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function start() {
    setBusy(true);
    setError('');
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
      {!sender && <svg aria-hidden="true" width="20" height="20" viewBox="0 0 48 48">
        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.28-3.14.76-4.59l-7.98-6.19A23.94 23.94 0 0 0 0 24c0 3.88.93 7.54 2.56 10.78z"/>
        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.31-8.16 2.31-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
      </svg>}
      {busy ? 'Opening Google…' : sender ? 'Connect Gmail' : switchAccount ? 'Choose another Google account' : 'Sign up with Google'}
    </button>
    {error && <p role="alert">{error}</p>}
  </>;
}

export function Login({ api, changeAccount, close, target, googleReturn }) {
  const [mode, setMode] = useState(googleReturn ? 'register' : 'login');
  const [profile, setProfile] = useState(null);
  const [message, setMessage] = useState(googleReturn === '#google-failed' ? 'Google signup was cancelled or could not be completed. Please try again.' : '');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null);
  const [seconds, setSeconds] = useState(0);
  const register = mode === 'register';
  const verify = mode === 'verify';
  const forgot = mode === 'forgot-password';
  const reset = mode === 'reset-password';

  useEffect(() => {
    if (!register) return;
    const controller = new AbortController();
    api('/auth/google/profile', { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setProfile(data);
    }).catch(() => {
      if (!controller.signal.aborted) setProfile({ enabled: false });
    });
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
      } else if (action === 'forgot-password') {
        setPending({ email: values.email.trim().toLowerCase() });
        setSeconds(60);
        setMode('reset-password');
        if (reset) setMessage('If your account is active, check your inbox for the latest code.');
      } else if (action === 'reset-password') {
        setMode('login');
        setMessage('Password reset. Sign in with your new password.');
      } else if (action === 'verify') {
        setMode('login');
        setProfile(null);
        setMessage('Email verified. You can sign in now.');
      } else {
        changeAccount(result.email, result.admin, target);
      }
    } catch (error) {
      if (action === 'register' && error.status === 403) setProfile({ enabled: true });
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (register) {
      if (!profile?.profileId) return;
      values.profileId = profile.profileId;
    }
    if (verify) values.challenge = pending.challenge;
    if (reset) {
      if (values.password !== values.confirm) {
        setMessage('The passwords do not match.');
        return;
      }
      delete values.confirm;
      values.email = pending.email;
    }
    send(mode, values);
  }

  function switchMode(next) {
    setMode(next);
    setMessage('');
  }

  const title = {
    login: 'Sign in', register: 'Create an account', verify: 'Verify your email',
    'forgot-password': 'Forgot password?', 'reset-password': 'Reset password',
  }[mode];
  return <Dialog name={title} close={close}>
    <div className="kicker">Lotline</div><h2>{title}</h2>
    <form className="fields" key={mode} onSubmit={submit}>
      {reset ? <>
        <p>If <strong>{pending.email}</strong> has an active account, you’ll receive an eight-digit code.
          It expires in 10 minutes. Use the latest code.</p>
        <input type="hidden" name="username" autoComplete="username" value={pending.email} />
        <label>Reset code<input name="code" inputMode="numeric" pattern="[0-9]{8}" maxLength={8}
          autoComplete="one-time-code" placeholder="8 digits" required /></label>
        <label>New password<input type="password" name="password" autoComplete="new-password"
          minLength={12} required /><small>Use at least 12 characters.</small></label>
        <label>Confirm new password<input type="password" name="confirm" autoComplete="new-password"
          minLength={12} required /></label>
        <small>Resetting your password will sign you out on all devices.</small>
      </> : verify ? <>
        <p>Enter the six-digit code sent to <strong>{pending.email}</strong>. It expires in 10 minutes.</p>
        <label>Verification code<input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
          autoComplete="one-time-code" placeholder="000000" required /></label>
      </> : register ? <>
        {!profile ? <p role="status">Checking your Google account…</p> : profile.profileId ? <>
          <div className="signup-profile">
            <small>Google account</small>
            {profile.name && <strong>{profile.name}</strong>}
            <span>{profile.email}</span>
          </div>
          <label>Create a Lotline password<input type="password" name="password" minLength={12}
            autoComplete="new-password" aria-describedby="signup-hint" required /></label>
          <small id="signup-hint">Use at least 12 characters. We’ll send a six-digit code to your Google email.</small>
        </> : <>
          {!message && <p>Choose your Google account again to continue signup.</p>}
          <GoogleButton api={api} disabled={busy} />
        </>}
      </> : <>
        {forgot && <p>Enter your Lotline account email to request a password reset code.</p>}
        <label>Email<input type="email" name="email" autoComplete="email" required
          defaultValue={pending?.email ?? profile?.email} /></label>
        {!forgot && <label>Password<input type="password" name="password" autoComplete="current-password" required /></label>}
        {mode === 'login' && <button className="link forgot-link" type="button" disabled={busy}
          onClick={e => {
            setPending({ email: e.currentTarget.form.elements.email.value });
            switchMode('forgot-password');
          }}>Forgot password?</button>}
      </>}
      {message && <p role="status">{message}</p>}
      {(!register || profile?.profileId) && <button className="primary" disabled={busy}>
        {busy ? 'Please wait…' : forgot ? 'Send reset code' : register ? 'Send verification code' : title}
      </button>}
      {register && profile?.profileId && <GoogleButton api={api} disabled={busy} switchAccount />}
      {(verify || reset) && <button type="button" className="link" disabled={busy || seconds > 0}
        onClick={() => reset ? send('forgot-password', { email: pending.email }) : send('resend', { challenge: pending.challenge })}>
        {seconds ? 'Resend code in ' + seconds + 's' : 'Resend code'}
      </button>}
      {reset && <button className="link" type="button" disabled={busy}
        onClick={() => switchMode('forgot-password')}>Use a different email</button>}
      {mode === 'login' ? <>
        <div className="signup-divider">New to Lotline?</div>
        <GoogleButton api={api} disabled={busy} />
      </> : <button className="link" type="button" disabled={busy}
        onClick={() => switchMode(verify ? 'register' : 'login')}>
        {verify ? 'Restart registration' : 'Back to sign in'}
      </button>}
    </form>
  </Dialog>;
}
