'use strict';

const { readPage } = require('./pages');

function tailParts(parts, length) {
  const result = [];
  for (let i = parts.length - 1; i >= 0 && length > 0; i--) {
    const part = parts[i];
    const count = Math.min(length, part.text.length);
    result.unshift({ page: part.page, start: part.start + part.text.length - count, text: part.text.slice(-count) });
    length -= count;
  }
  return result;
}

async function* searchFile(file, index, query, cancelled = () => false) {
  if (!query) return;
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  let carry = [];
  for (let page = 0; page < index.offsets.length; page++) {
    if (cancelled()) return;
    const text = await readPage(file, index, page);
    if (cancelled()) return;
    const carryLength = carry.reduce((sum, part) => sum + part.text.length, 0);
    const parts = [...carry, { page, start: 0, text }];
    const combined = parts.map(part => part.text).join('');
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(combined))) {
      if (cancelled()) return;
      const start = match.index;
      pattern.lastIndex = start + (combined.codePointAt(start) > 0xffff ? 2 : 1);
      if (start + match[0].length <= carryLength) continue;
      let relative = start;
      for (const part of parts) {
        if (relative < part.text.length) {
          yield {
            page: part.page,
            position: part.start + relative,
            preview: Array.from(combined.slice(Math.max(0, start - 15), start + 100)).slice(0, 65).join('')
          };
          break;
        }
        relative -= part.text.length;
      }
    }
    carry = tailParts(parts, query.length - 1);
  }
}

module.exports = { searchFile };
