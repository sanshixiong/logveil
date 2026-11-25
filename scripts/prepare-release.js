'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

function extractReleaseNotes(changelog, version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error('Release version must be a stable semantic version.');
  }
  const sections = changelog.split(/^## /m).slice(1);
  const matches = sections.filter(section => section.split(/\r?\n/, 1)[0].trim() === version);
  if (matches.length !== 1) throw new Error(`Expected exactly one changelog section for ${version}.`);
  const notes = matches[0].replace(/^[^\r\n]*(?:\r?\n|$)/, '').trim();
  if (!notes) throw new Error(`Changelog section for ${version} is empty.`);
  return `${notes}\n`;
}

async function ensureReleaseAvailable(repository, tag, token, request = fetch) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || '') || !token) {
    throw new Error('GitHub repository and token are required.');
  }
  for (const [label, resource] of [
    ['tag', `git/ref/tags/${encodeURIComponent(tag)}`],
    ['release', `releases/tags/${encodeURIComponent(tag)}`]
  ]) {
    const response = await request(`https://api.github.com/repos/${repository}/${resource}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    });
    if (response.status === 200) throw new Error(`GitHub ${label} ${tag} already exists.`);
    if (response.status !== 404) throw new Error(`GitHub ${label} check failed: HTTP ${response.status}.`);
  }
}

async function main() {
  const output = process.argv[2];
  if (!output) throw new Error('Release notes output path is required.');
  const root = path.resolve(__dirname, '..');
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const changelog = await fs.readFile(path.join(root, 'CHANGELOG.md'), 'utf8');
  const notes = extractReleaseNotes(changelog, manifest.version);
  await ensureReleaseAvailable(process.env.GITHUB_REPOSITORY, `v${manifest.version}`, process.env.GH_TOKEN);
  await fs.writeFile(output, notes);
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { extractReleaseNotes, ensureReleaseAvailable };
