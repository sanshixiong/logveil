'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { indexFile, pageForOffset, readPage } = require('../src/pages');
const { searchFile } = require('../src/search');

async function fixture(t, text) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'log-reader-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.log');
  await fs.writeFile(file, text);
  return file;
}

test('paginates by lines and maps offsets back to pages', async t => {
  const text = Array.from({ length: 401 }, (_, i) => `行 ${i}\r\n`).join('');
  const file = await fixture(t, text);
  const index = await indexFile(file);
  assert.equal(index.offsets.length, 3);
  const pages = await Promise.all(index.offsets.map((_, i) => readPage(file, index, i)));
  assert.equal(pages.join(''), text);
  assert.equal(pages[0].split('\n').length - 1, 200);
  assert.equal(pageForOffset(index.offsets, index.offsets[1] - 1), 0);
  assert.equal(pageForOffset(index.offsets, index.offsets[1]), 1);
  assert.equal(pageForOffset(index.offsets, 999999), 2);
});

test('splits long lines without corrupting UTF-8 characters', async t => {
  const text = 'a'.repeat(256 * 1024 - 1) + '中文🙂'.repeat(40000);
  const file = await fixture(t, text);
  const index = await indexFile(file);
  assert.ok(index.offsets.length > 1);
  const pages = await Promise.all(index.offsets.map((_, i) => readPage(file, index, i)));
  assert.equal(pages.join(''), text);
  assert.ok(pages.every(page => !page.includes('\uFFFD')));
});

test('handles empty files and rejects a file modified after indexing', async t => {
  const file = await fixture(t, '');
  const index = await indexFile(file);
  assert.deepEqual(index.offsets, [0]);
  assert.equal(await readPage(file, index, 0), '');
  await fs.writeFile(file, 'changed');
  await assert.rejects(readPage(file, index, 0), /File changed/);
});

test('detects GB18030 and preserves multibyte characters across buffer and page boundaries', async t => {
  const encoded = Buffer.from('d6d0cec49532823695308532', 'hex');
  const unit = '中文𠀀🙂';
  const file = await fixture(t, Buffer.concat([
    Buffer.alloc(65535, 0x61), encoded,
    Buffer.alloc(196600, 0x62), ...Array(200).fill(encoded)
  ]));
  const index = await indexFile(file);
  assert.equal(index.encoding, 'gb18030');
  assert.ok(index.offsets.length > 1);
  const pages = await Promise.all(index.offsets.map((_, i) => readPage(file, index, i)));
  assert.equal(pages.join(''), 'a'.repeat(65535) + unit + 'b'.repeat(196600) + unit.repeat(200));
  const matches = [];
  for await (const match of searchFile(file, index, '𠀀🙂')) matches.push(match);
  assert.equal(matches.length, 201);
  await assert.rejects(indexFile(file, 'utf-8'), /Invalid utf-8 encoding/);
});

test('rejects invalid and incomplete sequences and preserves noninitial UTF-8 BOM', async t => {
  const invalid = await fixture(t, Buffer.from([0x81, 0x30, 0x81]));
  await assert.rejects(indexFile(invalid), /Invalid gb18030 encoding/);
  const text = '\uFEFF' + 'x\n'.repeat(200) + '\uFEFFtail';
  const file = await fixture(t, text);
  const index = await indexFile(file);
  const pages = await Promise.all(index.offsets.map((_, i) => readPage(file, index, i)));
  assert.equal(pages.join(''), text.slice(1));
});
