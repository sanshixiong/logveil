'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { UnlockSession } = require('../src/unlock-session');

function storage() {
  const values = new Map();
  return {
    values,
    async get(key) { return values.get(key); },
    async store(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); }
  };
}

async function eventually(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for session transition');
}

test('shares unlock keys among active windows and expires them after the last closes', { skip: process.platform !== 'win32' }, async t => {
  const secrets = storage();
  const identity = crypto.randomUUID();
  const first = new UnlockSession(secrets, identity);
  const second = new UnlockSession(secrets, identity);
  const third = new UnlockSession(secrets, identity);
  t.after(() => { first.dispose(); second.dispose(); third.dispose(); });
  const original = await first.start();
  assert.equal(await second.start(), original);
  const access = { header: crypto.randomBytes(40), key: crypto.randomBytes(32), size: 23 };
  await first.set('test.plog', access);
  assert.deepEqual(await second.get('test.plog'), access);
  assert.equal(await second.get('other.plog'), null);
  first.dispose();
  await eventually(() => second.server !== null);
  assert.equal(await third.start(), original);
  assert.deepEqual(await third.get('test.plog'), access);
  second.dispose();
  third.dispose();
  await eventually(() => third.client === null);
  const next = new UnlockSession(secrets, identity);
  t.after(() => next.dispose());
  const id = await next.start();
  assert.notEqual(id, original);
  assert.equal(await next.get('test.plog'), null);
  assert.equal(secrets.values.has(next.secretKey('test.plog')), false);
});

test('rejects a spoofed session response', { skip: process.platform !== 'win32' }, async t => {
  const secrets = storage();
  const session = new UnlockSession(secrets, crypto.randomUUID());
  await secrets.store('personalLogReader.unlockSession.authentication', crypto.randomBytes(32).toString('hex'));
  const spoof = net.createServer(socket => {
    socket.once('data', () => socket.write(`${'a'.repeat(64)}:${'b'.repeat(64)}\n`));
  });
  await new Promise((resolve, reject) => spoof.once('error', reject).listen(session.pipe, resolve));
  t.after(() => { session.dispose(); spoof.close(); });
  await assert.rejects(session.start(), /Invalid unlock session authentication/);
});

test('keeps a session across separate processes after the leader exits', { skip: process.platform !== 'win32' }, async t => {
  const identity = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('hex');
  const secrets = storage();
  await secrets.store('personalLogReader.unlockSession.authentication', token);
  const script = `
    const { UnlockSession } = require(process.argv[1]);
    const token = process.argv[3];
    const secrets = { async get() { return token; }, async store() {}, async delete() {} };
    const session = new UnlockSession(secrets, process.argv[2]);
    session.start().then(id => process.send(id), error => { console.error(error); process.exitCode = 1; });
    process.on('message', () => {});
  `;
  const child = spawn(process.execPath, ['-e', script, path.join(__dirname, '..', 'src', 'unlock-session.js'), identity, token], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  const original = await new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`Session process exited: ${code}`)));
  });
  const second = new UnlockSession(secrets, identity);
  t.after(() => second.dispose());
  assert.equal(await second.start(), original);
  const access = { header: crypto.randomBytes(40), key: crypto.randomBytes(32), size: 12 };
  await second.set('shared.plog', access);
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill();
  await exited;
  await eventually(() => second.server !== null);
  const third = new UnlockSession(secrets, identity);
  t.after(() => third.dispose());
  assert.equal(await third.start(), original);
  assert.deepEqual(await third.get('shared.plog'), access);
});
