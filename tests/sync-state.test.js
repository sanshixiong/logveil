'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const net = require('node:net');
const { SyncState } = require('../src/sync-state');

function secrets() {
  const values = new Map();
  return {
    async get(key) { return values.get(key); },
    async store(key, value) { values.set(key, value); }
  };
}

test('initializes one shared state when windows start concurrently', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-start-'));
  const storage = secrets();
  const first = new SyncState(storage, dir, { fontSize: 20 });
  const second = new SyncState(storage, dir, { fontSize: 20 });
  t.after(async () => { first.dispose(); second.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  const [a, b] = await Promise.all([first.read(), second.read()]);
  assert.equal(a.state.fontSize, 20);
  assert.deepEqual(b.state, a.state);
});

test('serializes independent window operations and survives leader exit', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-sync-'));
  const storage = secrets();
  const legacy = { lastFile: 'a', files: { a: {
    encoding: 'utf-8', encodingMode: 'auto', offset: 10, position: 2, bookmarks: [{ offset: 1, position: 1 }]
  } } };
  const first = new SyncState(storage, dir, legacy);
  const second = new SyncState(storage, dir, {});
  let reopened;
  t.after(async () => { first.dispose(); second.dispose(); if (reopened) reopened.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  const initial = await first.read();
  assert.equal(initial.state.files.a.encodings['utf-8'].position, 2);
  const old = initial.state.files.a.encodings['utf-8'].bookmarks[0].id;
  await Promise.all([
    first.update({ type: 'position', file: 'a', encoding: 'utf-8', offset: 20, position: 3 }),
    second.update({ type: 'bookmarkAdd', file: 'a', encoding: 'utf-8', id: 'new', offset: 20, position: 3 })
  ]);
  await first.update({ type: 'bookmarkRemove', file: 'a', encoding: 'utf-8', id: old });
  await second.update({ type: 'fontSize', value: 20 });
  first.dispose();
  const recovered = await second.read();
  assert.equal(recovered.state.files.a.encodings['utf-8'].offset, 20);
  assert.deepEqual(recovered.state.files.a.encodings['utf-8'].bookmarks.map(item => item.id), ['new']);
  assert.equal(recovered.state.fontSize, 20);
  await second.update({ type: 'position', file: 'a', encoding: 'utf-8', offset: 5, position: 0 });
  assert.equal((await second.read()).state.files.a.encodings['utf-8'].offset, 5);
  second.dispose();
  reopened = new SyncState(storage, dir, {});
  assert.equal((await reopened.read()).state.files.a.encodings['utf-8'].offset, 5);
});

test('deduplicates a retried operation after its result was lost', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-retry-'));
  const state = new SyncState(secrets(), dir, {});
  t.after(async () => { state.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  const request = { type: 'apply', client: 'retry-client', sequence: 1,
    operation: { type: 'position', file: 'a', encoding: 'utf-8', offset: 10, position: 0 } };
  await state.request(request);
  await state.update({ type: 'position', file: 'a', encoding: 'utf-8', offset: 20, position: 0 });
  const result = await state.request(request);
  assert.equal(result.state.files.a.encodings['utf-8'].offset, 20);
  assert.equal(result.revision, 2);
});

test('retries the same operation when a committed response is lost', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-lost-response-'));
  const state = new SyncState(secrets(), dir, {});
  t.after(async () => { state.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  const exchange = state.exchange.bind(state);
  let lost = false;
  state.exchange = async (token, body) => {
    const result = await exchange(token, body);
    if (body.type === 'apply' && !lost) {
      lost = true;
      const error = new Error('lost response');
      error.code = 'ECONNRESET';
      throw error;
    }
    return result;
  };
  const result = await state.update({ type: 'fontSize', value: 20 });
  assert.equal(result.revision, 1);
  assert.equal((await state.read()).revision, 1);
});

test('recovers a failed write without skipping queued operation identities', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-write-failure-'));
  const storage = secrets();
  const leader = new SyncState(storage, dir, {});
  const follower = new SyncState(storage, dir, {});
  t.after(async () => { leader.dispose(); follower.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  await leader.read();
  const persist = leader.persist.bind(leader);
  leader.persist = () => { throw new Error('disk unavailable'); };
  const first = follower.update({ type: 'fontSize', value: 20 });
  const queued = follower.update({ type: 'fontFamily', value: 'Consolas' });
  await assert.rejects(first, /disk unavailable/);
  await assert.rejects(queued, /disk unavailable/);
  await assert.rejects(follower.read(), /disk unavailable/);
  await assert.rejects(follower.recover(), /disk unavailable/);
  assert.equal((await leader.read()).state.fontSize, 13);
  leader.persist = persist;
  await follower.recover();
  assert.equal((await follower.read()).state.fontSize, 20);
  await follower.update({ type: 'fontFamily', value: 'Consolas' });
  const result = await follower.read();
  assert.equal(result.state.fontFamily, 'Consolas');
  assert.equal(result.revision, 2);
});

test('recovery deduplicates a committed operation whose response was lost', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-recover-response-'));
  const storage = secrets();
  const first = new SyncState(storage, dir, {});
  const second = new SyncState(storage, dir, {});
  t.after(async () => { first.dispose(); second.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  const exchange = first.exchange.bind(first);
  let loseResponse = true;
  first.exchange = async (token, body) => {
    const result = await exchange(token, body);
    if (body.type === 'apply' && loseResponse) {
      loseResponse = false;
      throw new Error('response unavailable');
    }
    return result;
  };
  await assert.rejects(first.update({ type: 'fontSize', value: 20 }), /response unavailable/);
  await second.update({ type: 'fontSize', value: 24 });
  await first.recover();
  const recovered = await first.read();
  assert.equal(recovered.state.fontSize, 24);
  assert.equal(recovered.revision, 2);
  await first.update({ type: 'fontSize', value: 28 });
  assert.equal((await first.read()).revision, 3);
});

test('reports corrupted state instead of overwriting it with legacy data', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-corrupt-'));
  await fs.writeFile(path.join(dir, 'reader-state-0.json'), '{"payload":"invalid","checksum":"invalid"}');
  const state = new SyncState(secrets(), dir, { fontSize: 20 });
  t.after(async () => { state.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  await assert.rejects(state.read(), /Corrupt synchronized reader state/);
  assert.match(await fs.readFile(path.join(dir, 'reader-state-0.json'), 'utf8'), /invalid/);
});

test('rejects a spoofed coordinator response', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-spoof-'));
  const storage = secrets();
  await storage.store('personalLogReader.state.authentication', crypto.randomBytes(32).toString('hex'));
  const state = new SyncState(storage, dir, {});
  const spoof = net.createServer(socket => {
    socket.once('data', () => socket.end(JSON.stringify({ payload: '{}', mac: 'a'.repeat(64) }) + '\n'));
  });
  await new Promise((resolve, reject) => spoof.once('error', reject).listen(state.address, resolve));
  t.after(async () => { state.dispose(); spoof.close(); await fs.rm(dir, { recursive: true, force: true }); });
  await assert.rejects(state.read(), /Invalid state synchronization response/);
});

test('recovers committed state when a separate leader process is killed', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-process-'));
  const token = crypto.randomBytes(32).toString('hex');
  const storage = secrets();
  await storage.store('personalLogReader.state.authentication', token);
  const script = `
    const { SyncState } = require(process.argv[1]);
    const token = process.argv[3];
    const secrets = { async get() { return token; }, async store() {} };
    const state = new SyncState(secrets, process.argv[2], {});
    state.read().then(() => process.send('ready'), error => { console.error(error); process.exitCode = 1; });
    process.on('message', () => {});
  `;
  const child = spawn(process.execPath, ['-e', script, path.join(__dirname, '..', 'src', 'sync-state.js'), dir, token], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  });
  const follower = new SyncState(storage, dir, {});
  t.after(async () => {
    follower.dispose();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`Coordinator exited: ${code}`)));
  });
  await follower.update({ type: 'position', file: '中文.log', encoding: 'utf-8', offset: 99, position: 8 });
  const exit = new Promise(resolve => child.once('exit', resolve));
  child.kill();
  await exit;
  const result = await follower.read();
  assert.equal(result.state.files['中文.log'].encodings['utf-8'].offset, 99);
});
