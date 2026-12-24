// electron-builder afterPack hook: stamp build/icon.ico onto the app .exe.
//
// Why not `signAndEditExecutable: true`? That makes electron-builder download
// winCodeSign and extract it with 7z, which fails on machines without the
// "create symbolic link" privilege (the archive contains macOS .dylib links).
// rcedit itself works fine, so we call it directly here and degrade quietly
// when the tool is not available.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function findRcedit(projectDir) {
  const candidates = [
    process.env.RCEDIT_PATH,
    path.join(projectDir, 'tools', 'rcedit-x64.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  // electron-builder cache: %LOCALAPPDATA%/electron-builder/Cache/winCodeSign/<id>/rcedit-x64.exe
  const roots = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache', 'winCodeSign'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'electron-builder', 'Cache', 'winCodeSign'),
  ].filter(Boolean);
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const name of fs.readdirSync(root)) {
      const p = path.join(root, name, 'rcedit-x64.exe');
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const projectDir = context.packager.projectDir;
  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const ico = path.join(projectDir, 'build', 'icon.ico');

  if (!fs.existsSync(exe)) {
    console.warn('[afterPack] exe not found, skip icon:', exe);
    return;
  }
  if (!fs.existsSync(ico)) {
    console.warn('[afterPack] build/icon.ico missing, skip icon');
    return;
  }
  const rcedit = findRcedit(projectDir);
  if (!rcedit) {
    console.warn('[afterPack] rcedit not found (set RCEDIT_PATH to enable app icon)');
    return;
  }

  // `signAndEditExecutable: false` also skips electron-builder's version-info
  // pass, which leaves the exe advertising "Electron 33.4.11 / GitHub, Inc."
  // in file properties and Task Manager. Stamp the real identity here.
  const appInfo = context.packager.appInfo;
  const name = appInfo.productName || 'Voice Desktop';
  const ver = (appInfo.version || '0.0.0').split('.').concat(['0', '0', '0']).slice(0, 4).join('.');
  const args = [
    exe,
    '--set-icon', ico,
    '--set-file-version', ver,
    '--set-product-version', ver,
    '--set-version-string', 'ProductName', name,
    '--set-version-string', 'FileDescription', name,
    '--set-version-string', 'CompanyName', name,
    '--set-version-string', 'LegalCopyright', 'Copyright (c) 2026 Yuukisnow',
    '--set-version-string', 'OriginalFilename', path.basename(exe),
  ];
  try {
    execFileSync(rcedit, args, { stdio: 'inherit' });
    console.log('[afterPack] icon + version info applied ->', path.basename(exe), ver);
  } catch (e) {
    console.warn('[afterPack] version stamp failed, retrying icon only:', e && e.message);
    execFileSync(rcedit, [exe, '--set-icon', ico], { stdio: 'inherit' });
    console.log('[afterPack] icon applied ->', path.basename(exe));
  }
};
