#!/usr/bin/env node
// Generate release/latest.json — the app-update manifest the download manager
// reads from the ModelScope repo (yuukisnow/cosyvoice-studio-env). Upload the
// Setup exe alongside it after every release:
//   node scripts/make-latest.cjs
//   → release/latest.json  { version, file, size, notes }
const fs = require('node:fs');
const path = require('node:path');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const version = pkg.version;
const file = `Voice_Desktop_${version}_Beta_Setup.exe`;
const exe = path.join(__dirname, '..', 'release', file);
if (!fs.existsSync(exe)) {
  console.error(`[make-latest] installer not found: ${exe}`);
  process.exit(1);
}
const notes = process.argv[2] || '';
const manifest = {
  version,
  file,
  size: fs.statSync(exe).size,
  notes,
  pub_date: new Date().toISOString().slice(0, 19) + 'Z',
};
const out = path.join(__dirname, '..', 'release', 'latest.json');
fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
console.log(`[make-latest] wrote ${out}`);
console.log(`  version ${manifest.version} · ${file} · ${(manifest.size / 1048576).toFixed(0)} MB`);
console.log('  → 上传 latest.json 与安装包到 ModelScope 仓库即可被应用检测到');
