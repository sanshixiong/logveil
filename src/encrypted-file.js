'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);
const MAGIC = Buffer.from('PLOG0001');
const HEADER_SIZE = 40;
const BLOCK_SIZE = 256 * 1024;
const TAG_SIZE = 16;
const MAX_BLOCKS = 0x100000000;

async function readFully(file, buffer, position) {
  let done = 0;
  while (done < buffer.length) {
    const { bytesRead } = await file.read(buffer, done, buffer.length - done, position + done);
    if (!bytesRead) throw new Error('File changed while reading');
    done += bytesRead;
  }
}

async function writeFully(file, buffer) {
  let done = 0;
  while (done < buffer.length) {
    const { bytesWritten } = await file.write(buffer, done, buffer.length - done);
    if (!bytesWritten) throw new Error('Unable to write encrypted file');
    done += bytesWritten;
  }
}

function blockCount(size) {
  return Math.max(1, Math.ceil(size / BLOCK_SIZE));
}

function ivFor(header, number) {
  const iv = Buffer.alloc(12);
  header.copy(iv, 0, 24, 32);
  iv.writeUInt32BE(number, 8);
  return iv;
}

function aadFor(header, number) {
  const numberBuffer = Buffer.alloc(4);
  numberBuffer.writeUInt32BE(number);
  return Buffer.concat([header, numberBuffer]);
}

async function isEncryptedFile(filePath) {
  const file = await fs.open(filePath, 'r');
  try {
    const magic = Buffer.alloc(MAGIC.length);
    const { bytesRead } = await file.read(magic, 0, magic.length, 0);
    return path.extname(filePath).toLowerCase() === '.plog' ||
      (bytesRead === MAGIC.length && magic.equals(MAGIC));
  } finally {
    await file.close();
  }
}

async function createEncryptedFile(sourcePath, password) {
  const source = await fs.open(sourcePath, 'r');
  let output;
  let outputPath;
  let created = false;
  let complete = false;
  try {
    const stat = await source.stat();
    if (!stat.isFile()) throw new Error('Not a regular file');
    if (!Number.isSafeInteger(stat.size) || blockCount(stat.size) > MAX_BLOCKS) {
      throw new Error('File is too large to encrypt');
    }
    const header = Buffer.alloc(HEADER_SIZE);
    MAGIC.copy(header);
    crypto.randomBytes(16).copy(header, 8);
    crypto.randomBytes(8).copy(header, 24);
    header.writeBigUInt64BE(BigInt(stat.size), 32);
    const key = await scrypt(password, header.subarray(8, 24), 32);
    for (let suffix = 0; !output; suffix++) {
      outputPath = `${sourcePath}${suffix ? ` (${suffix})` : ''}.plog`;
      try {
        output = await fs.open(outputPath, 'wx', 0o600);
        created = true;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    await writeFully(output, header);
    for (let number = 0; number < blockCount(stat.size); number++) {
      const start = number * BLOCK_SIZE;
      const plain = Buffer.alloc(Math.min(BLOCK_SIZE, stat.size - start));
      await readFully(source, plain, start);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, ivFor(header, number));
      cipher.setAAD(aadFor(header, number));
      await writeFully(output, Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]));
    }
    const after = await source.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      throw new Error('File changed while encrypting');
    }
    await output.sync();
    await output.close();
    output = null;
    complete = true;
    return { path: outputPath, access: { header, key, size: stat.size } };
  } finally {
    await source.close();
    if (output) await output.close();
    if (created && !complete) await fs.unlink(outputPath);
  }
}

async function openEncryptedFile(filePath, access) {
  const file = await fs.open(filePath, 'r');
  try {
    const stat = await file.stat();
    const header = Buffer.alloc(HEADER_SIZE);
    if (stat.size < HEADER_SIZE) throw new Error('Invalid encrypted file');
    await readFully(file, header, 0);
    if (!header.equals(access.header) || !stat.isFile() ||
      stat.size !== HEADER_SIZE + access.size + blockCount(access.size) * TAG_SIZE) {
      throw new Error('Invalid or changed encrypted file');
    }
    let cachedNumber = -1;
    let cached;
    async function readBlock(number) {
      if (number === cachedNumber) return cached;
      const length = Math.min(BLOCK_SIZE, access.size - number * BLOCK_SIZE);
      const data = Buffer.alloc(length + TAG_SIZE);
      await readFully(file, data, HEADER_SIZE + number * (BLOCK_SIZE + TAG_SIZE));
      const decipher = crypto.createDecipheriv('aes-256-gcm', access.key, ivFor(header, number));
      decipher.setAAD(aadFor(header, number));
      decipher.setAuthTag(data.subarray(length));
      try {
        cached = Buffer.concat([decipher.update(data.subarray(0, length)), decipher.final()]);
      } catch {
        throw new Error('Incorrect password or damaged encrypted file');
      }
      cachedNumber = number;
      return cached;
    }
    await readBlock(0);
    return {
      async stat() {
        const current = await file.stat();
        if (current.size !== stat.size) throw new Error('File changed while reading');
        return { size: access.size, mtimeMs: current.mtimeMs, isFile: () => current.isFile() };
      },
      async read(buffer, offset, length, position) {
        let copied = 0;
        const end = Math.min(access.size, position + length);
        while (position < end) {
          const number = Math.floor(position / BLOCK_SIZE);
          const chunk = await readBlock(number);
          const from = position % BLOCK_SIZE;
          const count = Math.min(end - position, chunk.length - from);
          chunk.copy(buffer, offset + copied, from, from + count);
          copied += count;
          position += count;
        }
        return { bytesRead: copied };
      },
      close: () => file.close()
    };
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function unlockEncryptedFile(filePath, password) {
  const file = await fs.open(filePath, 'r');
  let header;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < HEADER_SIZE + TAG_SIZE) throw new Error('Invalid encrypted file');
    header = Buffer.alloc(HEADER_SIZE);
    await readFully(file, header, 0);
    const size = header.readBigUInt64BE(32);
    if (!header.subarray(0, MAGIC.length).equals(MAGIC) || size > BigInt(Number.MAX_SAFE_INTEGER) ||
      blockCount(Number(size)) > MAX_BLOCKS || stat.size !== HEADER_SIZE + Number(size) + blockCount(Number(size)) * TAG_SIZE) {
      throw new Error('Invalid encrypted file');
    }
  } finally {
    await file.close();
  }
  const access = { header, key: await scrypt(password, header.subarray(8, 24), 32), size: Number(header.readBigUInt64BE(32)) };
  const verified = await openEncryptedFile(filePath, access);
  await verified.close();
  return access;
}

module.exports = { createEncryptedFile, isEncryptedFile, unlockEncryptedFile, openEncryptedFile };
