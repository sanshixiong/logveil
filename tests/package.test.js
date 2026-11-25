'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { packageExtension } = require('../scripts/package');

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'logveil-package-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'logveil', version: '1.1.0' }));
  fs.mkdirSync(path.join(root, 'dist'));
  fs.writeFileSync(path.join(root, 'dist', 'logveil-1.0.0.vsix'), 'old');
  fs.writeFileSync(path.join(root, 'dist', 'other.vsix'), 'unrelated');
  return root;
}

test('keeps only the newly built LogVeil package after success', t => {
  const root = project(t);
  packageExtension(root, output => fs.writeFileSync(output, 'new'));
  assert.deepEqual(fs.readdirSync(path.join(root, 'dist')).sort(), ['logveil-1.1.0.vsix', 'other.vsix']);
  assert.equal(fs.readFileSync(path.join(root, 'dist', 'logveil-1.1.0.vsix'), 'utf8'), 'new');
});

test('preserves existing packages when packaging fails', t => {
  const root = project(t);
  assert.throws(() => packageExtension(root, output => {
    fs.writeFileSync(output, 'incomplete');
    throw new Error('build failed');
  }), /build failed/);
  assert.deepEqual(fs.readdirSync(path.join(root, 'dist')).sort(), ['logveil-1.0.0.vsix', 'other.vsix']);
  assert.equal(fs.readFileSync(path.join(root, 'dist', 'logveil-1.0.0.vsix'), 'utf8'), 'old');
});
