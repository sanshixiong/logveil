'use strict';

const vscode = acquireVsCodeApi();
const app = document.getElementById('app');
app.innerHTML = `
  <div id="stage">
    <pre id="fake" aria-hidden="true"></pre>
    <pre id="measure" aria-hidden="true"></pre>
    <section id="reader" tabindex="0">
      <pre id="content"></pre>
      <span id="empty"></span>
      <span id="loading" hidden></span>
    </section>
  </div>
  <aside id="sidebar" hidden>
    <div class="panel-header">
      <span id="panelTitle"></span>
      <button id="closePanel" type="button">×</button>
    </div>
    <div id="bookmarksPanel" class="side-panel">
      <button id="bookmarkBack" class="back" type="button" disabled></button>
      <div id="bookmarksList"></div>
      <div id="bookmarksEmpty" class="hint"></div>
    </div>
    <div id="searchPanel" class="side-panel" hidden>
      <button id="searchBack" class="back" type="button" disabled></button>
      <form id="searchForm"><input id="searchInput" type="search"><button id="searchSubmit" type="submit">⌕</button></form>
      <div id="searchStatus" class="hint"></div>
      <div id="searchResults"></div>
      <button id="searchMore" class="more" type="button" hidden></button>
    </div>
    <div id="fontPanel" class="side-panel font-panel" hidden>
      <label><span id="fontSizeLabel"></span><select id="fontSize"></select></label>
      <label><span id="fontFamilyLabel"></span><select id="fontFamily"></select></label>
      <label><span id="encodingLabel"></span><select id="encoding" disabled>
        <option id="encodingAuto" value="auto"></option>
        <option value="utf-8">UTF-8</option>
        <option value="gb18030">GBK / GB18030</option>
      </select></label>
      <div id="encodingDetected" class="hint" hidden></div>
    </div>
  </aside>
  <div id="preview" role="tooltip" hidden></div>`;

const $ = id => document.getElementById(id);
const reader = $('reader');
const content = $('content');
const measure = $('measure');
const fakeLines = [
  'INFO  [service] request completed status=200 elapsed=12ms',
  'DEBUG [worker] heartbeat received queue=0 active=true',
  'INFO  [scheduler] task finished result=ok duration=38ms',
  'DEBUG [storage] cache lookup hit=true entries=128'
];
const fakeRefreshInterval = 5 * 60 * 1000;
let fakeUpdatedAt = 0;
function updateFakeLogs() {
  const now = Date.now();
  if (fakeUpdatedAt && now >= fakeUpdatedAt && now - fakeUpdatedAt < fakeRefreshInterval) return;
  const pad = value => String(value).padStart(2, '0');
  $('fake').textContent = Array.from({ length: 500 }, (_, i) => {
    const date = new Date(now - (499 - i) * 1000);
    const timestamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
      `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    return `${timestamp} ${`${fakeLines[i % fakeLines.length]} `.repeat(5)}`;
  }).join('\n');
  fakeUpdatedAt = now;
}
updateFakeLogs();
setInterval(updateFakeLogs, fakeRefreshInterval);

let labels = {};
let currentOffset = 0;
let currentFile = '';
let text = '';
let boundaries = [0];
let pages = [];
let pageIndex = 0;
let hasFile = false;
let pagePending = false;
let pendingLayout = null;
let contentHidden = false;
let tooSmallReported = false;
let bookmarkFile = null;
let hoveredBookmark = null;
let previewRequest = 0;
let searchId = 0;
let searchCount = 0;
let renderVersion = 0;

function currentPosition() {
  return hasFile && !pagePending && pages[pageIndex]
    ? { file: currentFile, offset: currentOffset, position: pages[pageIndex].start, version: renderVersion }
    : null;
}

function setHidden(value) {
  contentHidden = value;
  reader.classList.toggle('idle', value);
  content.setAttribute('aria-hidden', String(value));
  vscode.postMessage({ type: 'visibility', hidden: value });
}

function reveal() {
  setHidden(false);
}

function savePosition() {
  if (hasFile && pages[pageIndex]) {
    vscode.postMessage({ type: 'position', file: currentFile, offset: currentOffset, position: pages[pageIndex].start, version: renderVersion });
  }
}

function setFont(size, family) {
  for (const element of [content, measure, $('fake')]) {
    element.style.fontSize = `${size}px`;
    element.style.fontFamily = family;
  }
  if (hasFile) relayout();
}

function updateFontControls(message) {
  const { sizes, families } = message.fontOptions;
  for (const [id, values, current] of [
    ['fontSize', sizes, String(message.fontSize)],
    ['fontFamily', families, message.fontFamily]
  ]) {
    const select = $(id);
    select.replaceChildren();
    for (const value of values) {
      const option = document.createElement('option');
      option.value = String(value);
      option.textContent = id === 'fontSize' ? `${value} px`
        : value === 'Microsoft YaHei' ? labels.microsoftYaHei : value;
      select.append(option);
    }
    select.value = current;
  }
}

function segmentText() {
  boundaries = [0];
  for (const segment of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    boundaries.push(segment.index + segment.segment.length);
  }
}

function boundaryIndex(position) {
  let low = 0;
  let high = boundaries.length;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (boundaries[middle] <= position) low = middle;
    else high = middle;
  }
  return low;
}

function availableSize() {
  const style = getComputedStyle(reader);
  return {
    width: reader.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
    height: reader.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
  };
}

function fits(start, end, size) {
  measure.textContent = text.slice(start, end);
  return measure.getBoundingClientRect().height <= size.height &&
    measure.scrollWidth <= size.width;
}

function forwardEnd(startIndex, size) {
  let low = startIndex;
  let step = 1;
  const last = boundaries.length - 1;
  while (low < last) {
    const candidate = Math.min(last, startIndex + step);
    if (!fits(boundaries[startIndex], boundaries[candidate], size)) {
      let high = candidate;
      while (low + 1 < high) {
        const middle = Math.floor((low + high) / 2);
        if (fits(boundaries[startIndex], boundaries[middle], size)) low = middle;
        else high = middle;
      }
      return low;
    }
    low = candidate;
    step *= 2;
  }
  return low;
}

function backwardStart(endIndex, size) {
  let high = endIndex;
  let step = 1;
  while (high > 0) {
    const candidate = Math.max(0, endIndex - step);
    if (!fits(boundaries[candidate], boundaries[endIndex], size)) {
      let low = candidate;
      while (low + 1 < high) {
        const middle = Math.floor((low + high) / 2);
        if (fits(boundaries[middle], boundaries[endIndex], size)) high = middle;
        else low = middle;
      }
      return high;
    }
    high = candidate;
    step *= 2;
  }
  return high;
}

function prepareSize() {
  const size = availableSize();
  if (size.width <= 0 || size.height <= 0) return null;
  measure.style.width = `${size.width}px`;
  return size;
}

function showPage(start, end) {
  pendingLayout = null;
  pages[pageIndex] = { start, end };
  content.textContent = text.slice(start, end);
  $('empty').hidden = true;
  tooSmallReported = false;
  savePosition();
}

function reportTooSmall() {
  content.textContent = '';
  $('empty').textContent = labels.tooSmall;
  $('empty').hidden = false;
  if (!tooSmallReported) {
    tooSmallReported = true;
    vscode.postMessage({ type: 'viewportTooSmall' });
  }
}

function layoutAt(position, fromEnd = false) {
  pendingLayout = { position, fromEnd };
  const size = prepareSize();
  if (!size) {
    if (reader.clientWidth > 0 && reader.clientHeight > 0) reportTooSmall();
    return;
  }
  if (!text.length) {
    showPage(0, 0);
    return;
  }
  let startIndex = boundaryIndex(position);
  if (fromEnd) {
    const endIndex = boundaries.length - 1;
    startIndex = backwardStart(endIndex, size);
    if (startIndex === endIndex) return reportTooSmall();
    showPage(boundaries[startIndex], text.length);
    return;
  }
  if (startIndex === boundaries.length - 1) startIndex--;
  const endIndex = forwardEnd(startIndex, size);
  if (endIndex === startIndex) return reportTooSmall();
  showPage(boundaries[startIndex], boundaries[endIndex]);
}

function relayout() {
  if (!hasFile) return;
  const position = pendingLayout ? pendingLayout.position : pages[pageIndex] ? pages[pageIndex].start : 0;
  const fromEnd = pendingLayout ? pendingLayout.fromEnd : false;
  pages = [{ start: position, end: position }];
  pageIndex = 0;
  layoutAt(position, fromEnd);
}

function turnPage(delta) {
  if (!hasFile) return;
  if (contentHidden) {
    reveal();
    return;
  }
  if (pagePending) return;
  const current = pages[pageIndex];
  const size = prepareSize();
  if (!current || !size || tooSmallReported) return;
  if (delta > 0 && current.end < text.length) {
    if (pages[pageIndex + 1] && pages[pageIndex + 1].start === current.end) {
      pageIndex++;
      showPage(pages[pageIndex].start, pages[pageIndex].end);
    } else {
      const endIndex = forwardEnd(boundaryIndex(current.end), size);
      if (boundaries[endIndex] === current.end) return reportTooSmall();
      pages.splice(pageIndex + 1);
      pageIndex++;
      showPage(current.end, boundaries[endIndex]);
    }
  } else if (delta < 0 && current.start > 0) {
    if (pageIndex > 0 && pages[pageIndex - 1].end === current.start) {
      pageIndex--;
      showPage(pages[pageIndex].start, pages[pageIndex].end);
    } else {
      const startIndex = backwardStart(boundaryIndex(current.start), size);
      if (boundaries[startIndex] === current.start) return reportTooSmall();
      pages.unshift({ start: boundaries[startIndex], end: current.start });
      pageIndex = 0;
      showPage(pages[0].start, pages[0].end);
    }
  } else {
    pagePending = true;
    vscode.postMessage({ type: 'page', file: currentFile, offset: currentOffset, delta });
  }
}

function format(template, value) {
  return template.replace('{0}', String(value));
}

function showPanel(mode) {
  const search = mode === 'search';
  $('sidebar').hidden = false;
  hidePreview();
  $('panelTitle').textContent = labels[mode];
  $('bookmarksPanel').hidden = mode !== 'bookmarks';
  $('searchPanel').hidden = !search;
  $('fontPanel').hidden = mode !== 'fontSettings';
  if (search) $('searchInput').focus();
}

function hidePreview() {
  hoveredBookmark = null;
  $('preview').hidden = true;
}

function renderBookmarks(message) {
  bookmarkFile = message.file;
  hidePreview();
  const list = $('bookmarksList');
  list.replaceChildren();
  $('bookmarksEmpty').hidden = message.bookmarks.length > 0;
  for (const bookmark of message.bookmarks) {
    const row = document.createElement('div');
    row.className = 'bookmark-row';
    const jump = document.createElement('button');
    jump.className = 'side-item';
    jump.textContent = format(labels.bookmark, bookmark.id + 1);
    jump.setAttribute('aria-describedby', 'preview');
    jump.addEventListener('click', () => vscode.postMessage({
      type: 'gotoBookmark', file: bookmarkFile, id: bookmark.id, origin: currentPosition()
    }));
    jump.addEventListener('mouseenter', () => {
      const request = ++previewRequest;
      hoveredBookmark = { id: bookmark.id, request };
      const tooltip = $('preview');
      tooltip.textContent = labels.previewLoading;
      tooltip.hidden = false;
      const box = jump.getBoundingClientRect();
      tooltip.style.left = `${Math.max(4, box.left - 310)}px`;
      tooltip.style.top = `${Math.max(4, Math.min(box.top, window.innerHeight - 80))}px`;
      vscode.postMessage({ type: 'bookmarkPreview', file: bookmarkFile, id: bookmark.id, request });
    });
    jump.addEventListener('mouseleave', hidePreview);
    jump.addEventListener('focus', () => jump.dispatchEvent(new MouseEvent('mouseenter')));
    jump.addEventListener('blur', hidePreview);
    const remove = document.createElement('button');
    remove.className = 'remove';
    remove.textContent = '×';
    remove.title = remove.ariaLabel = labels.removeBookmark;
    remove.addEventListener('click', () => vscode.postMessage({
      type: 'removeBookmark', file: bookmarkFile, id: bookmark.id
    }));
    row.append(jump, remove);
    list.append(row);
  }
}

function resetSearch() {
  searchId++;
  searchCount = 0;
  $('searchResults').replaceChildren();
  $('searchStatus').textContent = labels.searchEmpty;
  $('searchMore').hidden = true;
}

function renderSearchResults(message) {
  if (message.id !== searchId) return;
  const list = $('searchResults');
  for (const result of message.items) {
    const button = document.createElement('button');
    button.className = 'side-item result';
    button.textContent = `${result.id + 1}. ${result.preview.replace(/\s+/g, ' ')}`;
    button.title = result.preview;
    button.addEventListener('click', () => vscode.postMessage({
      type: 'gotoSearch', searchId: message.id, id: result.id, origin: currentPosition()
    }));
    list.append(button);
  }
  searchCount += message.items.length;
  $('searchStatus').textContent = message.done && !searchCount
    ? labels.searchNoResults : format(labels.searchCount, searchCount);
  $('searchMore').hidden = message.done;
  $('searchMore').disabled = false;
}

window.addEventListener('message', event => {
  const message = event.data;
  if (message.type === 'init') {
    labels = message.labels;
    $('empty').textContent = labels.empty;
    $('loading').textContent = labels.loading;
    $('fontSizeLabel').textContent = labels.fontSize;
    $('fontFamilyLabel').textContent = labels.fontFamily;
    $('encodingLabel').textContent = labels.encoding;
    $('encodingAuto').textContent = labels.autoEncoding;
    $('bookmarkBack').textContent = $('searchBack').textContent = labels.back;
    $('closePanel').title = $('closePanel').ariaLabel = labels.closePanel;
    $('bookmarksEmpty').textContent = labels.noBookmarks;
    $('searchInput').placeholder = labels.searchPlaceholder;
    $('searchInput').ariaLabel = labels.searchPlaceholder;
    $('searchSubmit').title = $('searchSubmit').ariaLabel = labels.searchAction;
    $('searchMore').textContent = labels.searchMore;
    $('searchStatus').textContent = labels.searchEmpty;
    reader.setAttribute('aria-label', labels.reader);
    setFont(message.fontSize, message.fontFamily);
    updateFontControls(message);
  } else if (message.type === 'busy') {
    $('loading').textContent = message.phase === 'encrypt' ? labels.encrypting : labels.loading;
    $('loading').hidden = !message.busy;
  } else if (message.type === 'font') {
    setFont(message.fontSize, message.fontFamily);
    updateFontControls(message);
    document.fonts.ready.then(relayout);
  } else if (message.type === 'fontOptions') {
    updateFontControls(message);
  } else if (message.type === 'encodingState') {
    $('encoding').disabled = !message.file;
    $('encoding').value = message.mode;
    $('encodingDetected').hidden = !message.encoding || message.mode !== 'auto';
    $('encodingDetected').textContent = message.encoding
      ? format(labels.detectedEncoding, message.encoding.toUpperCase()) : '';
  } else if (message.type === 'pageBoundary') {
    pagePending = false;
  } else if (message.type === 'refreshFakeLogs') {
    updateFakeLogs();
  } else if (message.type === 'toggleContent' && hasFile) {
    setHidden(!contentHidden);
  } else if (message.type === 'hideContent' && hasFile) {
    setHidden(true);
  } else if (message.type === 'panel') {
    if (hasFile) setHidden(true);
    showPanel(message.mode);
  } else if (message.type === 'bookmarks') {
    renderBookmarks(message);
  } else if (message.type === 'returnAvailable') {
    $('bookmarkBack').disabled = $('searchBack').disabled = !message.available;
  } else if (message.type === 'bookmarkPreview') {
    if (hoveredBookmark && hoveredBookmark.id === message.id && hoveredBookmark.request === message.request) {
      $('preview').textContent = message.text.replace(/\s+/g, ' ');
    }
  } else if (message.type === 'searchResults') {
    renderSearchResults(message);
  } else if (message.type === 'searchReset') {
    $('searchInput').value = '';
    resetSearch();
  } else if (message.type === 'searchNoFile' && message.id === searchId) {
    $('searchStatus').textContent = labels.searchNoFile;
  } else if (message.type === 'searchError' && message.id === searchId) {
    $('searchStatus').textContent = labels.searchError;
    $('searchMore').hidden = true;
  } else if (message.type === 'captureBookmark' && hasFile && pages[pageIndex]) {
    vscode.postMessage({ type: 'bookmark', file: currentFile, offset: currentOffset, position: pages[pageIndex].start });
  } else if (message.type === 'render') {
    pagePending = false;
    hasFile = true;
    currentOffset = message.offset;
    currentFile = message.path;
    renderVersion = message.version;
    text = message.text;
    segmentText();
    const position = Number.isInteger(message.position) ? message.position : 0;
    pages = [{ start: position, end: position }];
    pageIndex = 0;
    layoutAt(position, message.scrollToEnd);
    if (message.reveal) reveal();
    else if (message.hidden) setHidden(true);
  }
});

app.addEventListener('click', event => {
  if (event.button !== 0 || !hasFile) return;
  if (!reader.contains(event.target)) {
    setHidden(true);
    return;
  }
  if (!contentHidden && !window.getSelection().isCollapsed) return;
  const bounds = reader.getBoundingClientRect();
  turnPage(event.clientX < bounds.left + bounds.width / 2 ? -1 : 1);
});
for (const id of ['bookmarkBack', 'searchBack']) {
  $(id).addEventListener('click', () => vscode.postMessage({ type: 'returnToOrigin' }));
}
$('fontSize').addEventListener('change', () => vscode.postMessage({ type: 'fontSize', size: Number($('fontSize').value) }));
$('fontFamily').addEventListener('change', () => vscode.postMessage({ type: 'fontFamily', family: $('fontFamily').value }));
$('encoding').addEventListener('change', () => {
  $('encoding').disabled = true;
  vscode.postMessage({ type: 'encoding', file: currentFile, mode: $('encoding').value });
});
$('closePanel').addEventListener('click', () => {
  hidePreview();
  $('sidebar').hidden = true;
});
$('searchInput').addEventListener('input', () => {
  resetSearch();
  vscode.postMessage({ type: 'searchCancel' });
});
$('searchForm').addEventListener('submit', event => {
  event.preventDefault();
  resetSearch();
  $('searchStatus').textContent = labels.searchLoading;
  vscode.postMessage({ type: 'search', query: $('searchInput').value, id: searchId });
});
$('searchMore').addEventListener('click', () => {
  $('searchMore').disabled = true;
  vscode.postMessage({ type: 'searchMore', id: searchId });
});
reader.addEventListener('keydown', event => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    turnPage(event.key === 'ArrowLeft' ? -1 : 1);
  }
});
new ResizeObserver(() => relayout()).observe(reader);
document.fonts.addEventListener('loadingdone', relayout);
window.addEventListener('blur', () => { if (hasFile) setHidden(true); });
window.addEventListener('pagehide', savePosition);
vscode.postMessage({ type: 'ready' });
