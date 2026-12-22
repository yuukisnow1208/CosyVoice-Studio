// Mirror the backend source (server / cosyvoice / third_party) into the two
// staging folders that electron-builder packs into the installer.
//
// Why this exists: extraResources pulls from studio/backend-stage*, not from
// ../CosyVoice, so editing the real backend and running `npm run dist` would
// silently ship the previous code. That is exactly how 0.3.8 ended up with a
// stale app.py while the source had moved on. Runs as `predist`.
//
//   node scripts/sync-backend.cjs          # sync both stages
//   node scripts/sync-backend.cjs --dry    # report only
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const srcRoot = path.resolve(root, '..', 'CosyVoice');
const manifest = path.join(root, 'shared', 'providers.json');
const stages = [path.join(root, 'backend-stage'), path.join(root, 'backend-stage-cpu')];
const dirs = ['server', 'cosyvoice', 'third_party'];
const SKIP_DIRS = new Set(['__pycache__', '.git', '.pytest_cache', '.mypy_cache', 'node_modules']);
const SKIP_EXT = new Set(['.pyc', '.pyo']);
const dry = process.argv.includes('--dry');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, out);
    } else if (!SKIP_EXT.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

const sameFile = (a, b) => {
  const sa = fs.statSync(a);
  const sb = fs.statSync(b);
  if (sa.size !== sb.size) return false;
  return fs.readFileSync(a).equals(fs.readFileSync(b));
};

let copied = 0;
let unchanged = 0;
let madeDirs = 0;
const stageReports = [];

for (const stage of stages) {
  if (!fs.existsSync(stage)) {
    console.warn('[sync] stage missing, skipped:', stage);
    stageReports.push(path.basename(stage) + ': missing');
    continue;
  }
  for (const dir of dirs) {
    const from = path.join(srcRoot, dir);
    if (!fs.existsSync(from)) {
      console.warn('[sync] source missing, skipped:', from);
      continue;
    }
    for (const file of walk(from)) {
      const rel = path.relative(from, file);
      const to = path.join(stage, dir, rel);
      const toDir = path.dirname(to);
      if (!fs.existsSync(toDir)) {
        if (!dry) fs.mkdirSync(toDir, { recursive: true });
        madeDirs += 1;
      }
      if (fs.existsSync(to) && sameFile(file, to)) {
        unchanged += 1;
        continue;
      }
      if (!dry) fs.copyFileSync(file, to);
      copied += 1;
    }
  }
  const serverDir = path.join(stage, 'server');
  if (fs.existsSync(serverDir) && fs.existsSync(manifest)) {
    const to = path.join(serverDir, 'providers.json');
    if (fs.existsSync(to) && sameFile(manifest, to)) {
      unchanged += 1;
    } else {
      if (!dry) fs.copyFileSync(manifest, to);
      copied += 1;
    }
  }
  stageReports.push(path.basename(stage) + ': synced');
}

console.log(`[sync] ${dry ? 'DRY ' : ''}copied ${copied}, unchanged ${unchanged}, new dirs ${madeDirs}`);
console.log('[sync] ' + stageReports.join(' | '));
