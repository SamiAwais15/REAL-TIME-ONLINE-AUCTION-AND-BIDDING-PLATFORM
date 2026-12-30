import mongoose from 'mongoose';
import { User } from './src/auth.js';

const [action, account] = process.argv.slice(2);
if (!['grant', 'revoke'].includes(action) || !account?.trim()) {
  throw new Error('Usage: node admin.js grant|revoke existing-account@example.com');
}
const email = account.trim().toLowerCase();
try {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/live_auction_local_dev',
    { serverSelectionTimeoutMS: 5000 });
  const result = await User.updateOne({ email }, { $set: { admin: action === 'grant' } });
  if (!result.matchedCount) throw new Error('Account not found. Register it first.');
  console.log('Admin access ' + (action === 'grant' ? 'granted to ' : 'revoked from ') + email + '. Refresh the page.');
} finally {
  await mongoose.disconnect();
}
