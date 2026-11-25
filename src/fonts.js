'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const COMMON_FONTS = [
  [
    { names: ['Microsoft YaHei', '微软雅黑'], fallback: true },
    { names: ['SimSun', '宋体'], fallback: true },
    { names: ['SimHei', '黑体'], fallback: true },
    { names: ['FangSong', '仿宋'] },
    { names: ['KaiTi', '楷体'] },
    { names: ['DengXian', '等线'] },
    { names: ['STSong', '华文宋体'] },
    { names: ['STKaiti', '华文楷体'] },
    { names: ['Noto Sans SC'] },
    { names: ['Noto Serif SC'] }
  ],
  [
    { names: ['Consolas'], fallback: true },
    { names: ['Cascadia Code'], fallback: true },
    { names: ['Courier New'], fallback: true },
    { names: ['monospace'], fallback: true },
    { names: ['Arial'] },
    { names: ['Times New Roman'] },
    { names: ['Verdana'] },
    { names: ['Georgia'] },
    { names: ['Segoe UI'] },
    { names: ['JetBrains Mono'] }
  ]
];

function commonFontFamilies(installed, current) {
  const normalize = name => name.toLowerCase();
  const currentName = normalize(current);
  let currentGroup = -1;
  const groups = COMMON_FONTS.map((fonts, group) => fonts.flatMap(font => {
    const aliases = font.names.map(normalize);
    if (aliases.includes(currentName)) {
      currentGroup = group;
      return [current];
    }
    const match = installed.find(name => aliases.includes(normalize(name)));
    if (font.fallback) return [font.names[0]];
    return match ? [match] : [];
  }));
  if (currentGroup === -1) {
    const group = /[\u3400-\u9fff]/u.test(current) ? 0 : 1;
    if (groups[group].length === 10) groups[group].pop();
    groups[group].unshift(current);
  }
  return groups.flat();
}

async function scanWindowsFonts() {
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Drawing',
    '$fonts = New-Object System.Drawing.Text.InstalledFontCollection',
    'ConvertTo-Json -InputObject @($fonts.Families | ForEach-Object { $_.Name } | Sort-Object -Unique) -Compress'
  ].join('; ');
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024
  });
  const names = JSON.parse(stdout.replace(/^\uFEFF/, ''));
  if (!Array.isArray(names) || !names.length || !names.every(name => typeof name === 'string' && name.trim())) {
    throw new Error('Invalid font scan result');
  }
  return names;
}

module.exports = { scanWindowsFonts, commonFontFamilies };
