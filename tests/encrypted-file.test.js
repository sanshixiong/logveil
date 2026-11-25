'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createEncryptedFile, isEncryptedFile, unlockEncryptedFile } = require('../src/encrypted-file');
const { indexFile, readPage } = require('../src/pages');
const { searchFile } = require('../src/search');

async function fixture(t, data) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plog-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'source.log');
  await fs.writeFile(file, data);
  return file;
}

test('encrypts without overwriting and reads and searches across encrypted blocks', async t => {
  const text = 'a'.repeat(256 * 1024 - 2) + '秘密🙂\n' + '日志内容\n'.repeat(300);
  const source = await fixture(t, text);
  const output = await createEncryptedFile(source, 'correct horse');
  const second = await createEncryptedFile(source, 'correct horse');
  assert.notEqual(output.path, second.path);
  assert.equal(await fs.readFile(source, 'utf8'), text);
  assert.equal(await isEncryptedFile(output.path), true);
  const bytes = await fs.readFile(output.path);
  assert.equal(bytes.includes(Buffer.from('秘密🙂')), false);
  assert.notDeepEqual(bytes, await fs.readFile(second.path));
  const access = await unlockEncryptedFile(output.path, 'correct horse');
  const index = await indexFile(output.path, 'auto', access);
  assert.ok(index.offsets.length > 1);
  const pages = await Promise.all(index.offsets.map((_, page) => readPage(output.path, index, page)));
  assert.equal(pages.join(''), text);
  const matches = [];
  for await (const result of searchFile(output.path, index, '秘密🙂')) matches.push(result);
  assert.equal(matches.length, 1);
  await assert.rejects(unlockEncryptedFile(output.path, 'wrong password'), /Incorrect password/);

  const damaged = path.join(path.dirname(source), 'damaged.plog');
  const altered = Buffer.from(bytes);
  altered[40 + 256 * 1024 + 16] ^= 1;
  await fs.writeFile(damaged, altered);
  const damagedAccess = await unlockEncryptedFile(damaged, 'correct horse');
  await assert.rejects(indexFile(damaged, 'auto', damagedAccess), /damaged encrypted file/);
  await fs.writeFile(damaged, bytes.subarray(0, bytes.length - 1));
  await assert.rejects(unlockEncryptedFile(damaged, 'correct horse'), /Invalid encrypted file/);
});

test('authenticates empty files and supports GB18030 content', async t => {
  const empty = await fixture(t, '');
  const encryptedEmpty = await createEncryptedFile(empty, 'correct horse');
  await assert.rejects(unlockEncryptedFile(encryptedEmpty.path, 'wrong password'), /Incorrect password/);
  const emptyIndex = await indexFile(encryptedEmpty.path, 'auto', await unlockEncryptedFile(encryptedEmpty.path, 'correct horse'));
  assert.equal(await readPage(encryptedEmpty.path, emptyIndex, 0), '');

  const gb = await fixture(t, Buffer.from('d6d0cec49532823695308532', 'hex'));
  const encrypted = await createEncryptedFile(gb, 'correct horse');
  const index = await indexFile(encrypted.path, 'auto', encrypted.access);
  assert.equal(index.encoding, 'gb18030');
  assert.equal(await readPage(encrypted.path, index, 0), '中文𠀀🙂');
});
