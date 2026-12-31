import { createHmac, randomBytes, randomInt } from 'node:crypto';
import mongoose from 'mongoose';
import { sendMail } from './mail.js';

export const Verification = mongoose.model('Verification', new mongoose.Schema({
  email: { type: String, unique: true, required: true },
  challenge: { type: String, unique: true, required: true },
  profileId: { type: String, required: true },
  digest: String, passwordHash: String, displayName: String, attempts: Number,
  resendAt: Date, expires: { type: Date, expires: 0 },
}));

function digest(challenge, code) {
  return createHmac('sha256', process.env.SESSION_SECRET)
    .update('registration:' + challenge + ':' + code).digest('hex');
}

export async function issueCode(res, details, previous) {
  const challenge = randomBytes(32).toString('hex');
  const code = String(randomInt(1000000)).padStart(6, '0');
  const now = Date.now();
  const record = {
    ...details, challenge, digest: digest(challenge, code), attempts: 0,
    expires: new Date(now + 600000), resendAt: new Date(now + 60000),
  };
  try {
    const saved = await Verification.findOneAndUpdate(
      { email: details.email, resendAt: { $lte: new Date(now) }, ...(previous && { challenge: previous }) },
      { $set: record }, { upsert: !previous, returnDocument: 'after' });
    if (!saved) return res.status(429).json({ message: 'Wait one minute before requesting another code.' });
  } catch (error) {
    if (error.code === 11000) return res.status(429).json({ message: 'Wait one minute before requesting another code.' });
    throw error;
  }
  try {
    await sendMail({
      to: details.email, subject: 'Lotline verification code',
      text: 'Your Lotline verification code is ' + code + '. It expires in 10 minutes.\n\n' +
        'Do not share this code. If you did not request an account, ignore this email.',
    });
  } catch {
    await Verification.deleteOne({ challenge });
    return res.status(503).json({ message: 'Email delivery failed. Please restart registration later.' });
  }
  res.status(202).json({ challenge, email: details.email });
}

export const validChallenge = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export async function consumeCode(challenge, code, profileId, session) {
  // A code keeps its own ten-minute lifetime, but only in the Google session that requested it.
  if (!profileId || !validChallenge(challenge) || typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const match = { challenge, profileId, attempts: { $lt: 5 }, expires: { $gt: new Date() } };
  const check = digest(challenge, code);
  const verified = await Verification.findOneAndDelete({ ...match, digest: check }, { session });
  if (!verified) {
    await Verification.updateOne({ ...match, digest: { $ne: check } }, { $inc: { attempts: 1 } }, { session });
  }
  return verified;
}
