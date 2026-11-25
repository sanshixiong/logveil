'use strict';

const fs = require('node:fs/promises');
const { openEncryptedFile } = require('./encrypted-file');

const PAGE_LINES = 200;
const PAGE_BYTES = 256 * 1024;
const BUFFER_BYTES = 64 * 1024;

async function scan(file, stat, encoding) {
  const decoder = new TextDecoder(encoding, { fatal: true });
  const offsets = [0];
  const buffer = Buffer.allocUnsafe(BUFFER_BYTES);
  let position = 0;
  let pending = Buffer.alloc(0);
  let lines = 0;
  while (position < stat.size) {
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, stat.size - position), position);
    if (!bytesRead) throw new Error('File changed while indexing');
    const chunk = buffer.subarray(0, bytesRead);
    try {
      decoder.decode(chunk, { stream: true });
    } catch {
      throw new Error(`Invalid ${encoding} encoding`);
    }
    const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    const start = position - pending.length;
    let i = 0;
    while (i < data.length) {
      const byte = data[i];
      let length = 1;
      if (encoding === 'utf-8' && byte >= 0xc0) {
        length = byte < 0xe0 ? 2 : byte < 0xf0 ? 3 : 4;
      } else if (encoding === 'gb18030' && byte >= 0x81 && byte <= 0xfe) {
        if (i + 1 >= data.length) break;
        length = data[i + 1] >= 0x30 && data[i + 1] <= 0x39 ? 4 : 2;
      }
      if (i + length > data.length) break;
      const offset = start + i;
      if (offset - offsets[offsets.length - 1] >= PAGE_BYTES) {
        offsets.push(offset);
        lines = 0;
      }
      if (byte === 0x0a && ++lines >= PAGE_LINES && offset + 1 < stat.size) {
        offsets.push(offset + 1);
        lines = 0;
      }
      i += length;
    }
    pending = Buffer.from(data.subarray(i));
    position += bytesRead;
  }
  try {
    decoder.decode();
  } catch {
    throw new Error(`Invalid ${encoding} encoding`);
  }
  if (pending.length) throw new Error(`Invalid ${encoding} encoding`);
  return offsets;
}

async function indexFile(path, requested = 'auto', access = null) {
  if (!['auto', 'utf-8', 'gb18030'].includes(requested)) throw new Error('Unsupported encoding');
  const file = access ? await openEncryptedFile(path, access) : await fs.open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Not a regular file');
    let encoding = requested === 'auto' ? 'utf-8' : requested;
    let offsets;
    try {
      offsets = await scan(file, stat, encoding);
    } catch (error) {
      if (requested !== 'auto' || error.message !== 'Invalid utf-8 encoding') throw error;
      encoding = 'gb18030';
      offsets = await scan(file, stat, encoding);
    }
    const after = await file.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      throw new Error('File changed while indexing');
    }
    return { offsets, size: stat.size, mtimeMs: stat.mtimeMs, encoding, ...(access ? { access } : {}) };
  } finally {
    await file.close();
  }
}

function pageForOffset(offsets, offset) {
  let low = 0;
  let high = offsets.length;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (offsets[middle] <= offset) low = middle;
    else high = middle;
  }
  return low;
}

async function readPage(path, index, page) {
  const file = index.access ? await openEncryptedFile(path, index.access) : await fs.open(path, 'r');
  try {
    const stat = await file.stat();
    if (stat.size !== index.size || stat.mtimeMs !== index.mtimeMs) {
      throw new Error('File changed; reopen it to refresh');
    }
    const start = index.offsets[page];
    const end = index.offsets[page + 1] ?? index.size;
    const buffer = Buffer.alloc(end - start);
    let read = 0;
    while (read < buffer.length) {
      const result = await file.read(buffer, read, buffer.length - read, start + read);
      if (!result.bytesRead) throw new Error('File changed while reading');
      read += result.bytesRead;
    }
    const after = await file.stat();
    if (after.size !== index.size || after.mtimeMs !== index.mtimeMs) {
      throw new Error('File changed while reading');
    }
    let text;
    try {
      text = new TextDecoder(index.encoding || 'utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
    } catch {
      throw new Error(`Invalid ${index.encoding || 'utf-8'} encoding`);
    }
    return start === 0 && (index.encoding || 'utf-8') === 'utf-8' ? text.replace(/^\uFEFF/, '') : text;
  } finally {
    await file.close();
  }
}

module.exports = { indexFile, pageForOffset, readPage };
