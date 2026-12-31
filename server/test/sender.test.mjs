import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { testUri } from '../testUri.js';
import { initializeSender, senderInfo } from '../src/mail.js';

test('fresh deployment verifies and encrypts the approved Gmail sender once', async t => {
  process.env.NODE_ENV = 'test';
  await import('../mockGoogle.mjs');
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'mock-id', GOOGLE_CLIENT_SECRET: 'mock-secret',
    SESSION_SECRET: randomUUID(), GMAIL_REFRESH_TOKEN: 'temporary', GMAIL_SENDER: 'other@example.test' });
  const name = 'sender_test_' + randomUUID().replaceAll('-', '');
  await mongoose.connect(testUri(name));
  t.after(async () => {
    if (mongoose.connection.name === name) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  await assert.rejects(initializeSender, /mismatch/);
  assert.equal(await senderInfo(), null);
  process.env.GMAIL_SENDER = 'sender@example.test';
  await initializeSender();
  assert.equal((await senderInfo()).email, 'sender@example.test');
  const saved = await mongoose.connection.db.collection('gmailsenders').findOne({});
  assert.ok(!saved.secret.buffer.includes('temporary'));
  process.env.GMAIL_REFRESH_TOKEN = 'unused';
  await initializeSender();
});
