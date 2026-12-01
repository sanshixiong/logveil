'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { readPage } = require('./pages');

async function scan() {
  const { file, index, pattern, textPattern } = workerData;
  if (index.access) {
    index.access.header = Buffer.from(index.access.header);
    index.access.key = Buffer.from(index.access.key);
  }
  const regex = textPattern ? null : new RegExp(pattern, 'u');
  const parts = textPattern ? pattern.split('*').filter(Boolean) : [];
  function matches(text) {
    if (regex) return regex.test(text);
    let position = 0;
    for (const part of parts) {
      const found = text.indexOf(part, position);
      if (found < 0) return false;
      position = found + part.length;
    }
    return true;
  }
  let line = '';
  let startPage = 0;
  let startPosition = 0;
  let results = [];
  let count = 0;
  const matchLine = () => {
    const text = line.replace(/\r$/, '');
    if (matches(text)) {
      results.push({ page: startPage, position: startPosition, title: Array.from(text.trim()).slice(0, 100).join('') });
      count++;
    }
    line = '';
  };
  for (let page = 0; page < index.offsets.length; page++) {
    const text = await readPage(file, index, page);
    let position = 0;
    while (position < text.length) {
      const newline = text.indexOf('\n', position);
      const end = newline < 0 ? text.length : newline;
      line += text.slice(position, end);
      if (line.length > 65536) throw new Error('Chapter line exceeds 65536 characters');
      if (newline < 0) break;
      matchLine();
      position = newline + 1;
      startPage = page;
      startPosition = position;
      if (count >= 10000) break;
    }
    if (startPosition === text.length && page + 1 < index.offsets.length) {
      startPage = page + 1;
      startPosition = 0;
    }
    parentPort.postMessage({ type: 'batch', results });
    results = [];
    if (count >= 10000) {
      parentPort.postMessage({ type: 'done', truncated: true });
      return;
    }
  }
  if (line) matchLine();
  if (results.length) parentPort.postMessage({ type: 'batch', results });
  parentPort.postMessage({ type: 'done', truncated: false });
}

scan().catch(error => parentPort.postMessage({ type: 'error', message: String(error.message || error) }));
