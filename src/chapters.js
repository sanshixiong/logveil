'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');

const PRESETS = {
  chapter: '^\\s*第[0-9０-９一二三四五六七八九十百千万零〇两]+[章节回卷部]',
  numberedChapter: '^\\s*[0-9０-９]+[.．、]\\s*第[0-9０-９一二三四五六七八九十百千万零〇两]+[章节回卷部]',
  markdown: '^\\s*#{1,6}\\s+\\S',
  numbered: '^\\s*[0-9０-９]+[.．、]\\s+\\S'
};

function chapterPattern(rule) {
  if (!rule || typeof rule !== 'object') throw new Error('Invalid chapter rule');
  if (rule.mode === 'custom' || rule.mode === 'customText') {
    if (typeof rule.pattern !== 'string' || !rule.pattern.trim() || rule.pattern.length > 1024) {
      throw new Error('Invalid chapter rule');
    }
    if (rule.mode === 'custom') new RegExp(rule.pattern, 'u');
    else if (/[\r\n]/.test(rule.pattern)) throw new Error('Invalid chapter rule');
    return rule.pattern;
  }
  if (!Object.prototype.hasOwnProperty.call(PRESETS, rule.mode)) throw new Error('Invalid chapter rule');
  return PRESETS[rule.mode];
}

function scanChapters(file, index, rule, onBatch, timeout = 5000) {
  const pattern = chapterPattern(rule);
  const worker = new Worker(path.join(__dirname, 'chapter-worker.js'), {
    workerData: { file, index, pattern, textPattern: rule.mode === 'customText' }
  });
  let timer;
  let settled = false;
  let rejectResult;
  const promise = new Promise((resolve, reject) => {
    rejectResult = reject;
    const stop = () => {
      clearTimeout(timer);
      worker.terminate().catch(error => console.error('LogVeil: chapter worker termination failed', error));
    };
    const fail = error => {
      if (settled) return;
      settled = true;
      stop();
      reject(error);
    };
    const resetTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(new Error('Chapter matching timed out')), timeout);
    };
    resetTimer();
    worker.on('message', message => {
      if (settled) return;
      resetTimer();
      if (message.type === 'batch') onBatch(message.results);
      else if (message.type === 'done') {
        settled = true;
        stop();
        resolve(message.truncated);
      } else if (message.type === 'error') fail(new Error(message.message));
    });
    worker.once('error', fail);
    worker.once('exit', code => {
      if (!settled) fail(new Error(`Chapter worker exited unexpectedly (${code})`));
    });
  });
  return {
    promise,
    cancel() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().catch(error => console.error('LogVeil: chapter worker termination failed', error));
      rejectResult(new Error('Chapter scan cancelled'));
    }
  };
}

module.exports = { PRESETS, chapterPattern, scanChapters };
