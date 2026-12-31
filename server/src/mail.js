import mongoose from 'mongoose';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export const gmailScope = 'https://www.googleapis.com/auth/gmail.send';
export const googleReady = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
export const callbackUrl = () => process.env.APP_ORIGIN + '/api/auth/google/callback';
const Sender = mongoose.model('GmailSender', new mongoose.Schema({
  _id: String, email: String, secret: { type: Buffer, select: false },
}));
export const MailJob = mongoose.model('MailJob', new mongoose.Schema({
  to: String, subject: String, text: String, attempts: { type: Number, default: 0 },
  due: { type: Date, default: Date.now, index: true },
  expires: { type: Date, expires: 0, default: () => new Date(Date.now() + 7 * 86400000) },
}));

export async function googleRequest(url, options) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Google request failed (' + response.status + ')');
  return response.json();
}

export async function tokenRequest(fields) {
  const tokens = await googleRequest('https://oauth2.googleapis.com/token', {
    method: 'POST', body: new URLSearchParams({
      ...fields, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
    }),
  });
  if (!tokens.access_token) throw new Error('Google authorization failed');
  return tokens;
}

function key() {
  return hkdfSync('sha256', process.env.SESSION_SECRET, '', 'Lotline Gmail sender v1', 32);
}

export function senderInfo() {
  return Sender.findById('gmail').select('email').lean();
}

export async function connectSender(email, tokens) {
  if (!tokens.refresh_token || !tokens.scope?.split(' ').includes(gmailScope)) {
    throw new Error('Gmail permission required');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(email));
  const encrypted = Buffer.concat([cipher.update(tokens.refresh_token), cipher.final()]);
  const secret = Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  await Sender.updateOne({ _id: 'gmail' }, { $set: { email, secret } }, { upsert: true });
}

// Provision a new deployment before the first signup. The admin can
// subsequently reconnect the mailbox without an environment change.
export async function initializeSender() {
  const { GMAIL_SENDER: email, GMAIL_REFRESH_TOKEN: token } = process.env;
  if (!email || !token || !googleReady() || await senderInfo()) return;
  const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: token });
  const profile = await googleRequest('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: 'Bearer ' + tokens.access_token },
  });
  if (!profile.email_verified || profile.email !== email || !validEmail(email)) {
    throw new Error('Gmail sender mismatch');
  }
  await connectSender(email, { ...tokens, refresh_token: token });
}

// A single mailbox per recipient. Never interpolate untrusted input into headers.
export function validEmail(value) {
  return typeof value === 'string' && value.length <= 254 &&
    /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value);
}

export async function sendMail({ to, subject, text }) {
  const sender = await Sender.findById('gmail').select('+secret');
  if (!sender || !validEmail(sender.email) || !validEmail(to) || /[\r\n]/.test(subject)) {
    throw new Error('Invalid sender or recipient');
  }
  const { secret, email } = sender;
  const decipher = createDecipheriv('aes-256-gcm', key(), secret.subarray(0, 12));
  decipher.setAAD(Buffer.from(email));
  decipher.setAuthTag(secret.subarray(12, 28));
  const refresh_token = Buffer.concat([decipher.update(secret.subarray(28)), decipher.final()]).toString();
  const { access_token } = await tokenRequest({ grant_type: 'refresh_token', refresh_token });
  const message = [
    'From: Lotline Support <' + email + '>', 'To: ' + to, 'Subject: ' + subject,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64',
    '', Buffer.from(text).toString('base64').match(/.{1,76}/g).join('\r\n'),
  ].join('\r\n');
  await googleRequest('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', headers: { Authorization: 'Bearer ' + access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: Buffer.from(message).toString('base64url') }),
  });
}

// Store moderation mail in the decision transaction. Claim it only after commit.
export async function queueNotice(session, to, subject, text) {
  await MailJob.create([{ to, subject: 'Lotline - ' + subject, text: text + '\n\n' + process.env.APP_ORIGIN }], { session });
}

export async function deliverNotices() {
  if (!googleReady() || !await senderInfo()) return;
  for (let i = 0; i < 10; i++) {
    const job = await MailJob.findOneAndUpdate(
      { due: { $lte: new Date() }, expires: { $gt: new Date() } },
      { $set: { due: new Date(Date.now() + 60000) }, $inc: { attempts: 1 } },
      { sort: { due: 1 }, returnDocument: 'after' });
    if (!job) break;
    try {
      await sendMail(job);
    } catch {
      const delay = Math.min(3600, 30 * 2 ** job.attempts);
      await MailJob.updateOne({ _id: job._id }, { $set: { due: new Date(Date.now() + delay * 1000) } });
      console.warn('Gmail delivery failed. Retrying later.');
      continue;
    }
    await MailJob.deleteOne({ _id: job._id });
  }
}

export async function startMailWorker() {
  try { await deliverNotices(); }
  catch { console.warn('Email queue unavailable. Retrying later.'); }
  finally { setTimeout(startMailWorker, 15000).unref(); }
}
