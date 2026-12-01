'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { indexFile, readPage } = require('../src/pages');
const { createEncryptedFile } = require('../src/encrypted-file');
const { chapterPattern, scanChapters } = require('../src/chapters');

async function collect(file, index, rule, timeout) {
  const items = [];
  const scan = scanChapters(file, index, rule, batch => items.push(...batch), timeout);
  const truncated = await scan.promise;
  return { items, truncated };
}

test('finds headings across pages and supports custom rules and encrypted content', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-chapters-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'chapter.log');
  await fs.writeFile(file, `第1章 开头\r\n${'body\n'.repeat(199)}第十章 结尾\n3. 第3章 示例\n# Header\n`);
  const index = await indexFile(file);
  const result = await collect(file, index, { mode: 'chapter' });
  assert.deepEqual(result.items.map(item => item.title), ['第1章 开头', '第十章 结尾']);
  assert.equal((await readPage(file, index, result.items[1].page)).slice(result.items[1].position, result.items[1].position + 3), '第十章');
  assert.equal((await collect(file, index, { mode: 'numberedChapter' })).items[0].title, '3. 第3章 示例');
  assert.equal((await collect(file, index, { mode: 'custom', pattern: '^#\\s' })).items[0].title, '# Header');
  const encrypted = await createEncryptedFile(file, 'correct horse');
  const encryptedIndex = await indexFile(encrypted.path, 'auto', encrypted.access);
  assert.deepEqual((await collect(encrypted.path, encryptedIndex, { mode: 'chapter' })).items, result.items);
});

test('matches literal text and wildcard sections without treating punctuation as regex', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-wildcard-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.log');
  await fs.writeFile(file, [
    '58.第58次 测试一下哈',
    '59.第59次 下一次',
    '60X第60次 标点不匹配',
    '61.第61节 类型不匹配',
    '[warning] 第1章 示例'
  ].join('\n'));
  const index = await indexFile(file);
  const result = await collect(file, index, { mode: 'customText', pattern: '*.第*次 ***' });
  assert.deepEqual(result.items.map(item => item.title), ['58.第58次 测试一下哈', '59.第59次 下一次']);
  const literal = await collect(file, index, { mode: 'customText', pattern: '[warning]' });
  assert.deepEqual(literal.items.map(item => item.title), ['[warning] 第1章 示例']);
  const encrypted = await createEncryptedFile(file, 'correct horse');
  const encryptedIndex = await indexFile(encrypted.path, 'auto', encrypted.access);
  assert.deepEqual((await collect(encrypted.path, encryptedIndex, {
    mode: 'customText', pattern: '*.第*次 ***'
  })).items, result.items);
  assert.throws(() => chapterPattern({ mode: 'customText', pattern: 'first\nsecond' }), /Invalid chapter rule/);
  assert.throws(() => chapterPattern({ mode: 'customText', pattern: '   ' }), /Invalid chapter rule/);
});

test('reports invalid, slow and oversized matching instead of blocking the reader', async t => {
  assert.throws(() => chapterPattern({ mode: 'custom', pattern: '[' }), SyntaxError);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-chapters-invalid-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.log');
  await fs.writeFile(file, `${'a'.repeat(40000)}!\n`);
  const index = await indexFile(file);
  await assert.rejects(collect(file, index, { mode: 'custom', pattern: '^(a+)+$' }, 100), /timed out/);
  await fs.writeFile(file, 'x'.repeat(65537));
  const next = await indexFile(file);
  await assert.rejects(collect(file, next, { mode: 'chapter' }), /exceeds 65536/);
});

test('matches GB18030 and reports the result limit', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logveil-sections-limit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.log');
  await fs.writeFile(file, Buffer.concat([Buffer.from('d6d0cec4', 'hex'), Buffer.from('\nentry\n')]));
  const gbIndex = await indexFile(file);
  assert.equal(gbIndex.encoding, 'gb18030');
  assert.equal((await collect(file, gbIndex, { mode: 'custom', pattern: '^中文' })).items[0].title, '中文');
  await fs.writeFile(file, 'entry\n'.repeat(10001));
  const index = await indexFile(file);
  const result = await collect(file, index, { mode: 'custom', pattern: '^entry' });
  assert.equal(result.items.length, 10000);
  assert.equal(result.truncated, true);
});
