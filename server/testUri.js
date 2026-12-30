// Keep integration tests on loopback and independent of the application's .env.
export function testUri(database) {
  const port = Number(process.env.TEST_MONGO_PORT ?? 27854);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('TEST_MONGO_PORT must be an integer from 1 to 65535.');
  }
  return 'mongodb://127.0.0.1:' + port + '/' + database;
}
