'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { readPage } = require('../src/pages');
const { commonFontFamilies } = require('../src/fonts');
const { createEncryptedFile } = require('../src/encrypted-file');
const { UnlockSession } = require('../src/unlock-session');
const { SyncState } = require('../src/sync-state');
const crypto = require('node:crypto');

function loadReader(vscode) {
  vscode.Uri = vscode.Uri || { file: fsPath => ({ fsPath }) };
  vscode.RelativePattern = vscode.RelativePattern || class {
    constructor(base, pattern) { this.base = base; this.pattern = pattern; }
  };
  vscode.workspace = vscode.workspace || {
    createFileSystemWatcher() {
      return { onDidChange() {}, onDidCreate() {}, onDidDelete() {}, dispose() {} };
    }
  };
  const load = Module._load;
  try {
    delete require.cache[require.resolve('../src/extension')];
    Module._load = function (request, ...args) {
      return request === 'vscode' ? vscode : load.call(this, request, ...args);
    };
    return require('../src/extension').Reader;
  } finally {
    Module._load = load;
  }
}

test('follows shared state on focus and restores each file without stale writes', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-reader-sync-'));
  const firstFile = path.join(dir, 'a.log');
  const secondFile = path.join(dir, 'b.log');
  await fs.writeFile(firstFile, 'abcdefghij\n'.repeat(220));
  await fs.writeFile(secondFile, 'another file');
  const secretsMap = new Map();
  const secrets = {
    async get(key) { return secretsMap.get(key); },
    async store(key, value) { secretsMap.set(key, value); }
  };
  const firstStore = new SyncState(secrets, path.join(dir, 'state'), {});
  const secondStore = new SyncState(secrets, path.join(dir, 'state'), {});
  const errors = [];
  const Reader = loadReader({
    l10n: { t: value => value },
    window: { showErrorMessage: message => errors.push(message), showInformationMessage() {}, showWarningMessage() {} }
  });
  const context = { globalState: { get: (_, fallback) => fallback, update: async () => {} } };
  const first = new Reader(context, null, firstStore);
  const second = new Reader(context, null, secondStore);
  const firstMessages = [];
  const secondMessages = [];
  first.view = { webview: { postMessage: message => firstMessages.push(message) } };
  second.view = { webview: { postMessage: message => secondMessages.push(message) } };
  t.after(async () => {
    first.dispose(); second.dispose(); firstStore.dispose(); secondStore.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await first.receive({ type: 'ready' });
  await first.openFile(firstFile);
  await second.receive({ type: 'ready' });
  let firstRender = firstMessages.filter(message => message.type === 'render').at(-1);
  await first.receive({ type: 'position', file: firstFile, offset: firstRender.offset, position: 11, version: firstRender.version });
  await first.receive({ type: 'bookmark', file: firstFile, offset: firstRender.offset, position: 11, version: firstRender.version });
  await first.receive({ type: 'fontSize', size: 20 });
  assert.equal(second.fileState().position, 0);
  await second.synchronize();
  assert.equal(second.fileState().position, 11);
  assert.equal(second.fileState().bookmarks.length, 1);
  assert.equal(second.state.fontSize, 20);
  await second.receive({ type: 'position', file: firstFile, offset: 0, position: 3, version: second.renderVersion });
  await first.openFile(secondFile);
  await first.openFile(firstFile);
  firstRender = firstMessages.filter(message => message.type === 'render').at(-1);
  assert.equal(firstRender.position, 3);
  const staleVersion = first.renderVersion;
  await first.synchronize();
  await first.receive({ type: 'position', file: firstFile, offset: 0, position: 19, version: staleVersion });
  assert.equal((await firstStore.read()).state.files[firstFile].encodings['utf-8'].position, 3);
  const sharedBookmark = first.fileState().bookmarks[0].id;
  await first.receive({ type: 'removeBookmark', file: firstFile, id: sharedBookmark });
  await second.synchronize();
  assert.equal(second.fileState().bookmarks.length, 0);
  await second.receive({ type: 'encoding', file: firstFile, mode: 'gb18030' });
  await second.receive({ type: 'position', file: firstFile, offset: 0, position: 7, version: second.renderVersion });
  await first.synchronize();
  assert.equal(first.index.encoding, 'gb18030');
  assert.equal(first.fileState().position, 7);
  await first.receive({ type: 'encoding', file: firstFile, mode: 'utf-8' });
  assert.equal(first.fileState().position, 3);
  assert.deepEqual(errors, []);
});

test('reopens a changed file and switches away from a removed file with synchronization enabled', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-reader-changed-reopen-'));
  const first = path.join(dir, 'first.log');
  const second = path.join(dir, 'second.log');
  await fs.writeFile(first, 'first');
  await fs.writeFile(second, 'second');
  const values = new Map();
  const secrets = { async get(key) { return values.get(key); }, async store(key, value) { values.set(key, value); } };
  const store = new SyncState(secrets, path.join(dir, 'state'), {});
  const warnings = [];
  const Reader = loadReader({
    l10n: { t: value => value },
    window: { showWarningMessage: message => warnings.push(message), showInformationMessage() {} }
  });
  const reader = new Reader({ globalState: { get: (_, fallback) => fallback, update: async () => {} } }, null, store);
  const messages = [];
  reader.view = { webview: { postMessage: message => messages.push(message) } };
  t.after(async () => { reader.dispose(); store.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  await reader.receive({ type: 'ready' });
  await reader.openFile(first);
  await reader.receive({ type: 'position', file: first, offset: 0, position: 2, version: reader.renderVersion });
  await assert.rejects(reader.openFile(path.join(dir, 'missing.log')), error => error.code === 'ENOENT');
  assert.equal(reader.state.lastFile, first);
  const showPage = reader.showPage.bind(reader);
  reader.showPage = async () => { throw new Error('unexpected refresh error'); };
  await assert.rejects(reader.openFile(second), /unexpected refresh error/);
  assert.equal(reader.state.lastFile, first);
  reader.showPage = showPage;
  await fs.appendFile(first, ' changed');
  await reader.openFile(first);
  assert.equal(messages.filter(message => message.type === 'render').at(-1).text, 'first changed');
  assert.equal(reader.fileState().position, 2);
  let changeDuringRefresh = true;
  reader.showPage = async (...args) => {
    if (changeDuringRefresh) {
      changeDuringRefresh = false;
      await fs.appendFile(first, ' again');
    }
    return showPage(...args);
  };
  await reader.openFile(second);
  assert.equal(reader.state.lastFile, second);
  await reader.openFile(first);
  await fs.unlink(first);
  await reader.openFile(second);
  assert.equal(reader.state.lastFile, second);
  assert.equal((await store.read()).state.lastFile, second);
  assert.equal(warnings.length, 3);
});

test('resumes a selected file when the current file changes during synchronization failure', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-reader-changed-retry-'));
  const first = path.join(dir, 'first.log');
  const second = path.join(dir, 'second.log');
  await fs.writeFile(first, 'first');
  await fs.writeFile(second, 'second');
  const values = new Map();
  const secrets = { async get(key) { return values.get(key); }, async store(key, value) { values.set(key, value); } };
  const store = new SyncState(secrets, path.join(dir, 'state'), {});
  const Reader = loadReader({
    l10n: { t: value => value },
    window: { showErrorMessage() { return Promise.resolve(); }, showWarningMessage() {}, showInformationMessage() {} }
  });
  const reader = new Reader({ globalState: { get: (_, fallback) => fallback, update: async () => {} } }, null, store);
  reader.view = { webview: { postMessage() {} } };
  t.after(async () => { reader.dispose(); store.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  await reader.receive({ type: 'ready' });
  await reader.openFile(first);
  const request = store.request.bind(store);
  let unavailable = true;
  store.request = async body => {
    if (unavailable && body.type === 'read') throw new Error('temporarily unavailable');
    return request(body);
  };
  await reader.enqueue(() => reader.openFile(second));
  await fs.appendFile(first, ' changed');
  reader.webviewInitialized = false;
  unavailable = false;
  await reader.enqueue(() => reader.retrySynchronization());
  assert.equal(reader.state.lastFile, second);
  assert.equal((await store.read()).state.lastFile, second);
  assert.equal(reader.syncFailed, false);
});

test('resumes file open and encoding selection after synchronization read failures', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-reader-open-recover-'));
  const firstFile = path.join(dir, 'first.log');
  const file = path.join(dir, 'selected.log');
  await fs.writeFile(firstFile, 'first');
  await fs.writeFile(file, 'sample text');
  const values = new Map();
  const secrets = { async get(key) { return values.get(key); }, async store(key, value) { values.set(key, value); } };
  const store = new SyncState(secrets, path.join(dir, 'state'), {});
  const Reader = loadReader({
    l10n: { t: value => value },
    window: { showErrorMessage() { return Promise.resolve(); }, showWarningMessage() {}, showInformationMessage() {} }
  });
  const reader = new Reader({ globalState: { get: (_, fallback) => fallback, update: async () => {} } }, null, store);
  const messages = [];
  reader.view = { webview: { postMessage: message => messages.push(message) } };
  t.after(async () => { reader.dispose(); store.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  await reader.receive({ type: 'ready' });
  const request = store.request.bind(store);
  let unavailable = true;
  store.request = async body => {
    if (unavailable && body.type === 'read') throw new Error('temporarily unavailable');
    return request(body);
  };
  await reader.enqueue(() => reader.openFile(firstFile));
  await reader.enqueue(() => reader.openFile(file));
  await reader.enqueue(() => reader.retrySynchronization());
  assert.equal(reader.syncFailed, true);
  unavailable = false;
  await reader.enqueue(() => reader.retrySynchronization());
  assert.equal(reader.syncFailed, false);
  assert.equal(reader.state.lastFile, file);
  assert.equal(messages.filter(message => message.type === 'render').at(-1).path, file);
  assert.equal((await store.read()).state.lastFile, file);

  unavailable = true;
  await reader.enqueue(() => reader.receive({ type: 'encoding', file, mode: 'gb18030' }));
  assert.equal(reader.syncFailed, true);
  unavailable = false;
  await reader.enqueue(() => reader.retrySynchronization());
  assert.equal(reader.syncFailed, false);
  assert.equal(reader.index.encoding, 'gb18030');
  assert.equal((await store.read()).state.files[file].encodingMode, 'gb18030');
});

test('retries a failed file open from the notification and resumes reading', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-reader-recover-'));
  const firstFile = path.join(dir, 'first.log');
  const secondFile = path.join(dir, 'second.log');
  await fs.writeFile(firstFile, 'first');
  await fs.writeFile(secondFile, 'second');
  const values = new Map();
  const secrets = { async get(key) { return values.get(key); }, async store(key, value) { values.set(key, value); } };
  const store = new SyncState(secrets, path.join(dir, 'state'), {});
  const notifications = [];
  let chooseRetry;
  const Reader = loadReader({
    l10n: { t: (value, ...args) => value.replace(/\{(\d+)\}/g, (_, index) => args[index]) },
    window: {
      showErrorMessage(message, action) {
        notifications.push({ message, action });
        return new Promise(resolve => { chooseRetry = resolve; });
      },
      showWarningMessage() {}, showInformationMessage() {}
    }
  });
  const reader = new Reader({ globalState: { get: (_, fallback) => fallback, update: async () => {} } }, null, store);
  const messages = [];
  reader.view = { webview: { postMessage: message => messages.push(message) } };
  t.after(async () => { reader.dispose(); store.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  await reader.receive({ type: 'ready' });
  await reader.openFile(firstFile);
  const request = store.request.bind(store);
  let unavailable = true;
  store.request = async body => {
    if (unavailable && body.type === 'apply' && body.operation.type === 'encoding' && body.operation.file === secondFile) {
      throw new Error('disk unavailable');
    }
    return request(body);
  };
  await reader.enqueue(() => reader.openFile(secondFile));
  assert.equal(reader.syncFailed, true);
  assert.match(notifications[0].message, /disk unavailable/);
  assert.equal(notifications[0].action, 'Retry');
  assert.equal(messages.filter(message => message.type === 'synchronizing').at(-1).busy, true);
  unavailable = false;
  chooseRetry('Retry');
  await Promise.resolve();
  await reader.queue;
  const shared = await store.read();
  assert.equal(shared.state.lastFile, secondFile);
  assert.equal(reader.syncFailed, false);
  assert.equal(messages.filter(message => message.type === 'render').at(-1).path, secondFile);
  assert.equal(messages.filter(message => message.type === 'synchronizing').at(-1).busy, false);
  await reader.receive({ type: 'position', file: secondFile, offset: 0, position: 2, version: reader.renderVersion });
  assert.equal((await store.read()).state.files[secondFile].encodings['utf-8'].position, 2);
});

test('initializes the webview after a synchronization failure on startup', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-reader-start-recover-'));
  const values = new Map();
  const secrets = { async get(key) { return values.get(key); }, async store(key, value) { values.set(key, value); } };
  const store = new SyncState(secrets, dir, { fontSize: 20 });
  const Reader = loadReader({
    l10n: { t: value => value },
    window: { showErrorMessage() { return Promise.resolve(); }, showWarningMessage() {}, showInformationMessage() {} }
  });
  const reader = new Reader({ globalState: { get: (_, fallback) => fallback, update: async () => {} } }, null, store);
  const messages = [];
  reader.view = { webview: { postMessage: message => messages.push(message) } };
  t.after(async () => { reader.dispose(); store.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  const request = store.request.bind(store);
  let unavailable = true;
  store.request = async body => {
    if (unavailable && body.type === 'read') throw new Error('temporarily unavailable');
    return request(body);
  };
  await reader.enqueue(() => reader.receive({ type: 'ready' }));
  assert.equal(reader.webviewInitialized, false);
  unavailable = false;
  await reader.enqueue(() => reader.retrySynchronization());
  assert.equal(reader.webviewInitialized, true);
  assert.equal(reader.syncFailed, false);
  assert.equal(messages.find(message => message.type === 'init').fontSize, 20);
  assert.equal(messages.filter(message => message.type === 'synchronizing').at(-1).busy, false);
});

test('refreshes font controls when a failed font change is recovered on focus', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-reader-font-recover-'));
  const values = new Map();
  const secrets = { async get(key) { return values.get(key); }, async store(key, value) { values.set(key, value); } };
  const store = new SyncState(secrets, dir, {});
  const Reader = loadReader({
    l10n: { t: value => value },
    window: { showErrorMessage() { return Promise.resolve(); }, showWarningMessage() {}, showInformationMessage() {} }
  });
  const reader = new Reader({ globalState: { get: (_, fallback) => fallback, update: async () => {} } }, null, store);
  const messages = [];
  reader.view = { webview: { postMessage: message => messages.push(message) } };
  t.after(async () => { reader.dispose(); store.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  await reader.receive({ type: 'ready' });
  const request = store.request.bind(store);
  let unavailable = true;
  store.request = async body => {
    if (unavailable && body.type === 'apply') throw new Error('temporarily unavailable');
    return request(body);
  };
  await reader.enqueue(() => reader.receive({ type: 'fontSize', size: 20 }));
  assert.equal(messages.some(message => message.type === 'font'), false);
  unavailable = false;
  await reader.enqueue(() => reader.retrySynchronization());
  assert.equal(messages.filter(message => message.type === 'font').at(-1).fontSize, 20);
  assert.equal((await store.read()).state.fontSize, 20);
});

test('stores section rules per file, synchronizes them and jumps to matching text', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-sections-reader-'));
  const firstFile = path.join(dir, 'a.log');
  const secondFile = path.join(dir, 'b.log');
  await fs.writeFile(firstFile, 'intro\n第1章 one\nbody\n3. 第3章 three\n');
  await fs.writeFile(secondFile, '# second\n');
  const values = new Map();
  const secrets = { async get(key) { return values.get(key); }, async store(key, value) { values.set(key, value); } };
  const firstStore = new SyncState(secrets, path.join(dir, 'state'), {});
  const secondStore = new SyncState(secrets, path.join(dir, 'state'), {});
  const messages = [];
  const Reader = loadReader({
    l10n: { t: value => value },
    window: { showErrorMessage() {}, showWarningMessage() {}, showInformationMessage() {} }
  });
  const context = { globalState: { get: (_, fallback) => fallback, update: async () => {} } };
  const first = new Reader(context, null, firstStore);
  const second = new Reader(context, null, secondStore);
  first.view = { webview: { postMessage: message => messages.push(message) } };
  second.view = { webview: { postMessage() {} } };
  t.after(async () => {
    first.dispose(); second.dispose(); firstStore.dispose(); secondStore.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await first.receive({ type: 'ready' });
  await first.openFile(firstFile);
  await second.receive({ type: 'ready' });
  await first.receive({ type: 'chapterRule', file: firstFile, rule: { mode: 'custom', pattern: '^3\\.' } });
  await first.chapterSession.scan.promise;
  assert.equal(first.chapterSession.results.length, 1);
  const origin = { file: firstFile, offset: 0, position: 0, version: first.renderVersion };
  await first.receive({ type: 'gotoChapter', file: firstFile, id: 0, origin });
  assert.equal(messages.filter(message => message.type === 'render').at(-1).position, 19);
  await first.receive({ type: 'chapterRule', file: firstFile, rule: { mode: 'custom', pattern: '[' } });
  assert.equal(messages.at(-1).type, 'chapterInvalid');
  assert.equal(first.fileState().chapterRule.pattern, '^3\\.');
  await second.synchronize();
  assert.equal(second.fileState().chapterRule.pattern, '^3\\.');
  await first.openFile(secondFile);
  await first.receive({ type: 'chapterRule', file: secondFile, rule: { mode: 'markdown' } });
  await first.openFile(firstFile);
  assert.equal(first.fileState().chapterRule.pattern, '^3\\.');
  await first.chapterSession.scan.promise;
  await first.receive({ type: 'chapterRule', file: firstFile, rule: { mode: 'customText', pattern: '*. *第*章 *' } });
  await first.chapterSession.scan.promise;
  assert.equal(first.chapterSession.results[0].title, '3. 第3章 three');
  await second.synchronize();
  assert.deepEqual(second.fileState().chapterRule, { mode: 'customText', pattern: '*. *第*章 *' });
  await first.openFile(secondFile);
  await first.openFile(firstFile);
  assert.deepEqual(first.fileState().chapterRule, { mode: 'customText', pattern: '*. *第*章 *' });
  await first.chapterSession.scan.promise;
});

test('shares encrypted-file progress without repeating an active session unlock', { skip: process.platform !== 'win32' }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-encrypted-sync-'));
  const plain = path.join(dir, 'a.log');
  await fs.writeFile(plain, 'abcdefghij\n'.repeat(20));
  const encrypted = await createEncryptedFile(plain, 'correct horse');
  const values = new Map();
  const secrets = {
    async get(key) { return values.get(key); },
    async store(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); }
  };
  const firstUnlock = new UnlockSession(secrets, dir);
  const secondUnlock = new UnlockSession(secrets, dir);
  const firstStore = new SyncState(secrets, path.join(dir, 'state'), {});
  const secondStore = new SyncState(secrets, path.join(dir, 'state'), {});
  let prompts = 0;
  const Reader = loadReader({
    l10n: { t: value => value },
    window: { async showInputBox() { prompts++; return 'correct horse'; }, showWarningMessage() {},
      showErrorMessage() {}, showInformationMessage() {} }
  });
  const context = { globalState: { get: (_, fallback) => fallback, update: async () => {} } };
  const first = new Reader(context, firstUnlock, firstStore);
  const second = new Reader(context, secondUnlock, secondStore);
  first.view = { webview: { postMessage() {} } };
  second.view = { webview: { postMessage() {} } };
  t.after(async () => {
    first.dispose(); second.dispose(); firstUnlock.dispose(); secondUnlock.dispose(); firstStore.dispose(); secondStore.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await firstUnlock.start();
  await secondUnlock.start();
  await first.receive({ type: 'ready' });
  await first.openFile(encrypted.path);
  await first.receive({ type: 'position', file: encrypted.path, offset: 0, position: 11, version: first.renderVersion });
  await second.receive({ type: 'ready' });
  assert.equal(prompts, 1);
  assert.equal(second.fileState().position, 11);
  await second.receive({ type: 'position', file: encrypted.path, offset: 0, position: 2, version: second.renderVersion });
  await first.synchronize();
  assert.equal(first.fileState().position, 2);
});

test('warns once when the current file changes and stops watching old files', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-watch-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const first = path.join(dir, 'first.log');
  const second = path.join(dir, 'second.log');
  await fs.writeFile(first, 'first');
  await fs.writeFile(second, 'second');
  const watchers = [];
  const warnings = [];
  const vscode = {
    l10n: { t: value => value },
    window: { showWarningMessage: value => warnings.push(value) },
    workspace: { createFileSystemWatcher() {
      const watcher = {
        onDidChange(fn) { this.change = fn; },
        onDidCreate(fn) { this.create = fn; },
        onDidDelete(fn) { this.delete = fn; },
        dispose() { this.disposed = true; }
      };
      watchers.push(watcher);
      return watcher;
    } }
  };
  const Reader = loadReader(vscode);
  const reader = new Reader({ globalState: { get: (_, fallback) => fallback, update: async () => {} } });
  t.after(() => reader.dispose());
  await reader.openFile(first);
  watchers[0].change({ fsPath: second });
  await reader.queue;
  assert.equal(warnings.length, 0);
  await fs.appendFile(first, ' changed');
  watchers[0].change({ fsPath: first });
  watchers[0].change({ fsPath: first });
  await reader.queue;
  assert.equal(warnings.length, 1);
  await reader.openFile(second);
  assert.equal(watchers[0].disposed, true);
  watchers[0].change({ fsPath: first });
  await reader.queue;
  assert.equal(warnings.length, 1);
  await fs.unlink(second);
  watchers[1].delete({ fsPath: second });
  await reader.queue;
  assert.equal(warnings.length, 2);
  await fs.writeFile(second, 'restored');
  await reader.openFile(second);
  await fs.appendFile(second, ' again');
  watchers[2].change({ fsPath: second });
  await reader.queue;
  assert.equal(warnings.length, 3);
});

test('toggles content only when the reader is ready with a file', () => {
  const messages = [];
  const info = [];
  const Reader = loadReader({
    l10n: { t: value => value },
    window: { showInformationMessage: value => info.push(value) }
  });
  const reader = new Reader({ globalState: { get: (_, fallback) => fallback } });
  reader.toggleContent();
  assert.equal(info.length, 1);
  reader.index = {};
  reader.webviewReady = true;
  reader.view = { visible: false, webview: { postMessage: message => messages.push(message) } };
  reader.toggleContent();
  assert.equal(info.length, 2);
  assert.equal(messages.length, 0);
  reader.view.visible = true;
  reader.toggleContent();
  assert.equal(messages[0].type, 'toggleContent');
});

test('restores per-file position, bookmarks and font across reader instances', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'log-reader-state-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.log');
  await fs.writeFile(file, Array.from({ length: 450 }, (_, i) => `line ${i}\n`).join(''));
  const store = new Map();
  const messages = [];
  const errors = [];
  const vscode = {
    l10n: { t: (text, ...args) => text.replace(/\{(\d+)\}/g, (_, i) => String(args[i])) },
    window: {
      showErrorMessage: message => errors.push(message),
      showInformationMessage() {},
      showWarningMessage() {}
    }
  };
  const Reader = loadReader(vscode);
  const context = {
    globalState: {
      get: (key, fallback) => store.has(key) ? structuredClone(store.get(key)) : fallback,
      update: async (key, value) => store.set(key, structuredClone(value))
    }
  };
  const reader = new Reader(context);
  assert.equal(reader.state.fontFamily, 'Microsoft YaHei');
  reader.view = { webview: { postMessage: message => messages.push(message) } };
  await reader.openFile(file);
  await reader.receive({ type: 'page', file, offset: 0, delta: 1 });
  let render = messages.filter(message => message.type === 'render').at(-1);
  assert.equal(render.page, 1);
  await reader.receive({ type: 'position', file, offset: render.offset, position: 120 });
  await reader.receive({ type: 'bookmark', file, offset: render.offset, position: 120 });
  await reader.receive({ type: 'fontSize', size: 20 });
  await reader.receive({ type: 'fontFamily', family: 'Consolas' });
  reader.installedFonts = ['Arial', 'Installed Sample'];
  await reader.receive({ type: 'fontFamily', family: 'Arial' });
  assert.equal(reader.state.fontFamily, 'Arial');
  await reader.receive({ type: 'fontFamily', family: 'Installed Sample' });
  assert.equal(reader.state.fontFamily, 'Arial');
  await reader.receive({ type: 'fontFamily', family: 'Not Installed' });
  assert.equal(reader.state.fontFamily, 'Arial');
  await reader.receive({ type: 'fontFamily', family: 'Consolas' });
  const other = path.join(dir, 'other.txt');
  await fs.writeFile(other, 'other');
  await reader.openFile(other);
  await reader.receive({ type: 'position', file, offset: 0, position: 2 });
  assert.equal(reader.fileState().position, 0);
  await reader.openFile(file);
  render = messages.filter(message => message.type === 'render').at(-1);
  assert.equal(render.page, 1);
  assert.equal(render.position, 120);
  assert.equal(reader.fileState().bookmarks.length, 1);

  const restored = new Reader(context);
  restored.view = { webview: { postMessage: message => messages.push(message) } };
  await restored.receive({ type: 'ready' });
  const init = messages.filter(message => message.type === 'init').at(-1);
  render = messages.filter(message => message.type === 'render').at(-1);
  assert.equal(init.fontSize, 20);
  assert.equal(init.fontFamily, 'Consolas');
  assert.equal(render.position, 120);
  await restored.receive({ type: 'page', file, offset: render.offset, delta: 1 });
  await restored.receive({ type: 'position', file, offset: render.offset, position: 999 });
  const origin = { offset: restored.fileState().offset, position: restored.fileState().position };
  restored.showBookmarks();
  assert.equal(messages.at(-1).mode, 'bookmarks');
  await restored.receive({ type: 'gotoBookmark', file, id: 0 });
  render = messages.filter(message => message.type === 'render').at(-1);
  assert.equal(render.page, 1);
  assert.equal(render.position, 120);
  const chunk = await readPage(file, restored.index, 1);
  await restored.receive({ type: 'bookmarkPreview', file, id: 0, request: 17 });
  const preview = messages.filter(message => message.type === 'bookmarkPreview').at(-1);
  assert.equal(preview.request, 17);
  assert.equal(preview.text, Array.from(chunk.slice(120)).slice(0, 50).join(''));
  restored.fileState().bookmarks.push({ offset: render.offset, position: chunk.length - 5 });
  await restored.receive({ type: 'bookmarkPreview', file, id: 1, request: 18 });
  const following = await readPage(file, restored.index, 2);
  assert.equal(messages.filter(message => message.type === 'bookmarkPreview').at(-1).text,
    Array.from(chunk.slice(-5) + following).slice(0, 50).join(''));
  restored.fileState().bookmarks.pop();
  restored.fileState().bookmarks.push({ offset: render.offset, scrollTop: 78 });
  await restored.receive({ type: 'gotoBookmark', file, id: 1 });
  const oldPosition = chunk.indexOf('\n', chunk.indexOf('\n') + 1) + 1;
  assert.equal(messages.filter(message => message.type === 'render').at(-1).position, oldPosition);
  await restored.receive({ type: 'removeBookmark', file, id: 0 });
  assert.equal(restored.fileState().bookmarks.length, 1);
  await restored.startSearch('line 399', 7);
  const result = messages.filter(message => message.type === 'searchResults').at(-1);
  assert.equal(result.items.length, 1);
  await restored.receive({ type: 'gotoSearch', searchId: 7, id: result.items[0].id });
  const searchRender = messages.filter(message => message.type === 'render').at(-1);
  assert.equal(searchRender.reveal, true);
  assert.ok(chunk.slice(searchRender.position).startsWith('line 399'));
  assert.equal(messages.filter(message => message.type === 'returnAvailable').at(-1).available, true);
  await restored.receive({ type: 'returnToOrigin' });
  assert.equal(restored.fileState().offset, origin.offset);
  assert.equal(restored.fileState().position, origin.position);
  assert.equal(messages.filter(message => message.type === 'returnAvailable').at(-1).available, false);
  await restored.receive({ type: 'gotoSearch', searchId: 7, id: result.items[0].id });
  await restored.receive({ type: 'gotoSearch', searchId: 7, id: result.items[0].id });
  await restored.receive({ type: 'returnToOrigin' });
  assert.equal(restored.fileState().offset, origin.offset);
  assert.equal(restored.fileState().position, origin.position);
  const liveOrigin = { file, offset: restored.fileState().offset, position: 7, version: restored.renderVersion };
  await restored.receive({ type: 'gotoSearch', searchId: 7, id: result.items[0].id, origin: liveOrigin });
  assert.equal(restored.returnPosition.position, 7);
  await restored.receive({ type: 'position', ...liveOrigin, position: 55 });
  assert.notEqual(restored.fileState().position, 55);
  const destination = restored.fileState().position;
  await restored.receive({ type: 'gotoSearch', searchId: 7, id: result.items[0].id, origin: liveOrigin });
  assert.equal(restored.fileState().position, destination);
  await restored.receive({ type: 'returnToOrigin' });
  assert.equal(restored.fileState().position, 7);
  await restored.receive({ type: 'gotoSearch', searchId: 7, id: result.items[0].id });
  await restored.openFile(other);
  assert.equal(restored.returnPosition, null);
  await restored.openFile(file);
  await restored.receive({ type: 'gotoSearch', searchId: 7, id: result.items[0].id });
  assert.equal(restored.returnPosition, null);
  await restored.showPage(1, { position: 120 });
  render = messages.filter(message => message.type === 'render').at(-1);
  await restored.receive({ type: 'page', file, offset: render.offset, delta: -1 });
  render = messages.filter(message => message.type === 'render').at(-1);
  assert.equal(render.page, 0);
  assert.equal(render.scrollToEnd, true);
  await restored.receive({ type: 'page', file, offset: render.offset, delta: -1 });
  assert.equal(messages.at(-1).type, 'pageBoundary');
  await restored.startSearch('line', 8);
  const firstBatch = messages.filter(message => message.type === 'searchResults').at(-1);
  assert.equal(firstBatch.items.length, 100);
  assert.equal(firstBatch.done, false);
  const oldSearch = restored.searchSession;
  await restored.loadSearchBatch(oldSearch);
  assert.equal(messages.filter(message => message.type === 'searchResults').at(-1).items[0].id, 100);
  await restored.startSearch('not present', 9);
  const count = messages.length;
  await restored.loadSearchBatch(oldSearch);
  assert.equal(messages.length, count);
  await restored.receive({ type: 'visibility', hidden: true });
  await restored.receive({ type: 'ready' });
  assert.equal(messages.filter(message => message.type === 'render').at(-1).hidden, true);
  await fs.unlink(file);
  await restored.enqueue(() => restored.openFile(file));
  assert.equal(errors.length, 1);
});

test('limits common fonts by category while preserving a previously selected font', () => {
  const chinese = ['微软雅黑', '宋体', '黑体', '仿宋', '楷体', '等线', '华文宋体', '华文楷体', 'Noto Sans SC', 'Noto Serif SC'];
  const other = ['Consolas', 'Cascadia Code', 'Courier New', 'Arial', 'Times New Roman', 'Verdana', 'Georgia', 'Segoe UI', 'JetBrains Mono'];
  const installed = [...chinese, ...other, 'SimSun', 'Extra Font'];
  const families = commonFontFamilies(installed, 'Microsoft YaHei');
  assert.equal(families.length, 20);
  assert.deepEqual(families.slice(0, 10), ['Microsoft YaHei', 'SimSun', 'SimHei', ...chinese.slice(3)]);
  assert.ok(!families.includes('Extra Font'));
  assert.equal(families.filter(name => name === '宋体' || name === 'SimSun').length, 1);
  const saved = commonFontFamilies(installed, 'Old Custom Font');
  assert.equal(saved.length, 20);
  assert.ok(saved.includes('Old Custom Font'));
  assert.equal(saved.slice(0, 10).length, 10);
  const savedChinese = commonFontFamilies(installed, '旧字体');
  assert.equal(savedChinese.length, 20);
  assert.ok(savedChinese.slice(0, 10).includes('旧字体'));
});

test('keeps legacy and per-encoding positions and bookmarks separate', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'log-reader-encoding-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.log');
  await fs.writeFile(file, 'abcdefghij');
  const store = new Map([['personalLogReader.state', {
    lastFile: file, files: { [file]: { offset: 0, position: 3, bookmarks: [{ offset: 0, position: 3 }] } }
  }]]);
  const errors = [];
  const Reader = loadReader({
    l10n: { t: (text, ...args) => text.replace(/\{(\d+)\}/g, (_, i) => String(args[i])) },
    window: { showErrorMessage: message => errors.push(message) }
  });

  const reader = new Reader({ globalState: {
    get: (key, fallback) => store.has(key) ? structuredClone(store.get(key)) : fallback,
    update: async (key, value) => store.set(key, structuredClone(value))
  } });
  const messages = [];
  reader.view = { webview: { postMessage: message => messages.push(message) } };
  await reader.openFile(file);
  assert.equal(reader.fileState().position, 3);
  await reader.receive({ type: 'encoding', file, mode: 'gb18030' });
  assert.equal(messages.filter(message => message.type === 'encodingState').at(-1).mode, 'gb18030');
  assert.equal(reader.fileState().position, 0);
  assert.deepEqual(reader.fileState().bookmarks, []);
  reader.fileState().position = 6;
  reader.fileState().bookmarks.push({ offset: 0, position: 6 });
  await reader.openFile(file, true, 'utf-8');
  assert.equal(reader.fileState().position, 3);
  assert.equal(reader.fileState().bookmarks[0].position, 3);
  await reader.openFile(file, true, 'gb18030');
  assert.equal(reader.fileState().position, 6);
  assert.equal(reader.fileState().bookmarks[0].position, 6);
  const reopened = new Reader(reader.context);
  await reopened.openFile(file);
  assert.equal(reopened.index.encoding, 'gb18030');
  assert.equal(reopened.fileState().position, 6);
  await fs.writeFile(file, Buffer.from('d6d0cec4', 'hex'));
  await assert.rejects(reopened.openFile(file, true, 'utf-8'), /Invalid utf-8 encoding/);
  assert.equal(reopened.fileState().encoding, 'gb18030');
  await reader.openFile(file, true, 'gb18030');
  await reader.enqueue(() => reader.receive({ type: 'encoding', file, mode: 'utf-8' }));
  assert.equal(errors.length, 1);
  assert.equal(messages.filter(message => message.type === 'encodingState').at(-1).mode, 'gb18030');
  await reader.receive({ type: 'encoding', file: 'old-file', mode: 'auto' });
  assert.equal(reader.fileState().encodingMode, 'gb18030');
});

test('opens plaintext by default and encrypts only on request', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'log-reader-import-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'source.log');
  await fs.writeFile(file, 'secret line\nanother line');
  const store = new Map();
  const messages = [];
  const passwords = [];
  const errors = [];
  const notices = [];
  let promptCount = 0;
  let selected = file;
  const vscode = {
    l10n: { t: (text, ...args) => text.replace(/\{(\d+)\}/g, (_, i) => String(args[i])) },
    window: {
      showOpenDialog: async () => [{ fsPath: selected }],
      showInputBox: async options => {
        promptCount++;
        const value = passwords.shift();
        if (value !== undefined && options.validateInput) assert.equal(options.validateInput(value), null);
        return value;
      },
      showInformationMessage(message) { notices.push(message); },
      showErrorMessage(message) { errors.push(message); }
    }
  };
  const Reader = loadReader(vscode);
  const context = { globalState: {
    get: (key, fallback) => store.has(key) ? structuredClone(store.get(key)) : fallback,
    update: async (key, value) => store.set(key, structuredClone(value))
  } };
  const reader = new Reader(context);
  reader.view = { webview: { postMessage: message => messages.push(message) } };
  await reader.encryptCurrentFile();
  assert.equal(notices.at(-1), 'Open a file first.');
  await reader.openDialog();
  assert.equal(reader.state.lastFile, file);
  assert.equal(promptCount, 0);
  assert.deepEqual(await fs.readdir(dir), ['source.log']);
  await reader.receive({ type: 'position', file, offset: 0, position: 7 });
  await reader.receive({ type: 'bookmark', file, offset: 0, position: 7 });
  await reader.encryptCurrentFile();
  assert.deepEqual(await fs.readdir(dir), ['source.log']);
  passwords.push('correct horse');
  await reader.encryptCurrentFile();
  assert.deepEqual(await fs.readdir(dir), ['source.log']);
  passwords.push('correct horse', 'correct horse');
  await reader.encryptCurrentFile();
  const encrypted = `${file}.plog`;
  assert.equal(reader.state.lastFile, file);
  assert.equal(reader.fileState().position, 7);
  assert.equal(reader.fileState().bookmarks.length, 1);
  assert.ok(messages.some(message => message.type === 'busy' && message.phase === 'encrypt'));
  assert.equal(messages.filter(message => message.type === 'render').at(-1).text, 'secret line\nanother line');
  assert.equal(await fs.readFile(file, 'utf8'), 'secret line\nanother line');
  assert.equal(JSON.stringify([...store]).includes('correct horse'), false);
  selected = encrypted;
  passwords.push('incorrect password');
  await reader.enqueue(() => reader.openDialog());
  assert.equal(errors.length, 1);
  assert.equal(reader.state.lastFile, file);
  passwords.push('correct horse');
  await reader.openDialog();
  assert.equal(reader.state.lastFile, encrypted);
  assert.deepEqual(reader.fileState().bookmarks, []);
  await reader.receive({ type: 'bookmark', file: encrypted, offset: 0, position: 7 });
  await reader.receive({ type: 'encoding', file: encrypted, mode: 'gb18030' });
  assert.equal(reader.index.encoding, 'gb18030');
  await reader.receive({ type: 'encoding', file: encrypted, mode: 'utf-8' });
  assert.equal(reader.fileState().bookmarks.length, 1);
  await reader.startSearch('secret', 1);
  assert.equal(messages.filter(message => message.type === 'searchResults').at(-1).items.length, 1);
  const restored = new Reader(context);
  restored.view = { webview: { postMessage: message => messages.push(message) } };
  passwords.push('correct horse');
  await restored.receive({ type: 'ready' });
  assert.equal(restored.state.lastFile, encrypted);
  assert.equal(restored.fileState().bookmarks.length, 1);
  assert.equal(messages.filter(message => message.type === 'render').at(-1).text, 'secret line\nanother line');
  const promptsBefore = promptCount;
  await restored.encryptCurrentFile();
  assert.equal(notices.at(-1), 'This log is already encrypted.');
  assert.equal(promptCount, promptsBefore);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['source.log', 'source.log.plog']);
  selected = file;
  await reader.openDialog();
  await fs.writeFile(file, 'changed after opening');
  passwords.push('correct horse', 'correct horse');
  await assert.rejects(reader.encryptCurrentFile(), /File changed/);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['source.log', 'source.log.plog']);
});

test('reopens a replaced encrypted file with a new password or as plaintext', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'log-reader-replaced-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const firstSource = path.join(dir, 'first.txt');
  const secondSource = path.join(dir, 'second.txt');
  const file = path.join(dir, 'current.log');
  await fs.writeFile(firstSource, 'first content');
  await fs.writeFile(secondSource, 'replacement content');
  const first = await createEncryptedFile(firstSource, 'first password');
  const second = await createEncryptedFile(secondSource, 'second password');
  await fs.copyFile(first.path, file);
  const passwords = ['first password'];
  let prompts = 0;
  const warnings = [];
  const messages = [];
  const Reader = loadReader({
    l10n: { t: value => value },
    window: {
      showInputBox: async () => { prompts++; return passwords.shift(); },
      showWarningMessage: value => warnings.push(value)
    }
  });
  const reader = new Reader({ globalState: { get: (_, fallback) => fallback, update: async () => {} } });
  reader.view = { webview: { postMessage: message => messages.push(message) } };
  await reader.openFile(file);
  await reader.openFile(file);
  assert.equal(prompts, 1);
  await fs.copyFile(second.path, file);
  await reader.openFile(file);
  assert.equal(prompts, 2);
  assert.equal(messages.filter(message => message.type === 'render').at(-1).text, 'first content');
  passwords.push('wrong password');
  await assert.rejects(reader.openFile(file), /Incorrect password/);
  passwords.push('second password');
  await reader.openFile(file);
  assert.equal(messages.filter(message => message.type === 'render').at(-1).text, 'replacement content');
  assert.ok(warnings.includes('LogVeil: The saved unlock key is no longer valid. Enter the password.'));
  await fs.writeFile(file, 'plain content');
  await reader.openFile(file);
  assert.equal(prompts, 4);
  assert.equal(reader.index.access, undefined);
  assert.equal(messages.filter(message => message.type === 'render').at(-1).text, 'plain content');
  reader.dispose();
});

test('shares successful unlocks with another window and prompts again in a new session', { skip: process.platform !== 'win32' }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'log-reader-share-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'log.txt');
  await fs.writeFile(source, 'shared log content');
  const file = (await createEncryptedFile(source, 'correct horse')).path;
  const secretsMap = new Map();
  const secrets = {
    async get(key) { return secretsMap.get(key); },
    async store(key, value) { secretsMap.set(key, value); },
    async delete(key) { secretsMap.delete(key); }
  };
  const identity = crypto.randomUUID();
  const session1 = new UnlockSession(secrets, identity);
  const session2 = new UnlockSession(secrets, identity);
  await session1.start();
  await session2.start();
  t.after(() => { session1.dispose(); session2.dispose(); });
  let prompts = 0;
  const passwords = ['correct horse'];
  const warnings = [];
  const Reader = loadReader({
    window: {
      showInputBox: async () => { prompts++; return passwords.shift(); },
      showWarningMessage: message => warnings.push(message)
    },
    l10n: { t: text => text }
  });
  const store = new Map();
  const context = { globalState: {
    get: (key, fallback) => store.has(key) ? structuredClone(store.get(key)) : fallback,
    update: async (key, value) => store.set(key, structuredClone(value))
  } };
  const first = new Reader(context, session1);
  await first.openFile(file);
  await first.receive({ type: 'position', file, offset: 0, position: 7 });
  const second = new Reader(context, session2);
  await second.receive({ type: 'ready' });
  assert.equal(prompts, 1);
  assert.equal(second.state.lastFile, file);
  assert.equal(second.fileState().position, 7);
  assert.equal(JSON.stringify([...store]).includes('correct horse'), false);
  assert.equal(warnings.length, 0);

  session1.dispose();
  session2.dispose();
  const next = new UnlockSession(secrets, identity);
  t.after(() => next.dispose());
  await next.start();
  const restarted = new Reader(context, next);
  passwords.push('correct horse');
  await restarted.openFile(file);
  assert.equal(prompts, 2);

  await fs.writeFile(source, 'different log');
  const replacement = await createEncryptedFile(source, 'new password');
  await fs.copyFile(replacement.path, file);
  passwords.push('new password');
  const replaced = new Reader(context, next);
  await replaced.openFile(file);
  assert.equal(prompts, 3);
  assert.equal(warnings.at(-1), 'LogVeil: The saved unlock key is no longer valid. Enter the password.');
});
