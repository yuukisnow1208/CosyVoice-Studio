// Verify a packaged build (`npm run dist`) before shipping.
//   node scripts/verify-asar.cjs
//
// Checks
//   1. app.asar carries the renderer bundle, preload bridge and media IPC
//   2. extraResources are complete (engine assets, voices, 7za)
//   3. backend/server/app.py is byte-identical to the source tree
//   4. build/icon.ico is embedded in the app exe (and, best effort, the installer)
const asar = require('@electron/asar');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = process.cwd();
const releaseDir = process.env.RELEASE_DIR || 'release';
const appDir = path.join(root, releaseDir, 'win-unpacked');
const asarPath = path.join(appDir, 'resources', 'app.asar');
const problems = [];
const info = [];

// ---------- 1. asar ----------
const raw = asar.listPackage(asarPath);
const norm = raw.map((f) => f.replace(/\\/g, '/'));
const picks = norm.filter((f) => /^\/dist\//.test(f) || /^\/dist-electron\//.test(f));
info.push('asar entries: ' + raw.length + ' (dist/dist-electron: ' + picks.length + ')');

const toNative = (f) => f.replace(/^\//, '').replace(/\//g, '\\');
const main = asar.extractFile(asarPath, toNative('/dist-electron/main.js')).toString();
const pre = asar.extractFile(asarPath, toNative('/dist-electron/preload.js')).toString();
const jsFile = picks.find((f) => /^\/dist\/assets\/.*\.js$/.test(f));
const bundle = asar.extractFile(asarPath, toNative(jsFile)).toString();
info.push('bundle: ' + jsFile);

if (!main.includes('media:saveAudio')) problems.push('main.js missing media IPC');
if (!main.includes('media:exportBatch')) problems.push('main.js missing batch export IPC');
if (!main.includes('backend:pickArchive')) problems.push('main.js missing archive picker IPC');
if (!pre.includes('media:saveAudio')) problems.push('preload.js missing media bridge');
if (!pre.includes('exportBatch')) problems.push('preload.js missing exportBatch bridge');
if (!bundle.includes('hist-group')) problems.push('renderer bundle missing history page');
if (!bundle.includes('已导出')) problems.push('renderer bundle missing history export UI');
if (!bundle.includes('按导出状态筛选')) problems.push('renderer bundle missing export-status filter');
if (!bundle.includes('未导出')) problems.push('renderer bundle missing unexported counter');
if (!bundle.includes('导出文本')) problems.push('renderer bundle missing transcript export menu');
if (!bundle.includes('cosyvoice_history_')) problems.push('renderer bundle missing transcript file naming');
if (!bundle.includes('exportBatch')) problems.push('renderer bundle does not call exportBatch');
if (!main.includes('wav|csv|json')) problems.push('main.js export name allow-list is WAV-only');
if (!main.includes('server:restart')) problems.push('main.js missing backend restart IPC');
if (!main.includes('install:progress')) problems.push('main.js missing install progress events');
if (!/\.Tray\(/.test(main)) problems.push('main.js missing tray icon');
if (!pre.includes('server:restart')) problems.push('preload.js missing server restart bridge');
if (!pre.includes('app:relaunch')) problems.push('preload.js missing relaunch bridge');
if (!bundle.includes('install-ring')) problems.push('renderer bundle missing install progress ring');
if (!bundle.includes('安装包名称不符合规范')) problems.push('renderer bundle missing package-name guard');
if (!bundle.includes('立即重启')) problems.push('renderer bundle missing one-click restart');
// 0.3.48: installs no longer restart the backend and then suggest an app
// restart — they raise the pending-restart banner instead. Assert the banner
// wiring, not the removed "正在启动后端服务" overlay stage.
if (!bundle.includes('setRestartHint') || !bundle.includes('重启应用后启用新环境')) problems.push('renderer bundle missing pending-restart banner wiring');
// 0.3.13: the boot ring + the state machine behind it. A second launch used to
// spawn a rival python that could not bind the port, which is what made the
// app look offline until "重启后端" reused the original server.
if (!bundle.includes('boot-card')) problems.push('renderer bundle missing backend boot card');
if (!bundle.includes('正在启动推理服务')) problems.push('renderer bundle missing boot card copy');
if (!bundle.includes('正在预热模型')) problems.push('renderer bundle missing model warm-up state');
if (!main.includes('requestSingleInstanceLock')) problems.push('main.js missing single-instance guard');
if (!main.includes("phase: serverPhase") && !main.includes('phase:')) problems.push('main.js missing server phase in state payload');
if (!main.includes('startPromise')) problems.push('main.js missing in-flight boot join (double-spawn guard)');
if (!bundle.includes('serverPhase')) problems.push('renderer bundle does not consume server phase');
if (!norm.includes('/dist/pcm-worklet.js')) problems.push('pcm-worklet.js missing');

// ---------- 2. extraResources ----------
const voicesDir = path.join(appDir, 'resources', 'voices');
const voiceDirs = fs.existsSync(voicesDir)
  ? fs.readdirSync(voicesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).length
  : 0;
if (voiceDirs < 15) problems.push(`voices incomplete (${voiceDirs}/15)`);
if (!fs.existsSync(path.join(voicesDir, 'index.json'))) problems.push('voices/index.json missing');
if (!fs.existsSync(path.join(appDir, 'resources', 'tools', '7za.exe'))) problems.push('tools/7za.exe missing');
if (!fs.existsSync(path.join(appDir, 'resources', 'tray.png'))) problems.push('tray.png missing (tray icon would be blank)');
for (const sub of ['cosyvoice', 'third_party']) {
  const p = path.join(appDir, 'resources', 'backend', sub);
  if (!fs.existsSync(p)) problems.push(`backend/${sub} missing`);
}
info.push('voices: ' + voiceDirs + ' dirs');

// ---------- 3. backend source freshness ----------
const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
const packedServer = path.join(appDir, 'resources', 'backend', 'server', 'app.py');
if (fs.existsSync(packedServer)) {
  const a = md5(packedServer);
  const srcPath = path.join(root, '..', 'CosyVoice', 'server', 'app.py');
  if (fs.existsSync(srcPath)) {
    const b = md5(srcPath);
    info.push(`backend app.py ${fs.statSync(packedServer).size} B, md5 ${a === b ? 'MATCHES source' : 'DIFFERS from source'}`);
    if (a !== b) problems.push('packaged backend/server/app.py is stale');
  }
  const serverSrc = fs.readFileSync(packedServer, 'utf8');
  if (!serverSrc.includes('def decode_audio')) problems.push('packaged backend lacks multi-codec decode fallback');
  // warm-up must stay off the startup hook, otherwise the port only binds after
  // the weights land and the UI sits on "启动中" for the whole model load
  if (!serverSrc.includes('def warm_model')) problems.push('packaged backend lacks background model warm-up');
  if (!serverSrc.includes("'warmup': warmup['state']")) problems.push('packaged backend /api/health lacks warm-up state');
  // 0.3.17: the service switch must only gate *external* callers. The desktop app
  // talks to the same server over loopback and has to keep synthesising.
  if (!serverSrc.includes('def is_local_ip')) problems.push('packaged backend lacks loopback/external split');
  if (!serverSrc.includes("not service_cfg['tts_enabled'] and not is_local_ip"))
    problems.push('service switch is not scoped to external callers');
} else {
  problems.push('resources/backend/server/app.py missing');
}

// 3b. the bundled env archives ship inference-only deps (no modelscope /
// lightning / pyarrow / matplotlib). If any of those creep back to module-level
// imports, python dies during import and the app shows "后端离线" with no clue.
const lazyChecks = [
  ['cosyvoice/cli/cosyvoice.py', /^(?:from|import) modelscope/m, 'modelscope must stay a lazy import (env packs lack it)'],
  ['third_party/Matcha-TTS/matcha/utils/__init__.py', /^from matcha\.utils\.instantiators import/m, 'matcha utils must not eagerly import lightning'],
  ['third_party/Matcha-TTS/matcha/hifigan/xutils.py', /^import matplotlib/m, 'hifigan xutils must not eagerly import matplotlib'],
  ['cosyvoice/dataset/processor.py', /^import pyarrow/m, 'processor must not eagerly import pyarrow'],
];
for (const [rel, re, msg] of lazyChecks) {
  const p = path.join(appDir, 'resources', 'backend', rel);
  if (!fs.existsSync(p)) {
    problems.push(`backend/${rel} missing`);
    continue;
  }
  if (re.test(fs.readFileSync(p, 'utf8'))) problems.push(msg);
}

// ---------- 4. icon ----------
const icoPath = path.join(root, 'build', 'icon.ico');
if (fs.existsSync(icoPath)) {
  const ico = fs.readFileSync(icoPath);
  const count = ico.readUInt16LE(4);
  const appExe = path.join(appDir, 'CosyVoice Studio.exe');
  if (fs.existsSync(appExe)) {
    const exe = fs.readFileSync(appExe);
    let embedded = 0;
    for (let i = 0; i < count; i++) {
      const o = 6 + i * 16;
      const len = ico.readUInt32LE(o + 8);
      const off = ico.readUInt32LE(o + 12);
      if (exe.indexOf(ico.subarray(off, off + len)) >= 0) embedded += 1;
    }
    info.push(`app exe icon: ${embedded}/${count} sizes embedded`);
    if (embedded === 0) problems.push('app exe has no icon (run afterPack/hook again)');
  } else {
    problems.push('app exe missing');
  }

  const setup = path.join(root, releaseDir, `CosyVoice_Studio_${require('../package.json').version}_Beta_Setup.exe`);
  if (fs.existsSync(setup)) {
    const bytes = fs.readFileSync(setup);
    let hits = 0;
    for (let i = 0; i < count; i++) {
      const o = 6 + i * 16;
      const len = ico.readUInt32LE(o + 8);
      const off = ico.readUInt32LE(o + 12);
      if (bytes.indexOf(ico.subarray(off, off + len)) >= 0) hits += 1;
    }
    info.push('installer icon: ' + (hits > 0 ? `${hits}/${count} sizes matched` : 'compiled by NSIS (not byte-identical)'));
  }
}

console.log(info.join('\n'));
if (problems.length) {
  console.error('FAIL: ' + problems.join('; '));
  process.exit(1);
}
console.log('OK: renderer / IPC / extraResources / backend / icon all verified');
