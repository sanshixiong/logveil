'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { indexFile } = require('../src/pages');
const { searchFile } = require('../src/search');

async function fixture(t, text) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'log-search-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.log');
  await fs.writeFile(file, text);
  return { file, index: await indexFile(file) };
}

async function collect(file, index, query) {
  const results = [];
  for await (const result of searchFile(file, index, query)) results.push(result);
  return results;
}

test('finds literal and case-insensitive matches across block boundaries', async t => {
  const prefix = 'x\n'.repeat(199);
  const { file, index } = await fixture(t, `${prefix}ERROR Key\nword and C++\nkey\nWORD and c++`);
  assert.equal(index.offsets.length, 2);
  const results = await collect(file, index, 'key\nword');
  assert.deepEqual(results.map(({ page, position }) => ({ page, position })), [
    { page: 0, position: prefix.length + 6 },
    { page: 1, position: 'word and C++\n'.length }
  ]);
  assert.equal((await collect(file, index, 'c++')).length, 2);
  assert.equal((await collect(file, index, 'missing')).length, 0);
});

test('supports overlapping and Unicode matches and cancellation', async t => {
  const { file, index } = await fixture(t, 'aaaa🙂🙂\n');
  assert.deepEqual((await collect(file, index, 'aa')).map(item => item.position), [0, 1, 2]);
  assert.deepEqual((await collect(file, index, '🙂')).map(item => item.position), [4, 6]);
  const cancelled = [];
  for await (const item of searchFile(file, index, 'a', () => true)) cancelled.push(item);
  assert.deepEqual(cancelled, []);
});

test('finds a keyword split by the byte-size boundary', async t => {
  const prefix = 'x'.repeat(256 * 1024 - 2);
  const { file, index } = await fixture(t, `${prefix}AbCde suffix`);
  const results = await collect(file, index, 'aBcDe');
  assert.deepEqual(results.map(({ page, position }) => ({ page, position })), [
    { page: 0, position: prefix.length }
  ]);
});
