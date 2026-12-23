#!/usr/bin/env node
/**
 * Build a self-contained runtime archive for an external TTS engine.
 *
 *   node scripts/build-engine-env.cjs index25 gpu
 *   node scripts/build-engine-env.cjs index25 cpu --out release
 *   node scripts/build-engine-env.cjs gsv5 gpu --force
 *
 * The archive contains `python/` (standalone CPython with site-packages) and
 * `env-meta.json`. The app extracts it to <userData>/engines/<id>/env, so no
 * system Python or pip is needed on the user's machine.
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SEVEN = path.join(ROOT, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');
const MS_PRETRAINED = 'https://modelscope.cn/models/XXXXRT/GPT-SoVITS-Pretrained/resolve/master';
const ENV_VERSION = 1;

const TORCH = {
  index25: { gpu: ['torch==2.8.0', 'torchaudio==2.8.0'], cpu: ['torch==2.8.0', 'torchaudio==2.8.0'] },
  gsv5: { gpu: ['torch==2.7.1', 'torchaudio==2.7.1'], cpu: ['torch==2.7.1', 'torchaudio==2.7.1'] },
  voxcpm: { gpu: ['torch==2.7.1', 'torchaudio==2.7.1'], cpu: ['torch==2.7.1', 'torchaudio==2.7.1'] },
};

const INDEX25_REQUIREMENTS = `accelerate==1.8.1
cn2an==0.5.22
cython==3.0.7
descript-audiotools==0.7.2
einops>=0.8.1
ffmpeg-python==0.2.0
fugashi>=1.2.0
unidic-lite>=1.0.0
g2p-en==2.1.0
jieba==0.42.1
json5==0.10.0
keras==2.9.0
librosa==0.10.2.post1
matplotlib==3.10.0
modelscope==1.27.0
munch==4.0.0
numba==0.63.0
numpy==2.2.6
omegaconf>=2.3.0
opencv-python==4.9.0.80
pandas==2.3.2
safetensors==0.5.2
sentencepiece>=0.2.1
tensorboard==2.20.0
textstat>=0.7.10
tokenizers==0.21.0
requests>=2.28
tqdm>=4.67.1
transformers==4.52.1
openai-whisper>=20231117
wetext>=0.0.9`;

const GSV_REQUIREMENTS = `numpy>=1.26.4,<2.0
scipy>=1.12,<2
librosa>=0.10.2,<0.11
resampy>=0.4.2,<0.5
numba>=0.59,<1
soundfile>=0.12.1,<1
einops>=0.8,<1
ffmpeg-python>=0.2,<1
tqdm>=4.66,<5
pytorch-lightning>=2.4,<3
torchmetrics>=1.4,<1.6
transformers>=4.51.3,<5
tokenizers>=0.21.4,<1
safetensors>=0.4,<1
huggingface-hub>=0.36.2,<1
omegaconf>=2.3.1,<2.4
PyYAML>=6,<7
psutil>=6,<8
chardet>=5,<6
cn2an>=0.5.23,<1
pypinyin>=0.53,<1
pyopenjtalk @ https://modelscope.cn/models/FlowerCry/gpt-sovits-7z-pacakges/resolve/master/wheels/cu128/pyopenjtalk-0.4.1-cp312-cp312-win_amd64.whl
g2p_en>=2.1,<3
nltk>=3.8
sentencepiece>=0.2,<1
peft>=0.12,<0.18
jieba-fast @ https://modelscope.cn/models/FlowerCry/gpt-sovits-7z-pacakges/resolve/master/wheels/cu128/jieba_fast-0.53-cp312-cp312-win_amd64.whl
jieba>=0.42,<1
split-lang>=2,<3
fast_langdetect>=0.3.1,<1
wordsegment>=1.3,<2
rotary-embedding-torch>=0.8,<1
ToJyutping>=3,<4
g2pk2>=0.0.3,<1
ko_pron>=1.3,<2
opencc>=1.1.9,<2
jamo>=0.4.1,<1
inflect>=7,<8
onnxruntime>=1.18,<2
x-transformers>=1.42,<2
matplotlib==3.10.0`;

const VOXCPM_REQUIREMENTS = `numpy>=1.26.4,<2.0
scipy>=1.12,<2
librosa>=0.10.2,<0.11
resampy>=0.4.2,<0.5
numba>=0.59,<1
soundfile>=0.12.1,<1
einops>=0.8,<1
tqdm>=4.66,<5
transformers>=4.51.3,<5
tokenizers>=0.21.4,<1
safetensors>=0.4,<1
huggingface-hub>=0.36.2,<1
pydantic>=2,<3
inflect>=7,<8
wetext>=0.0.9`;

const ENGINES = {
  index25: {
    name: 'IndexTTS-2.5',
    pythonMinor: '3.10',
    folderPrefix: 'cpython-3.10.',
    requirements: INDEX25_REQUIREMENTS,
    archive: { gpu: 'IndexTTS25_Env_GPU.7z', cpu: 'IndexTTS25_Env_CPU.7z' },
    modules: ['torch', 'torchaudio', 'numpy', 'transformers', 'tokenizers', 'librosa', 'soundfile', 'scipy', 'numba', 'fugashi', 'cn2an', 'whisper', 'modelscope', 'safetensors'],
  },
  gsv5: {
    name: 'GPT-SoVITS V5',
    pythonMinor: '3.12',
    folderPrefix: 'cpython-3.12.',
    requirements: GSV_REQUIREMENTS,
    archive: { gpu: 'GPTSoVITS_V5_Env_GPU.7z', cpu: 'GPTSoVITS_V5_Env_CPU.7z' },
    modules: ['torch', 'torchaudio', 'numpy', 'transformers', 'tokenizers', 'librosa', 'numba', 'soundfile', 'pytorch_lightning', 'omegaconf', 'yaml', 'cn2an', 'pypinyin', 'pyopenjtalk', 'g2p_en', 'nltk', 'sentencepiece', 'peft', 'jieba_fast', 'jieba', 'onnxruntime', 'x_transformers'],
  },
  voxcpm: {
    name: 'VoxCPM2',
    pythonMinor: '3.12',
    folderPrefix: 'cpython-3.12.',
    requirements: VOXCPM_REQUIREMENTS,
    archive: { gpu: 'VoxCPM2_Env_GPU.7z', cpu: 'VoxCPM2_Env_CPU.7z' },
    modules: ['torch', 'torchaudio', 'numpy', 'transformers', 'tokenizers', 'librosa', 'numba', 'soundfile', 'einops', 'pydantic', 'safetensors', 'scipy', 'huggingface_hub', 'inflect', 'wetext'],
  },
};

const PYPI_MIRRORS = [
  'https://mirrors.pku.edu.cn/pypi/simple',
  'https://pypi.tuna.tsinghua.edu.cn/simple',
  'https://pypi.org/simple',
];

function parseArgs(argv) {
  const positional = argv.filter((a) => !a.startsWith('--'));
  const engine = positional[0];
  const kind = positional[1] || 'gpu';
  const flag = (name) => argv.includes(`--${name}`);
  const value = (name, fallback = '') => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  return {
    engine, kind, force: flag('force'), dry: flag('dry'),
    out: path.resolve(value('out', path.join(ROOT, 'release'))),
    work: value('work', path.resolve(ROOT, '..', 'engine-env-build')),
    pythonRoot: value('python-root'),
    src: value('src', ''),
    noSrcImport: flag('no-src-import'),
  };
}

function log(msg) {
  process.stdout.write(`[engine-env] ${msg}\n`);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd, env: opts.env || process.env, stdio: 'inherit', windowsHide: true,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} exited with ${r.status}`);
}

function capture(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd, env: opts.env || process.env, encoding: 'utf-8', windowsHide: true,
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function findUvPython(spec, override) {
  if (override) {
    if (!fs.existsSync(path.join(override, 'python.exe'))) throw new Error(`--python-root has no python.exe: ${override}`);
    return override;
  }
  const roots = [
    process.env.UV_PYTHON_INSTALL_DIR,
    path.join(process.env.APPDATA || '', 'uv', 'python'),
    path.join(os.homedir(), '.local', 'share', 'uv', 'python'),
  ].filter(Boolean);
  for (const root of roots) {
    let names = [];
    try { names = fs.readdirSync(root); } catch { continue; }
    const dir = names.filter((n) => n.startsWith(spec.folderPrefix) && n.includes('windows-x86_64'))
      .sort().reverse()
      .map((n) => path.join(root, n))
      .find((p) => fs.existsSync(path.join(p, 'python.exe')));
    if (dir) return dir;
  }
  throw new Error(`no standalone Python ${spec.pythonMinor} found; install one with: uv python install ${spec.pythonMinor}`);
}

function pipInstall(py, baseArgsList, label, cwd, env) {
  let last = '';
  for (let i = 0; i < baseArgsList.length; i += 1) {
    log(`${label} (${i + 1}/${baseArgsList.length})`);
    const args = ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-warn-script-location', '--prefer-binary', ...baseArgsList[i]];
    const r = capture(py, args, { cwd, env });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    if (r.status === 0) return;
    last = `pip exit ${r.status}`;
  }
  throw new Error(`${label} failed: ${last}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const spec = ENGINES[opts.engine];
  if (!spec) throw new Error(`unknown engine "${opts.engine}" (use index25, gsv5 or voxcpm)`);
  if (!['gpu', 'cpu'].includes(opts.kind)) throw new Error(`unknown kind "${opts.kind}" (use gpu or cpu)`);
  const archiveName = spec.archive[opts.kind];
  const outFile = path.join(opts.out, archiveName);
  if (fs.existsSync(outFile) && !opts.force) {
    log(`skip (exists): ${outFile} - use --force to rebuild`);
    return;
  }
  if (!fs.existsSync(SEVEN)) throw new Error(`7za.exe missing at ${SEVEN}`);
  const sourcePython = findUvPython(spec, opts.pythonRoot);
  const stage = path.join(opts.work, `${opts.engine}-${opts.kind}`);
  const stagePython = path.join(stage, 'python');
  log(`engine=${opts.engine} kind=${opts.kind} python=${sourcePython}`);
  log(`stage=${stage}`);
  if (opts.dry) return;

  if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  log('copying standalone Python…');
  fs.cpSync(sourcePython, stagePython, { recursive: true });
  fs.rmSync(path.join(stagePython, 'Lib', 'EXTERNALLY-MANAGED'), { force: true });
  const py = path.join(stagePython, 'python.exe');
  const env = {
    ...process.env,
    PIP_NO_INPUT: '1',
    PIP_DISABLE_PIP_VERSION_CHECK: '1',
    PYTHONNOUSERSITE: '1',
  };
  delete env.PYTHONPATH;

  const versionInfo = capture(py, ['-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])'], { cwd: stage, env });
  if (versionInfo.status !== 0) throw new Error('standalone python failed to run');
  const pyVersion = versionInfo.stdout.trim();
  log(`python ${pyVersion}`);

  const torchPkgs = TORCH[opts.engine][opts.kind];
  const torchIndexes = opts.kind === 'gpu'
    ? ['https://mirrors.nju.edu.cn/pytorch/whl/cu128', 'https://download.pytorch.org/whl/cu128']
    : ['https://download.pytorch.org/whl/cpu'];
  const torchAttempts = torchIndexes.map((idx) => ['--index-url', idx, ...torchPkgs]);
  pipInstall(py, torchAttempts, `installing PyTorch (${opts.kind === 'gpu' ? 'CUDA 12.8' : 'CPU'})`, stage, env);

  const reqFile = path.join(stage, 'requirements.txt');
  fs.writeFileSync(reqFile, `${spec.requirements}\n`);
  const reqAttempts = PYPI_MIRRORS.map((m) => ['-i', m, '-r', reqFile]);
  pipInstall(py, reqAttempts, 'installing inference dependencies', stage, env);

  if (opts.engine === 'gsv5') {
    const pkg = path.join(stagePython, 'Lib', 'site-packages', 'pyopenjtalk');
    const dic = path.join(pkg, 'open_jtalk_dic_utf_8-1.11');
    if (!fs.existsSync(dic) || fs.readdirSync(dic).length === 0) {
      log('downloading Open JTalk dictionary…');
      fs.mkdirSync(pkg, { recursive: true });
      const dl = path.join(stage, 'open_jtalk_dic_utf_8-1.11.tar.gz');
      run('curl.exe', ['-fL', '--retry', '3', '-o', dl, `${MS_PRETRAINED}/open_jtalk_dic_utf_8-1.11.tar.gz`], { cwd: stage });
      const systemTar = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
      run(fs.existsSync(systemTar) ? systemTar : 'tar', ['-xzf', dl, '-C', pkg], { cwd: stage });
      fs.rmSync(dl, { force: true });
    }
    if (!fs.existsSync(dic) || !fs.readdirSync(dic).length) throw new Error('Open JTalk dictionary missing after extraction');
  }

  log('validating imports…');
  const verifyScript = [
    'import importlib, json, sys',
    `mods = ${JSON.stringify(spec.modules)}`,
    'for m in mods: importlib.import_module(m)',
    'import torch',
    'out = {"python": "%d.%d.%d" % sys.version_info[:3], "torch": torch.__version__, "cuda": bool(torch.cuda.is_available()), "torch_cuda": torch.version.cuda or ""}',
    'if "pyopenjtalk" in mods:',
    '    import pyopenjtalk',
    '    out["openjtalk"] = bool(pyopenjtalk.g2p("こんにちは"))',
    'print("VERIFY_JSON=" + json.dumps(out))',
  ].join('\n');
  const vr = capture(py, ['-c', verifyScript], { cwd: stage, env });
  if (vr.stdout) process.stdout.write(vr.stdout);
  if (vr.stderr) process.stderr.write(vr.stderr);
  if (vr.status !== 0) throw new Error('import validation failed');
  const line = vr.stdout.split(/\r?\n/).find((l) => l.startsWith('VERIFY_JSON='));
  if (!line) throw new Error('validation produced no result');
  const verify = JSON.parse(line.slice('VERIFY_JSON='.length));
  if (opts.kind === 'gpu' && !verify.cuda) log('WARNING: torch.cuda.is_available() is false on this build machine');
  if (opts.kind === 'cpu' && verify.cuda) throw new Error('CPU env unexpectedly sees CUDA');
  if (opts.kind === 'gpu' && !String(verify.torch_cuda).startsWith('12.8')) throw new Error(`GPU torch is not cu128: ${verify.torch}`);
  log(`validated: ${JSON.stringify(verify)}`);

  if (!opts.noSrcImport && opts.src) {
    const src = path.resolve(opts.src);
    const importCode = opts.engine === 'index25'
      ? `import sys; sys.path.insert(0, ${JSON.stringify(src)}); import indextts.infer_v2_5; print("SRC_IMPORT_OK")`
      : opts.engine === 'gsv5'
        ? `import sys; sys.path.insert(0, ${JSON.stringify(src)}); sys.path.insert(0, ${JSON.stringify(path.join(src, 'GPT_SoVITS'))}); from GPT_SoVITS.TTS_infer_pack.TTS import TTS; print("SRC_IMPORT_OK")`
        : `import sys; sys.path.insert(0, ${JSON.stringify(src)}); from voxcpm import VoxCPM; print("SRC_IMPORT_OK")`;
    log('validating engine source import…');
    const ir = capture(py, ['-c', importCode], { cwd: src, env: { ...env, NLTK_DATA: path.join(src, 'nltk_data') } });
    if (ir.stdout) process.stdout.write(ir.stdout);
    if (ir.stderr) process.stderr.write(ir.stderr);
    if (ir.status !== 0 || !ir.stdout.includes('SRC_IMPORT_OK')) throw new Error('engine source import failed');
  }

  const meta = {
    env_version: ENV_VERSION,
    engine: opts.engine,
    kind: opts.kind,
    python: verify.python,
    torch: verify.torch,
    torch_cuda: verify.torch_cuda,
    built_at: new Date().toISOString(),
    platform: 'win-x64',
  };
  fs.writeFileSync(path.join(stage, 'env-meta.json'), JSON.stringify(meta, null, 2));

  log('trimming build-only files…');
  run(process.execPath, [path.join(ROOT, 'scripts', 'trim-stage.cjs'), stage], { cwd: ROOT });

  fs.mkdirSync(opts.out, { recursive: true });
  try { fs.rmSync(outFile, { force: true }); } catch { /* overwritten below */ }
  log(`packing ${outFile}…`);
  run(SEVEN, ['a', '-t7z', '-mx=5', '-ms=on', '-y', outFile, 'python', 'env-meta.json'], { cwd: stage });
  const sizeGb = (fs.statSync(outFile).size / 1024 ** 3).toFixed(2);
  log(`done: ${outFile} (${sizeGb} GB)`);
}

try {
  main();
} catch (e) {
  console.error(`[engine-env] ERROR: ${e.message || e}`);
  process.exit(1);
}
