'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('hides outside the text, reveals before paging, and routes sidebar actions', () => {
  const messages = [];
  const windowListeners = {};
  const elements = {};
  let timers = 0;
  let interval;
  let now = new Date(2026, 0, 1, 0, 1, 0).getTime();
  class Clock extends Date {
    static now() { return now; }
  }
  function element() {
    return {
      listeners: {}, style: {}, textContent: '', children: [], value: '',
      classList: { toggle(name, enabled) { this[name] = enabled; } },
      addEventListener(type, handler) { this.listeners[type] = handler; },
      setAttribute() {},
      replaceChildren() { this.children = []; },
      append(...children) { this.children.push(...children); },
      focus() {},
      contains(target) { return target === this || target === elements.content; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 1000 }; }
    };
  }
  for (const id of ['app', 'stage', 'fake', 'measure', 'reader', 'content', 'empty', 'loading', 'sidebar',
    'panelTitle', 'closePanel', 'bookmarksPanel', 'searchPanel', 'fontPanel', 'fontSizeLabel',
    'fontFamilyLabel', 'fontSize', 'fontFamily', 'encodingLabel', 'encoding', 'encodingAuto', 'encodingDetected',
    'bookmarkBack', 'searchBack', 'bookmarksList',
    'bookmarksEmpty', 'searchInput', 'searchSubmit', 'searchStatus', 'searchResults',
    'searchMore', 'searchForm', 'preview']) elements[id] = element();
  Object.assign(elements.reader, { clientWidth: 40, clientHeight: 20 });
  elements.measure.getBoundingClientRect = function () {
    const lines = this.textContent.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 4)), 0);
    return { height: lines * 10 };
  };
  Object.defineProperty(elements.measure, 'scrollWidth', { get() { return 40; } });
  const window = {
    innerHeight: 400,
    addEventListener(type, handler) { windowListeners[type] = handler; },
    getSelection() { return { isCollapsed: true }; }
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'media', 'reader.js'), 'utf8');
  vm.runInNewContext(source, {
    acquireVsCodeApi: () => ({ postMessage: message => messages.push(message) }),
    document: { getElementById: id => elements[id], createElement: element, fonts: { addEventListener() {}, ready: Promise.resolve() } },
    window, getComputedStyle: () => ({ paddingLeft: '0', paddingRight: '0', paddingTop: '0', paddingBottom: '0' }),
    ResizeObserver: class { observe() {} },
    setTimeout: () => { timers++; },
    setInterval: (handler, delay) => { interval = { handler, delay }; },
    Date: Clock
  });
  assert.equal(interval.delay, 5 * 60 * 1000);
  const initialLogs = elements.fake.textContent;
  assert.ok(initialLogs.startsWith('2025-12-31 23:52:41 '));
  assert.match(initialLogs.split('\n').at(-1), /^2026-01-01 00:01:00 /);
  now += 4 * 60 * 1000;
  windowListeners.message({ data: { type: 'refreshFakeLogs' } });
  assert.equal(elements.fake.textContent, initialLogs);
  now += 60 * 1000;
  interval.handler();
  assert.match(elements.fake.textContent.split('\n').at(-1), /^2026-01-01 00:06:00 /);
  now += 6 * 60 * 1000;
  windowListeners.message({ data: { type: 'refreshFakeLogs' } });
  assert.match(elements.fake.textContent.split('\n').at(-1), /^2026-01-01 00:12:00 /);
  windowListeners.message({ data: {
    type: 'init', fontSize: 13, fontFamily: 'monospace',
    labels: {
      empty: 'empty', loading: 'loading', encrypting: 'encrypting', reader: 'reader', tooSmall: 'small',
      bookmarks: 'Bookmarks', search: 'Search', noBookmarks: 'none', bookmark: 'Bookmark #{0}',
      fontSettings: 'Font settings', fontSize: 'Font size', fontFamily: 'Font family',
      encoding: 'File encoding', autoEncoding: 'Auto detect', detectedEncoding: 'Detected: {0}',
      microsoftYaHei: 'Microsoft YaHei', back: 'Back',
      closePanel: 'Close panel',
      previewLoading: 'loading', removeBookmark: 'remove', searchPlaceholder: 'search',
      searchAction: 'search', searchMore: 'more', searchEmpty: 'empty', searchLoading: 'loading',
      searchCount: '{0} loaded', searchNoResults: 'none'
    },
    fontOptions: { sizes: [13, 20], families: ['Microsoft YaHei', 'Consolas'] }
  } });
  const text = 'abcdefgh中文🙂abcdefgh\n'.repeat(5);
  assert.match(elements.app.innerHTML, /<aside id="sidebar" hidden>/);
  windowListeners.message({ data: { type: 'busy', busy: true, phase: 'encrypt' } });
  assert.equal(elements.loading.textContent, 'encrypting');
  windowListeners.message({ data: { type: 'busy', busy: false } });
  assert.equal(elements.loading.hidden, true);
  windowListeners.message({ data: { type: 'encodingState', file: null, mode: 'auto', encoding: null } });
  assert.equal(elements.encoding.disabled, true);
  elements.sidebar.hidden = true;
  windowListeners.message({ data: { type: 'render', text, path: 'a.log', offset: 0, position: 0, reveal: true, version: 4 } });
  const click = (target, x) => elements.app.listeners.click({ button: 0, target, clientX: x });
  const first = elements.content.textContent;
  assert.equal(timers, 0);
  windowListeners.message({ data: { type: 'toggleContent' } });
  assert.equal(elements.reader.classList.idle, true);
  windowListeners.message({ data: { type: 'toggleContent' } });
  assert.equal(elements.reader.classList.idle, false);
  assert.equal(elements.content.textContent, first);
  click(elements.stage, 900);
  assert.equal(elements.reader.classList.idle, true);
  click(elements.reader, 900);
  assert.equal(elements.reader.classList.idle, false);
  assert.equal(elements.content.textContent, first);
  click(elements.reader, 900);
  assert.notEqual(elements.content.textContent, first);
  click(elements.reader, 100);
  assert.equal(elements.content.textContent, first);

  windowListeners.message({ data: { type: 'bookmarks', file: 'a.log', bookmarks: [{ id: 0 }, { id: 1 }] } });
  assert.equal(elements.bookmarksList.children.length, 2);
  windowListeners.message({ data: { type: 'panel', mode: 'bookmarks' } });
  assert.equal(elements.sidebar.hidden, false);
  assert.equal(elements.bookmarksPanel.hidden, false);
  assert.equal(elements.searchPanel.hidden, true);
  assert.equal(elements.fontPanel.hidden, true);
  const jump = elements.bookmarksList.children[0].children[0];
  jump.listeners.mouseenter();
  const request = messages.at(-1);
  assert.equal(request.type, 'bookmarkPreview');
  windowListeners.message({ data: { type: 'bookmarkPreview', id: 0, request: request.request, text: 'preview' } });
  assert.equal(elements.preview.textContent, 'preview');
  jump.listeners.click();
  assert.equal(messages.at(-1).type, 'gotoBookmark');
  assert.equal(messages.at(-1).origin.version, 4);
  assert.equal(messages.at(-1).origin.position, 0);
  elements.closePanel.listeners.click();
  assert.equal(elements.sidebar.hidden, true);
  assert.equal(elements.preview.hidden, true);

  windowListeners.message({ data: { type: 'panel', mode: 'search' } });
  assert.equal(elements.sidebar.hidden, false);
  assert.equal(elements.searchPanel.hidden, false);
  assert.equal(elements.bookmarksPanel.hidden, true);
  windowListeners.message({ data: { type: 'encodingState', file: 'a.log', mode: 'auto', encoding: 'utf-8' } });
  assert.equal(elements.encoding.disabled, false);
  assert.equal(elements.encodingDetected.textContent, 'Detected: UTF-8');
  elements.encoding.value = 'gb18030';
  elements.encoding.listeners.change();
  assert.equal(messages.at(-1).type, 'encoding');
  assert.equal(messages.at(-1).file, 'a.log');
  assert.equal(messages.at(-1).mode, 'gb18030');
  assert.equal(elements.encoding.disabled, true);
  windowListeners.message({ data: { type: 'encodingState', file: 'a.log', mode: 'gb18030', encoding: 'gb18030' } });
  assert.equal(elements.encoding.disabled, false);
  assert.equal(elements.encoding.value, 'gb18030');
  assert.equal(elements.encodingDetected.hidden, true);
  elements.searchInput.value = 'keyword';
  elements.searchForm.listeners.submit({ preventDefault() {} });
  const search = messages.at(-1);
  assert.equal(search.query, 'keyword');
  windowListeners.message({ data: {
    type: 'searchResults', id: search.id, items: [{ id: 0, preview: 'keyword context' }], done: true
  } });
  elements.searchResults.children[0].listeners.click();
  assert.equal(messages.at(-1).type, 'gotoSearch');
  assert.equal(messages.at(-1).searchId, search.id);
  assert.equal(messages.at(-1).origin.version, 4);
  windowListeners.message({ data: { type: 'returnAvailable', available: true } });
  assert.equal(elements.searchBack.disabled, false);
  elements.searchBack.listeners.click();
  assert.equal(messages.at(-1).type, 'returnToOrigin');
  elements.closePanel.listeners.click();
  assert.equal(elements.sidebar.hidden, true);
  windowListeners.message({ data: { type: 'panel', mode: 'search' } });
  assert.equal(elements.searchResults.children.length, 1);
  assert.equal(elements.searchInput.value, 'keyword');
  windowListeners.message({ data: { type: 'panel', mode: 'fontSettings' } });
  assert.equal(elements.fontPanel.hidden, false);
  assert.equal(elements.searchPanel.hidden, true);
  assert.equal(elements.bookmarksPanel.hidden, true);
  elements.fontSize.value = '20';
  elements.fontSize.listeners.change();
  assert.equal(messages.at(-1).size, 20);
  elements.fontFamily.value = 'Consolas';
  elements.fontFamily.listeners.change();
  assert.equal(messages.at(-1).family, 'Consolas');
  windowListeners.message({ data: {
    type: 'font', fontSize: 20, fontFamily: 'Consolas',
    fontOptions: { sizes: [13, 20], families: ['Microsoft YaHei', 'Consolas'] }
  } });
  assert.equal(elements.fake.style.fontSize, elements.content.style.fontSize);
  assert.equal(elements.fake.style.fontFamily, elements.content.style.fontFamily);
  windowListeners.message({ data: { type: 'hideContent' } });
  assert.equal(elements.reader.classList.idle, true);
});
