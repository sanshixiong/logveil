'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractReleaseNotes, ensureReleaseAvailable } = require('../scripts/prepare-release');

test('extracts only the requested version and rejects missing, duplicate, or empty sections', () => {
  const changelog = '# Changelog\r\n\r\n## 1.1.0\r\n\r\n### English\r\n\r\n- New\r\n\r\n' +
    '## 1.0.0\r\n\r\n### 中文\r\n\r\n- 首次发布\r\n\r\n### English\r\n\r\n- First release\r\n';
  assert.equal(extractReleaseNotes(changelog, '1.0.0'), '### 中文\r\n\r\n- 首次发布\r\n\r\n### English\r\n\r\n- First release\n');
  assert.throws(() => extractReleaseNotes(changelog, '1.2.0'), /exactly one/);
  assert.throws(() => extractReleaseNotes('## 1.0.0\nA\n## 1.0.0\nB', '1.0.0'), /exactly one/);
  assert.throws(() => extractReleaseNotes('## 1.0.0\n\n## 0.9.0\nOld', '1.0.0'), /empty/);
  assert.throws(() => extractReleaseNotes(changelog, '1.0.0-beta.1'), /stable semantic version/);
});

test('blocks existing GitHub tags or releases and surfaces API failures', async () => {
  const requests = [];
  const request = statuses => async url => {
    requests.push(url);
    return { status: statuses.shift() };
  };
  await ensureReleaseAvailable('owner/repo', 'v1.0.0', 'token', request([404, 404]));
  assert.match(requests[0], /git\/ref\/tags\/v1\.0\.0$/);
  assert.match(requests[1], /releases\/tags\/v1\.0\.0$/);
  await assert.rejects(ensureReleaseAvailable('owner/repo', 'v1.0.0', 'token', request([200])), /tag.*already exists/);
  await assert.rejects(ensureReleaseAvailable('owner/repo', 'v1.0.0', 'token', request([404, 200])), /release.*already exists/);
  await assert.rejects(ensureReleaseAvailable('owner/repo', 'v1.0.0', 'token', request([403])), /HTTP 403/);
  await assert.rejects(ensureReleaseAvailable('owner/repo', 'v1.0.0', '', request([])), /token are required/);
});
