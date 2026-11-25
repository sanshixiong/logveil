'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const packageName = /^logveil-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\.vsix$/;

function packageExtension(root, build) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const name = `${manifest.name}-${manifest.version}.vsix`;
  if (!packageName.test(name)) throw new Error(`Invalid package name: ${name}`);

  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(dist, '.package-'));
  const output = path.join(temporary, name);
  try {
    build(output);
    fs.renameSync(output, path.join(dist, name));
    for (const entry of fs.readdirSync(dist, { withFileTypes: true })) {
      if (entry.isFile() && entry.name !== name && packageName.test(entry.name)) {
        fs.unlinkSync(path.join(dist, entry.name));
      }
    }
  } finally {
    if (fs.existsSync(output)) fs.unlinkSync(output);
    fs.rmdirSync(temporary);
  }
}

if (require.main === module) {
  packageExtension(path.resolve(__dirname, '..'), output => {
    if (!process.env.npm_execpath) throw new Error('Run this script with npm run package.');
    const result = spawnSync(process.execPath, [
      process.env.npm_execpath, 'exec', '--yes', '--', '@vscode/vsce', 'package', '--out', output
    ], { cwd: path.resolve(__dirname, '..'), stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Packaging failed (exit code: ${result.status}, signal: ${result.signal}).`);
  });
}

module.exports = { packageExtension };
