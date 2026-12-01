'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const AUTH = 'personalLogReader.state.authentication';
const FORMAT = 1;
const MAX_MESSAGE = 4 * 1024 * 1024;

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function signature(token, value) {
  return crypto.createHmac('sha256', Buffer.from(token, 'hex')).update(value).digest('hex');
}

function validSignature(token, value, actual) {
  if (typeof actual !== 'string' || !/^[a-f0-9]{64}$/.test(actual)) return false;
  return crypto.timingSafeEqual(Buffer.from(signature(token, value), 'hex'), Buffer.from(actual, 'hex'));
}

function normalize(saved) {
  const result = {
    lastFile: typeof saved.lastFile === 'string' ? saved.lastFile : null,
    fontSize: Number.isFinite(saved.fontSize) ? Math.min(32, Math.max(10, saved.fontSize)) : 13,
    fontFamily: typeof saved.fontFamily === 'string' && saved.fontFamily.trim() ? saved.fontFamily : 'Microsoft YaHei',
    files: {}
  };
  for (const [file, value] of Object.entries(saved.files || {})) {
    if (!value || typeof value !== 'object') continue;
    const records = { ...(value.encodings || {}) };
    if (value.offset !== undefined || value.position !== undefined || value.bookmarks) {
      records[value.encoding || 'utf-8'] = {
        offset: value.offset, position: value.position, scrollTop: value.scrollTop, bookmarks: value.bookmarks
      };
    }
    const encodings = {};
    for (const [encoding, record] of Object.entries(records)) {
      if (!record || typeof record !== 'object') continue;
      encodings[encoding] = {
        offset: Number.isSafeInteger(record.offset) && record.offset >= 0 ? record.offset : 0,
        ...(Number.isInteger(record.position) ? { position: Math.max(0, record.position) } : {}),
        ...(record.scrollTop !== undefined ? { scrollTop: record.scrollTop } : {}),
        bookmarks: Array.isArray(record.bookmarks) ? record.bookmarks.map(bookmark => ({
          ...bookmark, id: bookmark.id || crypto.randomUUID()
        })) : []
      };
    }
    result.files[file] = { encodingMode: value.encodingMode || 'auto', activeEncoding: value.encoding || 'utf-8',
      ...(value.chapterRule ? { chapterRule: value.chapterRule } : {}), encodings };
  }
  return result;
}

function apply(state, operation) {
  const { type, file, encoding } = operation;
  if (type === 'fontSize') {
    if (![12, 13, 14, 16, 18, 20, 24, 28, 32].includes(operation.value)) throw new Error('Invalid font size');
    state.fontSize = operation.value;
    return;
  }
  if (type === 'fontFamily') {
    if (typeof operation.value !== 'string' || !operation.value.trim()) throw new Error('Invalid font family');
    state.fontFamily = operation.value;
    return;
  }
  if (typeof file !== 'string' || !file) throw new Error('Invalid file');
  if (type === 'open') {
    state.lastFile = file;
    return;
  }
  if (!state.files[file]) state.files[file] = { encodingMode: 'auto', activeEncoding: 'utf-8', encodings: {} };
  const current = state.files[file];
  if (type === 'chapterRule') {
    const { chapterPattern } = require('./chapters');
    chapterPattern(operation.rule);
    current.chapterRule = operation.rule;
    return;
  }
  if (type === 'encoding') {
    if (!['auto', 'utf-8', 'gb18030'].includes(operation.mode)) throw new Error('Invalid encoding mode');
    if (!['utf-8', 'gb18030'].includes(encoding)) throw new Error('Invalid encoding');
    current.encodingMode = operation.mode;
    current.activeEncoding = encoding;
    return;
  }
  if (!['utf-8', 'gb18030'].includes(encoding)) throw new Error('Invalid encoding');
  if (!current.encodings[encoding]) current.encodings[encoding] = { offset: 0, position: 0, bookmarks: [] };
  const record = current.encodings[encoding];
  if (type === 'position' || type === 'bookmarkAdd') {
    if (!Number.isSafeInteger(operation.offset) || operation.offset < 0 ||
      !Number.isInteger(operation.position) || operation.position < 0) throw new Error('Invalid position');
    if (type === 'position') {
      record.offset = operation.offset;
      record.position = operation.position;
      delete record.scrollTop;
    } else if (!record.bookmarks.some(item => item.offset === operation.offset && item.position === operation.position)) {
      if (typeof operation.id !== 'string' || !operation.id) throw new Error('Invalid bookmark');
      record.bookmarks.push({ id: operation.id, offset: operation.offset, position: operation.position });
    }
  } else if (type === 'bookmarkRemove') {
    if (typeof operation.id !== 'string' || !operation.id) throw new Error('Invalid bookmark');
    record.bookmarks = record.bookmarks.filter(item => item.id !== operation.id);
  } else {
    throw new Error('Invalid state operation');
  }
}

class SyncState {
  constructor(secrets, storagePath, legacy) {
    this.secrets = secrets;
    this.storagePath = storagePath;
    this.legacy = legacy;
    this.identity = digest(process.platform === 'win32' ? storagePath.toLowerCase() : storagePath);
    this.address = process.platform === 'win32'
      ? `\\\\.\\pipe\\logveil-state-${this.identity.slice(0, 32)}`
      : { host: '127.0.0.1', port: 20000 + parseInt(this.identity.slice(0, 8), 16) % 40000, exclusive: true };
    this.server = null;
    this.token = null;
    this.data = null;
    this.starting = null;
    this.clientId = crypto.randomUUID();
    this.sequence = 0;
    this.pending = Promise.resolve();
    this.failedRequest = null;
    this.closed = false;
    this.peers = new Set();
  }

  async start() {
    if (this.closed) throw new Error('State synchronization is closed');
    if (this.server) return;
    if (this.starting) return this.starting;
    this.starting = this.listen();
    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  async listen() {
    const server = net.createServer(socket => this.handle(socket));
    const leader = await new Promise((resolve, reject) => {
      server.once('error', error => error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
      server.listen(this.address, () => resolve(true));
    });
    if (!leader) return;
    if (this.closed) {
      server.close();
      throw new Error('State synchronization is closed');
    }
    this.server = server;
    server.on('error', error => console.error('LogVeil: state server failed', error));
    server.on('close', () => { if (this.server === server) this.server = null; });
    server.unref();
    try {
      let token = await this.secrets.get(AUTH);
      if (!token) {
        token = crypto.randomBytes(32).toString('hex');
        await this.secrets.store(AUTH, token);
      }
      if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid state synchronization authentication');
      this.token = token;
      this.data = this.load();
    } catch (error) {
      this.server = null;
      server.close();
      throw error;
    }
  }

  load() {
    fs.mkdirSync(this.storagePath, { recursive: true, mode: 0o700 });
    const slots = [0, 1].map(number => {
      const file = path.join(this.storagePath, `reader-state-${number}.json`);
      let raw;
      try {
        raw = fs.readFileSync(file, 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
      const envelope = JSON.parse(raw);
      if (typeof envelope.payload !== 'string' || digest(envelope.payload) !== envelope.checksum) {
        throw new Error('Corrupt synchronized reader state');
      }
      const data = JSON.parse(envelope.payload);
      if (data.format !== FORMAT || !Number.isSafeInteger(data.revision) || !data.state || !data.clients) {
        throw new Error('Invalid synchronized reader state');
      }
      return data;
    }).filter(Boolean).sort((a, b) => b.revision - a.revision);
    if (slots.length) return slots[0];
    const initial = { format: FORMAT, revision: 0, state: normalize(this.legacy || {}), clients: {} };
    this.persist(initial);
    return initial;
  }

  persist(data) {
    const payload = JSON.stringify(data);
    const contents = JSON.stringify({ payload, checksum: digest(payload) });
    const target = path.join(this.storagePath, `reader-state-${data.revision % 2}.json`);
    const temporary = path.join(this.storagePath, `.reader-state-${crypto.randomUUID()}.tmp`);
    let fd;
    try {
      fd = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(fd, contents);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(temporary, target);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      try {
        fs.unlinkSync(temporary);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }

  handle(socket) {
    this.peers.add(socket);
    socket.once('close', () => this.peers.delete(socket));
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('error', error => console.error('LogVeil: state connection failed', error));
    let data = Buffer.alloc(0);
    socket.on('data', chunk => {
      data = Buffer.concat([data, chunk]);
      if (data.length > MAX_MESSAGE) return socket.destroy();
      if (data[data.length - 1] !== 10) return;
      socket.pause();
      const respond = async () => {
        if (this.starting) await this.starting;
        if (this.closed || socket.destroyed) return;
        const request = JSON.parse(data.toString('utf8'));
        if (request.identity !== this.identity || typeof request.payload !== 'string' ||
          !validSignature(this.token, `${request.identity}:${request.nonce}:${request.payload}`, request.mac)) {
          throw new Error('Invalid state synchronization authentication');
        }
        const body = JSON.parse(request.payload);
        let response;
        try {
          if (body.type === 'read') {
            response = { state: this.data.state, revision: this.data.revision };
          } else if (body.type === 'apply') {
            if (typeof body.client !== 'string' || !Number.isSafeInteger(body.sequence) || body.sequence < 1) {
              throw new Error('Invalid operation identity');
            }
            const previous = this.data.clients[body.client] || 0;
            if (body.sequence > previous + 1) throw new Error('State operation sequence is incomplete');
            if (body.sequence === previous + 1) {
              const next = JSON.parse(JSON.stringify(this.data));
              apply(next.state, body.operation);
              next.clients[body.client] = body.sequence;
              next.revision++;
              const output = JSON.stringify({ state: next.state, revision: next.revision });
              if (Buffer.byteLength(JSON.stringify({ payload: output, mac: '0'.repeat(64) }) + '\n') > MAX_MESSAGE) {
                throw new Error('Synchronized reader state is too large');
              }
              this.persist(next);
              this.data = next;
            }
            response = { state: this.data.state, revision: this.data.revision };
          } else {
            throw new Error('Invalid state request');
          }
        } catch (error) {
          response = { error: String(error.message || error) };
        }
        const payload = JSON.stringify(response);
        socket.end(JSON.stringify({ payload, mac: signature(this.token, `${request.nonce}:${payload}`) }) + '\n');
      };
      respond().catch(error => {
        console.error('LogVeil: state request failed', error);
        socket.destroy();
      });
    });
  }

  async request(body) {
    let lastError;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await this.start();
        const token = await this.secrets.get(AUTH);
        if (!token) {
          const error = new Error('State synchronization authentication is unavailable');
          error.code = 'AUTH_NOT_READY';
          throw error;
        }
        if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid state synchronization authentication');
        return await this.exchange(token, body);
      } catch (error) {
        lastError = error;
        if (!['ECONNREFUSED', 'ENOENT', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'AUTH_NOT_READY'].includes(error.code)) throw error;
        await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
    throw lastError;
  }

  exchange(token, body) {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.address);
      const nonce = crypto.randomBytes(32).toString('hex');
      const payload = JSON.stringify(body);
      let data = Buffer.alloc(0);
      socket.setTimeout(5000, () => {
        const error = new Error('State synchronization timed out');
        error.code = 'ETIMEDOUT';
        socket.destroy(error);
      });
      socket.once('connect', () => socket.write(JSON.stringify({
        identity: this.identity, nonce, payload, mac: signature(token, `${this.identity}:${nonce}:${payload}`)
      }) + '\n'));
      socket.on('data', chunk => {
        data = Buffer.concat([data, chunk]);
        if (data.length > MAX_MESSAGE) return socket.destroy(new Error('State response too large'));
        if (data[data.length - 1] !== 10) return;
        try {
          const response = JSON.parse(data.toString('utf8'));
          if (typeof response.payload !== 'string' || !validSignature(token, `${nonce}:${response.payload}`, response.mac)) {
            throw new Error('Invalid state synchronization response');
          }
          const value = JSON.parse(response.payload);
          if (value.error) throw new Error(value.error);
          socket.end();
          resolve(value);
        } catch (error) {
          socket.destroy();
          reject(error);
        }
      });
      socket.once('error', reject);
      socket.once('end', () => {
        if (!data.length || data[data.length - 1] !== 10) {
          const error = new Error('State synchronization connection closed');
          error.code = 'ECONNRESET';
          reject(error);
        }
      });
      socket.once('close', () => {
        if (!data.length || data[data.length - 1] !== 10) {
          const error = new Error('State synchronization connection closed');
          error.code = 'ECONNRESET';
          reject(error);
        }
      });
    });
  }

  read() {
    return this.pending.then(() => this.request({ type: 'read' }));
  }

  update(operation) {
    const result = this.pending.then(async () => {
      const request = { type: 'apply', client: this.clientId, sequence: ++this.sequence, operation };
      try {
        return await this.request(request);
      } catch (error) {
        this.failedRequest = request;
        throw error;
      }
    });
    this.pending = result;
    return result;
  }

  recover() {
    const result = this.pending.catch(async error => {
      if (!this.failedRequest) throw error;
      const response = await this.request(this.failedRequest);
      this.failedRequest = null;
      return response;
    });
    this.pending = result;
    return result;
  }

  dispose() {
    this.closed = true;
    for (const socket of this.peers) socket.destroy();
    if (this.server) this.server.close();
    this.server = null;
  }
}

module.exports = { SyncState, normalize, apply };
