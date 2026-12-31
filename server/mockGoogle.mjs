// Loaded only by the integration test child process, never packaged in the image.
import { appendFileSync } from 'node:fs';
import assert from 'node:assert/strict';
assert.equal(process.env.NODE_ENV, 'test');
globalThis.fetch = async (url, { body, headers }) => {
  if (url === 'https://oauth2.googleapis.com/token') {
    assert.equal(body.get('client_secret'), 'mock-secret');
    if (body.has('code')) {
      assert.ok(body.get('code_verifier'));
      return Response.json({ access_token: body.get('code'), refresh_token: 'temporary',
        scope: 'openid email https://www.googleapis.com/auth/gmail.send' });
    }
    assert.equal(body.get('refresh_token'), 'temporary');
    return Response.json({ access_token: 'delivery', scope: 'openid email https://www.googleapis.com/auth/gmail.send' });
  }
  if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
    if (headers.Authorization === 'Bearer another') {
      return Response.json({ email: 'Again@Example.test', email_verified: true });
    }
    if (headers.Authorization === 'Bearer unverified') {
      return Response.json({ email: 'unknown@example.test', email_verified: false });
    }
    const email = ['Bearer sender', 'Bearer delivery'].includes(headers.Authorization) ? 'sender@example.test' : 'member@example.test';
    return Response.json({ email, name: 'Sam Test', email_verified: true });
  }
  assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
  assert.equal(headers.Authorization, 'Bearer delivery');
  const raw = Buffer.from(JSON.parse(body).raw, 'base64url').toString();
  const [envelope, content] = raw.split('\r\n\r\n');
  assert.ok(envelope.startsWith('From: Lotline Support <sender@example.test>\r\n'));
  const mail = { to: /^To: (.+)$/m.exec(envelope)[1], subject: /^Subject: (.+)$/m.exec(envelope)[1],
    text: Buffer.from(content, 'base64').toString() };
  appendFileSync(process.env.TEST_MAILBOX, JSON.stringify(mail) + '\n');
  return Response.json({ id: 'accepted' });
};
