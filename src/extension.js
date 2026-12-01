'use strict';

const vscode = require('vscode');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { indexFile, pageForOffset, readPage } = require('./pages');
const { searchFile } = require('./search');
const { scanWindowsFonts, commonFontFamilies } = require('./fonts');
const { createEncryptedFile, isEncryptedFile, unlockEncryptedFile, openEncryptedFile } = require('./encrypted-file');
const { UnlockSession } = require('./unlock-session');
const { SyncState } = require('./sync-state');
const { chapterPattern, scanChapters } = require('./chapters');

const KEY = 'personalLogReader.state';
const DEFAULT_FONT = 'Microsoft YaHei';
const FONT_SIZES = [12, 13, 14, 16, 18, 20, 24, 28, 32];
const ENCODING_MODES = ['auto', 'utf-8', 'gb18030'];

function labels() {
  return {
    open: vscode.l10n.t('Open file'),
    empty: vscode.l10n.t('Open a local file from the toolbar.'),
    reader: vscode.l10n.t('Log content. Click or use Left, Right, A or D to turn pages. Press H to hide or show content.'),
    loading: vscode.l10n.t('Indexing file…'),
    encrypting: vscode.l10n.t('Encrypting file…'),
    tooSmall: vscode.l10n.t('Enlarge the panel to display the text.'),
    bookmarks: vscode.l10n.t('Bookmarks'),
    addBookmark: vscode.l10n.t('Add bookmark'),
    chapters: vscode.l10n.t('Sections'),
    chapterRule: vscode.l10n.t('Section rule'),
    chapterChinese: vscode.l10n.t('Chinese chapters'),
    chapterNumberedChinese: vscode.l10n.t('Numbered Chinese chapters'),
    chapterMarkdown: vscode.l10n.t('Markdown headings'),
    chapterNumbered: vscode.l10n.t('Numbered headings'),
    chapterCustomText: vscode.l10n.t('Custom text with wildcards'),
    chapterCustom: vscode.l10n.t('Custom regular expression'),
    chapterPattern: vscode.l10n.t('Regular expression (one line)'),
    chapterTextPattern: vscode.l10n.t('Text pattern; * matches any text'),
    chapterTextExample: vscode.l10n.t('Example: *.第*次 ***'),
    chapterApply: vscode.l10n.t('Apply'),
    chapterLoading: vscode.l10n.t('Finding sections…'),
    chapterEmpty: vscode.l10n.t('No sections found.'),
    chapterCount: vscode.l10n.t('{0} sections found', '{0}'),
    chapterLimit: vscode.l10n.t('Showing the first 10,000 sections.'),
    chapterError: vscode.l10n.t('Unable to find sections. See the error notification.'),
    chapterInvalid: vscode.l10n.t('Enter a valid section rule.'),
    search: vscode.l10n.t('Search'),
    fontSettings: vscode.l10n.t('Display settings'),
    fontSize: vscode.l10n.t('Font size'),
    fontFamily: vscode.l10n.t('Font family'),
    encoding: vscode.l10n.t('File encoding'),
    autoEncoding: vscode.l10n.t('Auto detect'),
    detectedEncoding: vscode.l10n.t('Detected: {0}', '{0}'),
    microsoftYaHei: vscode.l10n.t('Microsoft YaHei'),
    back: vscode.l10n.t('Return to reading position'),
    closePanel: vscode.l10n.t('Close panel'),
    noBookmarks: vscode.l10n.t('No bookmarks yet'),
    removeBookmark: vscode.l10n.t('Remove bookmark'),
    bookmark: vscode.l10n.t('Bookmark #{0}', '{0}'),
    previewLoading: vscode.l10n.t('Loading preview…'),
    searchPlaceholder: vscode.l10n.t('Search current file'),
    searchAction: vscode.l10n.t('Search'),
    searchEmpty: vscode.l10n.t('Enter a keyword to search the current file.'),
    searchLoading: vscode.l10n.t('Searching…'),
    searchNoFile: vscode.l10n.t('Open a file first.'),
    searchNoResults: vscode.l10n.t('No matches found.'),
    searchCount: vscode.l10n.t('{0} matches loaded', '{0}'),
    searchMore: vscode.l10n.t('Load more'),
    searchError: vscode.l10n.t('Search failed. See the error notification.')
  };
}

function positionForText(saved, text, fontSize) {
  if (Number.isInteger(saved.position)) return Math.max(0, Math.min(text.length, saved.position));
  let lines = Math.floor(Math.max(0, Number(saved.scrollTop) || 0) / (fontSize * 1.5));
  let position = 0;
  while (lines-- > 0) {
    const newline = text.indexOf('\n', position);
    if (newline < 0) break;
    position = newline + 1;
  }
  return position;
}

class Reader {
  constructor(context, unlockSession = null, syncState = null) {
    this.context = context;
    this.unlockSession = unlockSession;
    this.syncState = syncState;
    const saved = context.globalState.get(KEY, {});
    this.state = {
      lastFile: typeof saved.lastFile === 'string' ? saved.lastFile : null,
      files: saved.files && typeof saved.files === 'object' ? saved.files : {},
      fontSize: Number.isFinite(saved.fontSize) ? Math.min(32, Math.max(10, saved.fontSize)) : 13,
      fontFamily: typeof saved.fontFamily === 'string' && saved.fontFamily.trim() ? saved.fontFamily : DEFAULT_FONT
    };
    this.view = null;
    this.index = null;
    this.page = 0;
    this.queue = Promise.resolve();
    this.searchSession = null;
    this.contentHidden = false;
    this.webviewReady = false;
    this.webviewInitialized = false;
    this.pendingPanel = null;
    this.returnPosition = null;
    this.renderVersion = 0;
    this.installedFonts = [];
    this.fontScan = null;
    this.fileWatcher = null;
    this.fileChangeWarned = false;
    this.sharedState = null;
    this.syncFailed = false;
    this.pendingFileOpen = null;
    this.pendingOpenRequest = null;
    this.focusGeneration = 0;
    this.chapterSession = null;
    this.panelMode = null;
  }

  resolveWebviewView(view) {
    this.view = view;
    this.webviewReady = false;
    this.webviewInitialized = false;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')] };
    const css = view.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'reader.css'));
    const script = view.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'reader.js'));
    const csp = view.webview.cspSource;
    view.webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${csp}; script-src ${csp};"><link rel="stylesheet" href="${css}"></head><body><main id="app"></main><script src="${script}"></script></body></html>`;
    view.webview.onDidReceiveMessage(message => this.enqueue(() => this.receive(message)), null, this.context.subscriptions);
    view.onDidChangeVisibility(() => {
      if (!view.visible) {
        this.contentHidden = true;
        this.send({ type: 'hideContent' });
      } else {
        this.send({ type: 'refreshFakeLogs' });
        if (this.index) this.enqueue(() => this.checkFileChanged(this.state.lastFile, this.index));
      }
    });
    view.onDidDispose(() => {
      if (this.view === view) {
        this.view = null;
        this.searchSession = null;
        this.cancelChapters();
        this.contentHidden = true;
        this.webviewReady = false;
        this.webviewInitialized = false;
        this.stopWatchingFile();
      }
    });
  }

  dispose() {
    this.cancelChapters();
    this.stopWatchingFile();
  }

  stopWatchingFile() {
    if (this.fileWatcher) this.fileWatcher.dispose();
    this.fileWatcher = null;
  }

  watchFile(file, index) {
    this.stopWatchingFile();
    this.fileChangeWarned = false;
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.dirname(file)), '*')
    );
    const target = path.resolve(file);
    const onChange = uri => {
      const actual = path.resolve(uri.fsPath);
      if (process.platform === 'win32' ? actual.toLowerCase() !== target.toLowerCase() : actual !== target) return;
      this.enqueue(() => this.checkFileChanged(file, index));
    };
    watcher.onDidChange(onChange);
    watcher.onDidCreate(onChange);
    watcher.onDidDelete(onChange);
    this.fileWatcher = watcher;
  }

  async checkFileChanged(file, index) {
    if (this.state.lastFile !== file || this.index !== index || this.fileChangeWarned) return;
    let changed;
    try {
      const stat = await fs.stat(file);
      changed = !stat.isFile() || stat.mtimeMs !== index.mtimeMs || (!index.access && stat.size !== index.size);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      changed = true;
    }
    if (changed && this.state.lastFile === file && this.index === index && !this.fileChangeWarned) {
      this.fileChangeWarned = true;
      vscode.window.showWarningMessage(vscode.l10n.t('LogVeil: The current file changed or is unavailable. Reopen it to refresh.'));
    }
  }

  toggleContent() {
    if (!this.index || !this.view || !this.webviewReady) {
      vscode.window.showInformationMessage(vscode.l10n.t('Open a file first.'));
      return;
    }
    if (!this.view.visible) {
      vscode.window.showInformationMessage(vscode.l10n.t('LogVeil: Open the Log panel before toggling content.'));
      return;
    }
    this.send({ type: 'toggleContent' });
  }

  reportError(error) {
    console.error('LogVeil:', error);
    const knownErrors = {
      'Not a regular file': vscode.l10n.t('Not a regular file'),
      'File changed while indexing': vscode.l10n.t('File changed while indexing'),
      'File changed; reopen it to refresh': vscode.l10n.t('File changed; reopen it to refresh'),
      'File changed while reading': vscode.l10n.t('File changed while reading'),
      'File changed while encrypting': vscode.l10n.t('File changed while encrypting'),
      'File is too large to encrypt': vscode.l10n.t('File is too large to encrypt'),
      'Unable to write encrypted file': vscode.l10n.t('Unable to write encrypted file'),
      'Invalid encrypted file': vscode.l10n.t('Invalid encrypted file'),
      'Invalid or changed encrypted file': vscode.l10n.t('Invalid or changed encrypted file'),
      'Incorrect password or damaged encrypted file': vscode.l10n.t('Incorrect password or damaged encrypted file'),
      'Chapter matching timed out': vscode.l10n.t('Section matching timed out. Use a simpler regular expression.'),
      'Chapter line exceeds 65536 characters': vscode.l10n.t('A line exceeds 65,536 characters; section matching stopped.')
    };
    if (error.message === 'Invalid utf-8 encoding' || error.message === 'Invalid gb18030 encoding') {
      knownErrors[error.message] = vscode.l10n.t('Invalid file encoding: {0}', error.message.includes('utf-8') ? 'UTF-8' : 'GB18030');
    }
    if (error.message === 'Reader state synchronization failed') {
      const reason = String(error.cause && (error.cause.message || error.cause) || error.message);
      const detail = vscode.l10n.t('Reader state synchronization failed: {0}. Recent changes may not have been saved.', reason);
      const retry = vscode.l10n.t('Retry');
      vscode.window.showErrorMessage(vscode.l10n.t('LogVeil: {0}', detail), retry).then(selection => {
        if (selection === retry && this.syncFailed) this.enqueue(() => this.retrySynchronization());
      });
    } else {
      const detail = knownErrors[error.message] || String(error.message || error);
      vscode.window.showErrorMessage(vscode.l10n.t('LogVeil: {0}', detail));
    }
    this.send({ type: 'busy', busy: false });
    this.send({ type: 'pageBoundary' });
  }

  enqueue(action) {
    this.queue = this.queue.then(action).catch(error => this.reportError(error));
    return this.queue;
  }

  send(message) {
    if (this.view) this.view.webview.postMessage(message);
  }

  fileState(file = this.state.lastFile) {
    if (!this.state.files[file]) this.state.files[file] = { offset: 0, position: 0, bookmarks: [] };
    return this.state.files[file];
  }

  async save() {
    if (this.syncState) return;
    await this.context.globalState.update(KEY, this.state);
  }

  loadSharedState(shared, keepFile = true) {
    const files = {};
    for (const [file, value] of Object.entries(shared.files)) {
      const records = {};
      for (const [encoding, record] of Object.entries(value.encodings)) {
        records[encoding] = { ...record, bookmarks: record.bookmarks.map(bookmark => ({ ...bookmark })) };
      }
      const encoding = file === this.state.lastFile && this.index ? this.index.encoding : value.activeEncoding;
      files[file] = { ...(records[encoding] || { offset: 0, position: 0, bookmarks: [] }),
        encoding, encodingMode: value.encodingMode, chapterRule: value.chapterRule, encodings: records };
    }
    this.sharedState = shared;
    this.state.files = files;
    this.state.fontSize = shared.fontSize;
    this.state.fontFamily = shared.fontFamily;
    if (!keepFile) this.state.lastFile = shared.lastFile;
  }

  async syncOperation(operation) {
    if (!this.syncState) return null;
    try {
      if (this.syncFailed) throw new Error('Reader synchronization is unavailable');
      const result = await this.syncState.update(operation);
      this.sharedState = result.state;
      return result.state;
    } catch (error) {
      return this.failSynchronization(error);
    }
  }

  failSynchronization(error) {
    console.error('LogVeil: reader state synchronization failed', error);
    this.syncFailed = true;
    this.send({ type: 'synchronizing', busy: true });
    const failure = new Error('Reader state synchronization failed');
    failure.cause = error;
    throw failure;
  }

  async readShared() {
    try {
      return await this.syncState.read();
    } catch (error) {
      return this.failSynchronization(error);
    }
  }

  async synchronize(generation = this.focusGeneration, opening = false) {
    if (!this.syncState) return;
    this.send({ type: 'synchronizing', busy: true });
    try {
      const recovering = this.syncFailed;
      if (recovering) {
        try {
          await this.syncState.recover();
          if (this.pendingFileOpen && this.pendingFileOpen.needsOpen) {
            this.pendingFileOpen.needsOpen = false;
            await this.syncState.update({ type: 'open', file: this.pendingFileOpen.file });
          }
        } catch (error) {
          this.failSynchronization(error);
        }
      }
      const file = this.index ? this.state.lastFile : null;
      const oldMode = file && this.fileState(file).encodingMode;
      const oldRule = file && JSON.stringify(this.fileState(file).chapterRule || { mode: 'chapter' });
      const oldEncoding = this.index && this.index.encoding;
      const oldSize = this.state.fontSize;
      const oldFamily = this.state.fontFamily;
      const result = await this.readShared();
      this.loadSharedState(result.state, !!file);
      this.syncFailed = false;
      if (this.webviewInitialized && (recovering || oldSize !== this.state.fontSize || oldFamily !== this.state.fontFamily)) {
        this.send({ type: 'font', fontSize: this.state.fontSize, fontFamily: this.state.fontFamily, fontOptions: this.fontOptions() });
      }
      if (!file || !this.webviewReady) return;
      const sharedFile = result.state.files[file];
      if (!sharedFile) return;
      const currentIndex = this.index;
      if (opening) {
        await this.checkFileChanged(file, currentIndex);
        if (this.fileChangeWarned) {
          this.pendingFileOpen = null;
          return;
        }
      }
      try {
        if (this.pendingFileOpen) {
          const pending = this.pendingFileOpen;
          await this.openFile(pending.file, pending.reveal, undefined, true);
          this.pendingFileOpen = null;
        } else if (oldMode !== sharedFile.encodingMode || oldEncoding !== sharedFile.activeEncoding) {
          await this.openFile(file, false, sharedFile.encodingMode, true);
        } else {
          const saved = this.fileState(file);
          await this.showPage(pageForOffset(this.index.offsets, Number(saved.offset) || 0), saved, false, false);
          this.sendBookmarks();
          this.sendEncodingState();
          if (this.panelMode === 'chapters' && oldRule !== JSON.stringify(saved.chapterRule || { mode: 'chapter' })) {
            this.showChapters();
          }
        }
      } catch (error) {
        if (!opening || (error.code !== 'ENOENT' && ![
          'File changed; reopen it to refresh',
          'File changed while reading',
          'Invalid or changed encrypted file'
        ].includes(error.message))) throw error;
        await this.checkFileChanged(file, currentIndex);
        if (!this.fileChangeWarned) throw error;
        this.pendingFileOpen = null;
      }
    } finally {
      if (!this.syncFailed && generation === this.focusGeneration) this.send({ type: 'synchronizing', busy: false });
    }
  }

  async retrySynchronization(generation = this.focusGeneration) {
    if (this.webviewReady && !this.webviewInitialized) await this.receive({ type: 'ready' });
    else await this.synchronize(generation, !!this.pendingOpenRequest);
    if (this.pendingOpenRequest) {
      const request = this.pendingOpenRequest;
      this.pendingOpenRequest = null;
      await this.openFile(request.file, request.reveal, request.requestedMode);
    }
  }

  async openDialog() {
    const selected = await vscode.window.showOpenDialog({
      canSelectMany: false,
      canSelectFiles: true,
      canSelectFolders: false,
      filters: { 'Text / Log': ['txt', 'log', 'plog'], 'All files': ['*'] },
      openLabel: vscode.l10n.t('Open file')
    });
    if (!selected || !selected[0]) return;
    await this.openFile(selected[0].fsPath);
  }

  async encryptCurrentFile() {
    if (!this.index || !this.state.lastFile) {
      vscode.window.showInformationMessage(vscode.l10n.t('Open a file first.'));
      return;
    }
    if (this.index.access) {
      vscode.window.showInformationMessage(vscode.l10n.t('This log is already encrypted.'));
      return;
    }
    const file = this.state.lastFile;
    const password = await vscode.window.showInputBox({
      title: vscode.l10n.t('Set a password for the encrypted log'),
      prompt: vscode.l10n.t('The original file will be kept. The password cannot be recovered.'),
      password: true,
      ignoreFocusOut: true,
      validateInput: value => value.length >= 8 ? null : vscode.l10n.t('Use at least 8 characters.')
    });
    if (password === undefined) return;
    if (password.length < 8) {
      vscode.window.showErrorMessage(vscode.l10n.t('Use at least 8 characters.'));
      return;
    }
    const confirmation = await vscode.window.showInputBox({
      title: vscode.l10n.t('Confirm the password'),
      password: true,
      ignoreFocusOut: true,
      validateInput: value => value === password ? null : vscode.l10n.t('Passwords do not match.')
    });
    if (confirmation === undefined) return;
    if (confirmation !== password) {
      vscode.window.showErrorMessage(vscode.l10n.t('Passwords do not match.'));
      return;
    }
    this.send({ type: 'busy', busy: true, phase: 'encrypt' });
    try {
      await readPage(file, this.index, this.page);
      const encrypted = await createEncryptedFile(file, password);
      vscode.window.showInformationMessage(vscode.l10n.t('Encrypted log created: {0}. The original file was kept.', encrypted.path));
    } finally {
      this.send({ type: 'busy', busy: false });
    }
  }

  async openFile(file, reveal = true, requestedMode, passive = false) {
    this.send({ type: 'busy', busy: true });
    try {
      if (this.syncState && !passive) {
        this.pendingOpenRequest = null;
        try {
          await this.synchronize(this.focusGeneration, true);
        } catch (error) {
          if (this.syncFailed) this.pendingOpenRequest = { file, reveal, requestedMode };
          throw error;
        }
      }
      let access = this.state.lastFile === file && this.index && this.index.access;
      let newlyUnlocked = false;
      if (await isEncryptedFile(file)) {
        if (!access && this.unlockSession) {
          try {
            access = await this.unlockSession.get(file);
          } catch (error) {
            console.error('LogVeil: unable to read session unlock key', error);
            vscode.window.showWarningMessage(vscode.l10n.t('LogVeil: Unable to use the shared unlock session. Enter the password.'));
          }
        }
        if (access) {
          try {
            const verified = await openEncryptedFile(file, access);
            await verified.close();
          } catch (error) {
            if (!['Invalid encrypted file', 'Invalid or changed encrypted file', 'Incorrect password or damaged encrypted file'].includes(error.message)) throw error;
            vscode.window.showWarningMessage(vscode.l10n.t('LogVeil: The saved unlock key is no longer valid. Enter the password.'));
            access = null;
          }
        }
        if (!access) {
          const password = await vscode.window.showInputBox({
            title: vscode.l10n.t('Enter the encrypted log password'),
            password: true,
            ignoreFocusOut: true
          });
          if (password === undefined) return;
          access = await unlockEncryptedFile(file, password);
          newlyUnlocked = true;
        }
      } else {
        access = null;
      }
      const previous = this.state.files[file];
      const mode = requestedMode || (previous && previous.encodingMode) || 'auto';
      const index = await indexFile(file, mode, access);
      const previousEncoding = previous && (previous.encoding || 'utf-8');
      const records = { ...((previous && previous.encodings) || {}) };
      if (previous) {
        records[previousEncoding] = {
          offset: previous.offset, position: previous.position,
          scrollTop: previous.scrollTop, bookmarks: previous.bookmarks || []
        };
      }
      const saved = { ...(records[index.encoding] || { offset: 0, position: 0, bookmarks: [] }) };
      const page = pageForOffset(index.offsets, Number(saved.offset) || 0);
      const text = await readPage(file, index, page);
      saved.encoding = index.encoding;
      saved.encodingMode = mode;
      saved.chapterRule = previous && previous.chapterRule;
      saved.encodings = records;
      this.state.files[file] = saved;
      this.state.lastFile = file;
      this.index = index;
      this.page = page;
      saved.offset = index.offsets[page];
      saved.position = positionForText(saved, text, this.state.fontSize);
      delete saved.scrollTop;
      this.searchSession = null;
      this.cancelChapters();
      this.returnPosition = null;
      this.watchFile(file, index);
      await this.checkFileChanged(file, index);
      if (newlyUnlocked && this.unlockSession) {
        try {
          await this.unlockSession.set(file, access);
        } catch (error) {
          console.error('LogVeil: unable to share session unlock key', error);
          vscode.window.showWarningMessage(vscode.l10n.t('LogVeil: Unable to share the unlock key with other windows.'));
        }
      }
      if (this.syncState && !passive) {
        this.pendingFileOpen = { file, reveal, needsOpen: !requestedMode };
        const sharedFile = this.sharedState && this.sharedState.files[file];
        if (requestedMode || !sharedFile || sharedFile.activeEncoding !== index.encoding) {
          await this.syncOperation({ type: 'encoding', file, mode, encoding: index.encoding });
        }
        this.pendingFileOpen.needsOpen = false;
        if (!requestedMode) await this.syncOperation({ type: 'open', file });
      } else {
        await this.save();
      }
      this.render(text, saved, false, reveal, !reveal);
      this.send({ type: 'searchReset' });
      this.send({ type: 'returnAvailable', available: false });
      this.sendBookmarks();
      if (this.panelMode === 'chapters') this.showChapters();
      if (!passive) this.pendingFileOpen = null;
    } finally {
      this.send({ type: 'busy', busy: false });
      this.sendEncodingState();
    }
  }

  async showPage(page, position = { position: 0 }, scrollToEnd = false, reveal = false, active = false) {
    if (!this.index || page < 0 || page >= this.index.offsets.length) return;
    const text = await readPage(this.state.lastFile, this.index, page);
    this.page = page;
    const saved = this.fileState();
    saved.offset = this.index.offsets[page];
    saved.position = positionForText(position, text, this.state.fontSize);
    delete saved.scrollTop;
    await this.save();
    this.render(text, saved, scrollToEnd, reveal, false, active);
  }

  render(text, saved, scrollToEnd = false, reveal = false, hidden = false, active = false) {
    this.textLength = text.length;
    this.send({
      type: 'render', text, position: saved.position, scrollToEnd, reveal, hidden,
      active,
      version: ++this.renderVersion,
      path: this.state.lastFile,
      page: this.page,
      offset: this.index.offsets[this.page],
      pageCount: this.index.offsets.length
    });
  }

  fontOptions() {
    return {
      sizes: [...new Set([...FONT_SIZES, this.state.fontSize])].sort((a, b) => a - b),
      families: commonFontFamilies(this.installedFonts, this.state.fontFamily)
    };
  }

  async showFontSettings() {
    this.showPanel('fontSettings');
    if (this.fontScan) return this.fontScan;
    if (process.platform !== 'win32' || (vscode.env && vscode.env.remoteName)) {
      vscode.window.showInformationMessage(vscode.l10n.t('Local font scanning is only available in a local Windows extension host.'));
      return;
    }
    this.fontScan = scanWindowsFonts().then(fonts => {
      this.installedFonts = fonts;
      this.send({ type: 'fontOptions', fontSize: this.state.fontSize, fontFamily: this.state.fontFamily, fontOptions: this.fontOptions() });
    }).catch(error => {
      console.error('LogVeil: font scan failed', error);
      vscode.window.showErrorMessage(vscode.l10n.t('LogVeil: Unable to scan local fonts. Built-in fonts are still available.'));
      this.fontScan = null;
    });
    return this.fontScan;
  }

  sendEncodingState() {
    const file = this.index ? this.state.lastFile : null;
    this.send({
      type: 'encodingState',
      file,
      mode: file ? this.fileState(file).encodingMode : 'auto',
      encoding: file ? this.index.encoding : null
    });
  }

  async jumpTo(page, position, snapshot) {
    const saved = this.fileState();
    if (snapshot !== undefined && (!snapshot || snapshot.file !== this.state.lastFile ||
      snapshot.offset !== this.index.offsets[this.page] || snapshot.version !== this.renderVersion ||
      !Number.isInteger(snapshot.position) || snapshot.position < 0 || snapshot.position > this.textLength)) return;
    const origin = this.returnPosition || {
      file: this.state.lastFile, offset: saved.offset, position: snapshot ? snapshot.position : saved.position
    };
    await this.showPage(page, position, false, true, true);
    this.returnPosition = origin;
    this.send({ type: 'returnAvailable', available: true });
  }

  async returnToOrigin() {
    const origin = this.returnPosition;
    if (!origin || origin.file !== this.state.lastFile || !this.index) return;
    await this.showPage(pageForOffset(this.index.offsets, origin.offset), origin, false, true, true);
    this.returnPosition = null;
    this.send({ type: 'returnAvailable', available: false });
  }

  addBookmark() {
    if (!this.index || !this.view) {
      vscode.window.showInformationMessage(vscode.l10n.t('Open a file first.'));
      return;
    }
    this.send({ type: 'captureBookmark' });
  }

  showBookmarks() {
    this.sendBookmarks();
    this.showPanel('bookmarks');
  }

  showPanel(mode) {
    if (mode !== 'chapters') this.cancelChapters();
    this.panelMode = mode;
    if (!this.webviewReady) this.pendingPanel = mode;
    else this.send({ type: 'panel', mode });
  }

  cancelChapters() {
    const session = this.chapterSession;
    this.chapterSession = null;
    if (session && session.scan) session.scan.cancel();
  }

  showChapters() {
    this.showPanel('chapters');
    this.cancelChapters();
    const file = this.index ? this.state.lastFile : null;
    const rule = file && this.fileState(file).chapterRule || { mode: 'chapter' };
    this.send({ type: 'chapterState', file, rule });
    if (!file) {
      this.send({ type: 'chapterNoFile' });
      return;
    }
    const session = { file, index: this.index, results: [], scan: null };
    this.chapterSession = session;
    try {
      session.scan = scanChapters(file, session.index, rule, items => {
        if (this.chapterSession !== session) return;
        const results = items.map((item, index) => ({ ...item, id: session.results.length + index }));
        session.results.push(...results);
        this.send({ type: 'chapterResults', items: results });
      });
      session.scan.promise.then(truncated => {
        if (this.chapterSession === session) this.send({ type: 'chapterDone', count: session.results.length, truncated });
      }).catch(error => {
        if (this.chapterSession !== session) return;
        this.reportError(error);
        this.send({ type: 'chapterError' });
      });
    } catch (error) {
      this.reportError(error);
      this.send({ type: 'chapterError' });
    }
  }

  sendBookmarks() {
    const file = this.state.lastFile;
    const bookmarks = this.index ? this.fileState(file).bookmarks.map((bookmark, id) => ({
      id: this.syncState ? bookmark.id : id, number: id + 1
    })) : [];
    this.send({ type: 'bookmarks', file, bookmarks });
  }

  async bookmarkPreview(id, file, request) {
    if (!this.index || file !== this.state.lastFile) return;
    const bookmark = this.syncState ? this.fileState().bookmarks.find(item => item.id === id) : this.fileState().bookmarks[id];
    if (!bookmark) return;
    const index = this.index;
    const page = pageForOffset(index.offsets, bookmark.offset);
    const text = await readPage(file, index, page);
    const position = positionForText(bookmark, text, this.state.fontSize);
    const preview = [];
    for (let next = page; preview.length < 50 && next < index.offsets.length; next++) {
      const current = next === page ? text.slice(position) : await readPage(file, index, next);
      for (const character of current) {
        preview.push(character);
        if (preview.length === 50) break;
      }
    }
    if (this.state.lastFile === file && this.index === index && this.fileState().bookmarks.includes(bookmark)) {
      this.send({ type: 'bookmarkPreview', id, request, text: preview.slice(0, 50).join('') });
    }
  }

  startSearch(query, id) {
    this.searchSession = null;
    if (!this.index || !this.state.lastFile) {
      this.send({ type: 'searchNoFile', id });
      return;
    }
    if (!query) {
      this.send({ type: 'searchReset', id });
      return;
    }
    const session = { id, file: this.state.lastFile, index: this.index, results: [], fetching: false };
    this.searchSession = session;
    session.iterator = searchFile(session.file, session.index, query, () => this.searchSession !== session);
    return this.loadSearchBatch(session);
  }

  async loadSearchBatch(session) {
    if (session.fetching || this.searchSession !== session) return;
    session.fetching = true;
    try {
      const items = [];
      let done = false;
      while (items.length < 100 && !done && this.searchSession === session) {
        const next = await session.iterator.next();
        done = !!next.done;
        if (!done) {
          const item = { ...next.value, id: session.results.length };
          session.results.push(item);
          items.push(item);
        }
      }
      if (this.searchSession === session) this.send({ type: 'searchResults', id: session.id, items, done });
    } catch (error) {
      if (this.searchSession === session) {
        this.reportError(error);
        this.send({ type: 'searchError', id: session.id });
      }
    } finally {
      session.fetching = false;
    }
  }

  async receive(message) {
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'ready') {
      this.webviewReady = true;
      if (this.syncState) await this.synchronize(this.focusGeneration, !!this.pendingOpenRequest);
      this.send({ type: 'init', labels: labels(), fontSize: this.state.fontSize, fontFamily: this.state.fontFamily, fontOptions: this.fontOptions() });
      this.webviewInitialized = true;
      this.sendEncodingState();
      if (this.state.lastFile && !this.pendingOpenRequest) await this.openFile(this.state.lastFile, !this.contentHidden, undefined, !!this.syncState);
      else this.sendBookmarks();
      if (this.pendingPanel) {
        this.send({ type: 'panel', mode: this.pendingPanel });
        this.pendingPanel = null;
      }
    } else if (message.type === 'visibility' && typeof message.hidden === 'boolean') {
      this.contentHidden = message.hidden;
    } else if (message.type === 'closePanel') {
      this.panelMode = null;
      this.cancelChapters();
    } else if (message.type === 'addBookmark') {
      this.addBookmark();
    } else if (message.type === 'chapterRule' && this.index && message.file === this.state.lastFile) {
      try {
        chapterPattern(message.rule);
      } catch (error) {
        this.send({ type: 'chapterInvalid' });
        return;
      }
      const rule = ['custom', 'customText'].includes(message.rule.mode)
        ? { mode: message.rule.mode, pattern: message.rule.pattern } : { mode: message.rule.mode };
      if (this.syncState) await this.syncOperation({ type: 'chapterRule', file: message.file, rule });
      this.fileState().chapterRule = rule;
      if (!this.syncState) await this.save();
      this.showChapters();
    } else if (message.type === 'gotoChapter' && this.chapterSession &&
      message.file === this.state.lastFile && message.file === this.chapterSession.file &&
      this.index === this.chapterSession.index && Number.isInteger(message.id)) {
      const item = this.chapterSession.results[message.id];
      if (item) await this.jumpTo(item.page, { position: item.position }, message.origin);
    } else if (message.type === 'open') {
      await this.openDialog();
    } else if (message.type === 'page' && Number.isInteger(message.delta) && Math.abs(message.delta) === 1) {
      const next = this.page + message.delta;
      if (!this.index || message.file !== this.state.lastFile || message.offset !== this.index.offsets[this.page] ||
        (this.syncState && message.version !== this.renderVersion) ||
        next < 0 || next >= this.index.offsets.length) {
        this.send({ type: 'pageBoundary' });
      } else {
        await this.showPage(next, { position: 0 }, message.delta === -1, false, true);
      }
    } else if (message.type === 'position' && this.index && Number.isInteger(message.position) &&
      message.position >= 0 && message.position <= this.textLength) {
      const saved = this.fileState();
      if (message.file !== this.state.lastFile || message.offset !== saved.offset ||
        ((this.syncState || message.version !== undefined) && message.version !== this.renderVersion)) return;
      saved.position = message.position;
      delete saved.scrollTop;
      if (this.syncState) await this.syncOperation({
        type: 'position', file: message.file, encoding: this.index.encoding, offset: message.offset, position: message.position
      });
      else await this.save();
    } else if (message.type === 'bookmark' && this.index && message.file === this.state.lastFile &&
      message.offset === this.index.offsets[this.page] && Number.isInteger(message.position) &&
      ((!this.syncState && message.version === undefined) || message.version === this.renderVersion) &&
      message.position >= 0 && message.position <= this.textLength) {
      const saved = this.fileState();
      const bookmark = { id: crypto.randomUUID(), offset: saved.offset, position: message.position };
      let added;
      if (this.syncState) {
        const shared = await this.syncOperation({ type: 'bookmarkAdd', file: message.file,
          encoding: this.index.encoding, ...bookmark });
        saved.bookmarks = shared.files[message.file].encodings[this.index.encoding].bookmarks;
        added = saved.bookmarks.some(item => item.id === bookmark.id);
      } else {
        added = !saved.bookmarks.some(item => item.offset === saved.offset && item.position === message.position);
        if (added) {
          saved.bookmarks.push(bookmark);
          await this.save();
        }
      }
      if (added) {
        this.sendBookmarks();
        vscode.window.showInformationMessage(vscode.l10n.t('Bookmark added.'));
      } else {
        this.sendBookmarks();
        vscode.window.showInformationMessage(vscode.l10n.t('Bookmark already exists.'));
      }
    } else if ((message.type === 'gotoBookmark' || message.type === 'removeBookmark' || message.type === 'bookmarkPreview') &&
      (this.syncState ? typeof message.id === 'string' : Number.isInteger(message.id)) &&
      message.file === this.state.lastFile && this.index) {
      const bookmark = this.syncState ? this.fileState().bookmarks.find(item => item.id === message.id) : this.fileState().bookmarks[message.id];
      if (!bookmark) return;
      if (message.type === 'gotoBookmark') {
        await this.jumpTo(pageForOffset(this.index.offsets, bookmark.offset), bookmark, message.origin);
      } else if (message.type === 'removeBookmark') {
        if (this.syncState) {
          const shared = await this.syncOperation({ type: 'bookmarkRemove', file: message.file,
            encoding: this.index.encoding, id: message.id });
          this.fileState().bookmarks = shared.files[message.file].encodings[this.index.encoding].bookmarks;
        } else {
          this.fileState().bookmarks.splice(message.id, 1);
          await this.save();
        }
        this.sendBookmarks();
      } else if (Number.isInteger(message.request)) {
        await this.bookmarkPreview(message.id, message.file, message.request);
      }
    } else if (message.type === 'search' && typeof message.query === 'string' && Number.isInteger(message.id)) {
      this.startSearch(message.query, message.id);
    } else if (message.type === 'searchCancel') {
      this.searchSession = null;
    } else if (message.type === 'searchMore' && this.searchSession && message.id === this.searchSession.id) {
      this.loadSearchBatch(this.searchSession);
    } else if (message.type === 'gotoSearch' && this.searchSession && message.searchId === this.searchSession.id &&
      Number.isInteger(message.id)) {
      const result = this.searchSession.results[message.id];
      if (result && this.state.lastFile === this.searchSession.file && this.index === this.searchSession.index) {
        await this.jumpTo(result.page, { position: result.position }, message.origin);
      }
    } else if (message.type === 'returnToOrigin') {
      if (!this.syncState || (message.file === this.state.lastFile && message.version === this.renderVersion)) {
        await this.returnToOrigin();
      }
    } else if (message.type === 'encoding') {
      if (this.index && message.file === this.state.lastFile && ENCODING_MODES.includes(message.mode)) {
        await this.openFile(message.file, true, message.mode);
      } else {
        this.sendEncodingState();
      }
    } else if (message.type === 'fontSize' && FONT_SIZES.includes(message.size)) {
      this.state.fontSize = message.size;
      if (this.syncState) await this.syncOperation({ type: 'fontSize', value: message.size });
      else await this.save();
      this.send({ type: 'font', fontSize: this.state.fontSize, fontFamily: this.state.fontFamily, fontOptions: this.fontOptions() });
    } else if (message.type === 'fontFamily' && this.fontOptions().families.includes(message.family)) {
      this.state.fontFamily = message.family;
      if (this.syncState) await this.syncOperation({ type: 'fontFamily', value: message.family });
      else await this.save();
      this.send({ type: 'font', fontSize: this.state.fontSize, fontFamily: this.state.fontFamily, fontOptions: this.fontOptions() });
    } else if (message.type === 'viewportTooSmall') {
      vscode.window.showWarningMessage(vscode.l10n.t('LogVeil: Enlarge the panel to display the text.'));
    }
  }
}

async function activate(context) {
  let unlockSession = null;
  if (process.platform === 'win32' && !vscode.env.remoteName) {
    try {
      unlockSession = new UnlockSession(context.secrets, context.globalStorageUri.fsPath);
      await unlockSession.start();
      context.subscriptions.push(unlockSession);
    } catch (error) {
      if (unlockSession) unlockSession.dispose();
      unlockSession = null;
      console.error('LogVeil: unlock session unavailable', error);
      vscode.window.showWarningMessage(vscode.l10n.t('LogVeil: Shared unlock is unavailable; each window requires a password.'));
    }
  }
  let syncState = null;
  if (!vscode.env.remoteName) {
    syncState = new SyncState(context.secrets, context.globalStorageUri.fsPath, context.globalState.get(KEY, {}));
    context.subscriptions.push(syncState);
  }
  const reader = new Reader(context, unlockSession, syncState);
  context.subscriptions.push(
    reader,
    vscode.window.onDidChangeWindowState(state => {
      if (state.focused && syncState) {
        const generation = ++reader.focusGeneration;
        reader.send({ type: 'synchronizing', busy: true });
        reader.enqueue(() => reader.retrySynchronization(generation));
      }
    }),
    vscode.window.registerWebviewViewProvider('personalLogReader.reader', reader),
    vscode.commands.registerCommand('personalLogReader.show', () => vscode.commands.executeCommand('personalLogReader.reader.focus')),
    vscode.commands.registerCommand('personalLogReader.toggleContent', () => reader.toggleContent()),
    vscode.commands.registerCommand('personalLogReader.open', async () => {
      await vscode.commands.executeCommand('personalLogReader.reader.focus');
      await reader.enqueue(() => reader.openDialog());
    }),
    vscode.commands.registerCommand('personalLogReader.encrypt', () => reader.enqueue(() => reader.encryptCurrentFile())),
    vscode.commands.registerCommand('personalLogReader.addBookmark', () => reader.addBookmark()),
    vscode.commands.registerCommand('personalLogReader.bookmarks', async () => {
      await vscode.commands.executeCommand('personalLogReader.reader.focus');
      reader.showBookmarks();
    }),
    vscode.commands.registerCommand('personalLogReader.chapters', async () => {
      await vscode.commands.executeCommand('personalLogReader.reader.focus');
      reader.showChapters();
    }),
    vscode.commands.registerCommand('personalLogReader.search', async () => {
      await vscode.commands.executeCommand('personalLogReader.reader.focus');
      reader.showPanel('search');
    }),
    ...['personalLogReader.encoding', 'personalLogReader.fontSettings', 'personalLogReader.fontSize', 'personalLogReader.fontFamily'].map(command =>
      vscode.commands.registerCommand(command, async () => {
        await vscode.commands.executeCommand('personalLogReader.reader.focus');
        await reader.showFontSettings();
      }))
  );
}

module.exports = { activate, Reader };
