import { createHmac, randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { queueNotice, sendMail } from './mail.js';

const PasswordReset = mongoose.model('PasswordReset', new mongoose.Schema({
  email: { type: String, unique: true, required: true },
  userId: mongoose.Schema.Types.ObjectId,
  sessionVersion: Number, digest: String, attempts: Number, resendAt: Date,
  expires: { type: Date, expires: 0 },
}));

export const initializeResets = () => PasswordReset.init();

function digest(email, code) {
  return createHmac('sha256', process.env.SESSION_SECRET)
    .update('password-reset:' + email + ':' + code).digest('hex');
}

export async function sendResetCode(User, email) {
  const user = await User.findOne({ email, suspended: { $ne: true } }).select('sessionVersion').lean();
  if (!user) return;
  const code = String(randomInt(100000000)).padStart(8, '0');
  const now = Date.now();
  const record = {
    userId: user._id, sessionVersion: user.sessionVersion ?? 0,
    digest: digest(email, code), attempts: 0,
    resendAt: new Date(now + 60000), expires: new Date(now + 600000),
  };
  try {
    await PasswordReset.updateOne({ email, resendAt: { $lte: new Date(now) } },
      { $set: record }, { upsert: true });
  } catch (error) {
    if (error.code === 11000) return; // A recent or concurrent request already owns this email.
    throw error;
  }
  try {
    await sendMail({
      to: email, subject: 'Lotline password reset code',
      text: 'Your Lotline password reset code is ' + code + '. It expires in 10 minutes.\n\n' +
        'Never share this code. If you did not request a reset, ignore this email. Your password has not changed.',
    });
  } catch (error) {
    await PasswordReset.deleteOne({ email, digest: record.digest });
    throw error;
  }
}

export async function resetPassword(User, email, code, password) {
  const filter = { email, attempts: { $lt: 5 }, expires: { $gt: new Date() } };
  const hash = digest(email, code);
  // Only run bcrypt for a matching code. Check it again inside the transaction.
  const ticket = await PasswordReset.findOne({ ...filter, digest: hash }).lean();
  if (!ticket) {
    await PasswordReset.updateOne({ ...filter, digest: { $ne: hash } }, { $inc: { attempts: 1 } });
    return null;
  }
  const passwordHash = await bcrypt.hash(password, 12);
  return mongoose.connection.transaction(async session => {
    const used = await PasswordReset.findOneAndDelete({
      ...filter, _id: ticket._id, digest: hash, expires: { $gt: new Date() },
    }, { session });
    if (!used) return null;
    const updated = await User.updateOne({
      _id: used.userId, email, suspended: { $ne: true },
      sessionVersion: used.sessionVersion === 0 ? { $in: [null, 0] } : used.sessionVersion,
    }, { $set: { passwordHash }, $inc: { sessionVersion: 1 } }, { session });
    if (!updated.modifiedCount) return null;
    await queueNotice(session, email, 'Password reset',
      'Your Lotline password was reset and all sessions were signed out. If this was not you, contact Lotline Support immediately.');
    return used.userId;
  });
}
