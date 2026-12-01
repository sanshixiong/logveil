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
  let resize;
  let now = new Date(2026, 0, 1, 0, 1, 0).getTime();
  class Clock extends Date {
    static now() { return now; }
  }
  function element() {
    return {
      listeners: {}, style: {}, textContent: '', children: [], value: '',
      classList: { toggle(name, enabled) { this[name] = enabled; } },
      addEventListener(type, handler, capture) { this.listeners[capture ? `${type}:capture` : type] = handler; },
      setAttribute() {},
      replaceChildren() { this.children = []; },
      append(...children) { this.children.push(...children); },
      focus() {},
      contains(target) { return target === this || target === elements.content; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 1000 }; }
    };
  }
  for (const id of ['app', 'stage', 'fake', 'measure', 'reader', 'content', 'empty', 'loading', 'sidebar',
    'panelTitle', 'closePanel', 'addBookmark', 'bookmarksPanel', 'chaptersPanel', 'chapterBack',
    'chapterForm', 'chapterRuleLabel', 'chapterRule', 'chapterChinese', 'chapterNumberedChinese',
    'chapterMarkdown', 'chapterNumbered', 'chapterCustomText', 'chapterCustom', 'chapterPattern', 'chapterApply',
    'chapterStatus', 'chapterResults', 'searchPanel', 'fontPanel', 'fontSizeLabel',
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
  const selection = {
    isCollapsed: true, anchorNode: null, focusNode: null, clears: 0,
    removeAllRanges() { this.isCollapsed = true; this.clears++; }
  };
  const window = {
    innerHeight: 400,
    addEventListener(type, handler) { windowListeners[type] = handler; },
    getSelection() { return selection; }
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'media', 'reader.js'), 'utf8');
  vm.runInNewContext(source, {
    acquireVsCodeApi: () => ({ postMessage: message => messages.push(message) }),
    document: { getElementById: id => elements[id], createElement: element, fonts: { addEventListener() {}, ready: Promise.resolve() } },
    window, getComputedStyle: () => ({ paddingLeft: '0', paddingRight: '0', paddingTop: '0', paddingBottom: '0' }),
    ResizeObserver: class { constructor(handler) { resize = handler; } observe() {} },
    setTimeout: () => { timers++; },
    setInterval: (handler, delay) => { interval = { handler, delay }; },
    Date: Clock
  });
  const keydown = (key, options = {}) => {
    let prevented = false;
    elements.reader.listeners.keydown({ key, ...options, preventDefault() { prevented = true; } });
    return prevented;
  };
  assert.equal(keydown('h'), false);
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
      addBookmark: 'Add bookmark', chapters: 'Sections', chapterRule: 'Rule',
      chapterChinese: 'Chinese', chapterNumberedChinese: 'Numbered Chinese',
      chapterMarkdown: 'Markdown', chapterNumbered: 'Numbered', chapterCustom: 'Custom',
      chapterCustomText: 'Text', chapterTextPattern: 'Text pattern', chapterTextExample: 'Example: *.第*次 ***', chapterPattern: 'Pattern',
      chapterApply: 'Apply', chapterLoading: 'Finding',
      chapterEmpty: 'No sections', chapterCount: '{0} sections', chapterLimit: 'Limit',
      chapterError: 'Error', chapterInvalid: 'Invalid', searchNoFile: 'Open a file',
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
  assert.equal(messages.filter(message => message.type === 'position').length, 0);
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
  assert.equal(messages.filter(message => message.type === 'position').length, 1);
  click(elements.reader, 100);
  assert.equal(elements.content.textContent, first);

  windowListeners.message({ data: { type: 'bookmarks', file: 'a.log', bookmarks: [{ id: 0 }, { id: 1 }] } });
  assert.equal(elements.bookmarksList.children.length, 2);
  windowListeners.message({ data: { type: 'panel', mode: 'bookmarks' } });
  assert.equal(elements.sidebar.hidden, false);
  assert.equal(elements.bookmarksPanel.hidden, false);
  assert.equal(elements.searchPanel.hidden, true);
  assert.equal(elements.fontPanel.hidden, true);
  assert.equal(elements.addBookmark.hidden, false);
  elements.addBookmark.listeners.click();
  assert.equal(messages.at(-1).type, 'addBookmark');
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
  windowListeners.message({ data: { type: 'panel', mode: 'chapters' } });
  assert.equal(elements.chaptersPanel.hidden, false);
  assert.equal(elements.addBookmark.hidden, true);
  windowListeners.message({ data: { type: 'chapterState', file: 'a.log', rule: { mode: 'chapter' } } });
  windowListeners.message({ data: { type: 'chapterResults', items: [{ id: 0, title: 'Chapter' }] } });
  assert.equal(elements.chapterResults.children[0].textContent, 'Chapter');
  elements.chapterResults.children[0].listeners.click();
  assert.equal(messages.at(-1).type, 'gotoChapter');
  elements.chapterRule.value = 'custom';
  elements.chapterRule.listeners.change();
  assert.equal(elements.chapterPattern.hidden, false);
  elements.chapterPattern.value = '^Chapter';
  elements.chapterForm.listeners.submit({ preventDefault() {} });
  assert.equal(messages.at(-1).rule.pattern, '^Chapter');
  elements.chapterRule.value = 'customText';
  elements.chapterRule.listeners.change();
  assert.equal(elements.chapterPattern.hidden, false);
  assert.equal(elements.chapterPattern.placeholder, 'Example: *.第*次 ***');
  assert.equal(elements.chapterPattern.ariaLabel, 'Text pattern');
  elements.chapterPattern.value = '*.第*次 ***';
  elements.chapterForm.listeners.submit({ preventDefault() {} });
  assert.equal(messages.at(-1).rule.mode, 'customText');
  assert.equal(messages.at(-1).rule.pattern, '*.第*次 ***');
  windowListeners.message({ data: { type: 'chapterInvalid' } });
  assert.equal(elements.chapterStatus.textContent, 'Invalid');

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
  assert.equal(messages.filter(message => message.type === 'position').length, 2);
  assert.equal(elements.fake.style.fontSize, elements.content.style.fontSize);
  assert.equal(elements.fake.style.fontFamily, elements.content.style.fontFamily);
  resize();
  assert.equal(messages.filter(message => message.type === 'position').length, 2);
  assert.equal(windowListeners.pagehide, undefined);
  windowListeners.message({ data: { type: 'render', text, path: 'a.log', offset: 100, position: 0, active: true, reveal: true, version: 5 } });
  assert.equal(messages.filter(message => message.type === 'position').length, 3);
  assert.equal(messages.filter(message => message.type === 'position').at(-1).offset, 100);
  const pointer = (target, x, y = 0) => ({ button: 0, isPrimary: true, pointerId: 1, target, clientX: x, clientY: y });
  const beforeClick = elements.content.textContent;
  selection.isCollapsed = false;
  selection.anchorNode = elements.content;
  elements.app.listeners.pointerdown(pointer(elements.content, 900));
  windowListeners.pointermove(pointer(elements.content, 908));
  windowListeners.pointerup(pointer(elements.content, 908));
  click(elements.content, 908);
  assert.notEqual(elements.content.textContent, beforeClick);
  assert.equal(selection.clears, 1);
  const afterClick = elements.content.textContent;
  selection.isCollapsed = false;
  elements.app.listeners.pointerdown(pointer(elements.content, 900));
  windowListeners.pointermove(pointer(elements.content, 909));
  windowListeners.pointerup(pointer(elements.content, 909));
  click(elements.content, 909);
  assert.equal(elements.content.textContent, afterClick);
  assert.equal(selection.isCollapsed, false);
  assert.equal(selection.clears, 1);
  elements.app.listeners.pointerdown(pointer(elements.content, 900));
  windowListeners.pointermove(pointer(elements.content, 920));
  windowListeners.pointermove(pointer(elements.content, 901));
  windowListeners.pointerup(pointer(elements.content, 901));
  click(elements.content, 901);
  assert.equal(elements.content.textContent, afterClick);
  elements.app.listeners.pointerdown(pointer(elements.content, 900));
  windowListeners.pointerup(pointer(elements.stage, 905));
  click(elements.stage, 905);
  assert.equal(elements.reader.classList.idle, false);
  windowListeners.message({ data: { type: 'hideContent' } });
  assert.equal(elements.reader.classList.idle, true);
  const savedPositions = () => messages.filter(message => message.type === 'position');
  const beforeReveal = savedPositions().length;
  assert.equal(keydown('h'), true);
  assert.equal(elements.reader.classList.idle, false);
  assert.equal(savedPositions().length, beforeReveal);
  const previous = savedPositions().at(-1).position;
  assert.equal(keydown('d'), true);
  assert.ok(savedPositions().at(-1).position > previous);
  assert.equal(keydown('A'), true);
  assert.equal(savedPositions().at(-1).position, previous);
  assert.equal(keydown('H'), true);
  assert.equal(elements.reader.classList.idle, true);
  assert.equal(keydown('h', { repeat: true }), true);
  assert.equal(elements.reader.classList.idle, true);
  assert.equal(keydown('d'), true);
  assert.equal(elements.reader.classList.idle, false);
  assert.equal(savedPositions().at(-1).position, previous);
  assert.equal(keydown('d', { ctrlKey: true }), false);
  assert.equal(keydown('a', { metaKey: true }), false);
  assert.equal(keydown('h', { altKey: true }), false);
  assert.equal(keydown('h', { shiftKey: true }), false);
  assert.equal(keydown('h', { isComposing: true }), false);
  assert.equal(elements.reader.classList.idle, false);
  assert.equal(keydown('ArrowRight'), true);
  assert.ok(savedPositions().at(-1).position > previous);
  assert.equal(keydown('ArrowLeft'), true);
  assert.equal(savedPositions().at(-1).position, previous);
  assert.equal(elements.searchInput.listeners.keydown, undefined);
  assert.equal(elements.app.listeners.keydown, undefined);
});
