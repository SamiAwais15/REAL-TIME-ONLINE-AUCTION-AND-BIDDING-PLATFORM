import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { isAdmin } from './auth.js';
import { validName } from './dashboard.js';
import { MailJob, callbackUrl, connectSender, gmailScope, googleReady, googleRequest, senderInfo, tokenRequest, validEmail } from './mail.js';

export const google = Router();
const random = () => randomBytes(32).toString('base64url');
const ttl = 10 * 60 * 1000;

google.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

export function currentProfile(session) {
  const profile = session.googleProfile;
  return profile?.expires > Date.now() ? profile : null;
}

google.get('/profile', (req, res) => {
  const profile = currentProfile(req.session);
  res.json({ enabled: googleReady(), email: profile?.email, name: profile?.name });
});

google.get('/sender', async (req, res) => {
  if (!await isAdmin(req.session.userId)) return res.sendStatus(403);
  const failed = await MailJob.countDocuments({ attempts: { $gt: 0 } });
  res.json({ failed, enabled: googleReady(), sender: (await senderInfo())?.email, callback: callbackUrl() });
});

google.post('/start', rateLimit({ windowMs: ttl, limit: 30 }), async (req, res) => {
  const sender = req.body?.purpose === 'sender';
  if (sender && !await isAdmin(req.session.userId)) return res.sendStatus(403);
  if (!googleReady()) return res.status(503).json({ message: 'Google is not configured yet.' });
  const state = random();
  const verifier = random();
  req.session.googleFlow = { sender, state, verifier, expires: Date.now() + ttl };
  delete req.session.googleProfile;
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: callbackUrl(), response_type: 'code',
    state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    scope: sender ? 'openid email ' + gmailScope : 'openid email profile',
    ...(sender ? { access_type: 'offline', prompt: 'consent select_account' } : { prompt: 'select_account' }),
  });
  res.json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params });
});

google.get('/callback', async (req, res) => {
  const flow = req.session.googleFlow;
  if (!flow || flow.state !== req.query.state || flow.expires <= Date.now()) {
    return res.status(400).send('Google request expired. Return to Lotline and try again.');
  }
  delete req.session.googleFlow;
  const destination = flow.sender ? '/#gmail' : '/#google';
  try {
    if (typeof req.query.code !== 'string') throw new Error('Consent cancelled');
    const tokens = await tokenRequest({
      code: req.query.code, grant_type: 'authorization_code', redirect_uri: callbackUrl(), code_verifier: flow.verifier,
    });
    const profile = await googleRequest('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: 'Bearer ' + tokens.access_token },
    });
    if (profile.email_verified !== true || !validEmail(profile.email)) throw new Error('Unverified email');
    const email = profile.email.toLowerCase();
    if (flow.sender) {
      if (!await isAdmin(req.session.userId)) return res.sendStatus(403);
      await connectSender(email, tokens);
    } else {
      const name = profile.name?.trim().slice(0, 50);
      if (!validName(name)) throw new Error('Missing profile name');
      req.session.googleProfile = { email, name, expires: Date.now() + ttl };
    }
    res.redirect(destination);
  } catch {
    res.redirect(destination + '-failed');
  }
});
