import { app, BrowserWindow, dialog, ipcMain, shell, Tray, Menu, nativeImage } from 'electron';
import { spawn, ChildProcess } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { RepoDownloader, listRepo, variantBytes, cleanPartials, fetchRepoJson, DlProgress, JobHandle, RepoKind, ModelVariant } from './downloader';
import {
  ENGINE_IDS,
  ENGINE_META,
  EngineId,
  EnginePatch,
  cleanEngineTemp,
  configureEngine,
  engineStatus,
  installEngine,
  installEngineEnv,
  resolveEnginePaths,
  uninstallEngine,
} from './engines';
import { registerCloudIpc } from './cloud/ipc';
import { localProviders, providerById, readManifest } from './manifest';
import {
  PACKAGE_EXT,
  PACKAGE_SCHEMA,
  buildExportStaging,
  createZip,
  inspectPackage,
  parseWav,
  sha256,
  type VoicePackageManifest,
} from './voicePackage';

const IS_DEV = !!process.env.VITE_DEV;

let win: BrowserWindow | null = null;
let serverProc: ChildProcess | null = null;
let serverAlive = false;
let tray: Tray | null = null;
let quitting = false;

type CloseAction = 'minimize' | 'quit';
interface ClosePrefs { action: CloseAction; asked: boolean }
let closePrefs: ClosePrefs = { action: 'minimize', asked: false };

function closePrefsFile(): string {
  return path.join(userDir(), 'desktop-prefs.json');
}

function loadClosePrefs(): void {
  try {
    const raw = JSON.parse(fs.readFileSync(closePrefsFile(), 'utf-8')) as { close_action?: unknown; close_asked?: unknown };
    closePrefs = {
      action: raw.close_action === 'quit' ? 'quit' : 'minimize',
      asked: raw.close_asked === true,
    };
  } catch {
    closePrefs = { action: 'minimize', asked: false };
  }
}

function saveClosePrefs(next: ClosePrefs): ClosePrefs {
  closePrefs = next;
  try {
    fs.mkdirSync(userDir(), { recursive: true });
    let doc: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(closePrefsFile(), 'utf-8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) doc = parsed as Record<string, unknown>;
    } catch { /* first write */ }
    fs.writeFileSync(
      closePrefsFile(),
      JSON.stringify({ ...doc, close_action: next.action, close_asked: next.asked }, null, 2),
    );
  } catch (e) {
    console.error('[main] failed to save close preference', e);
  }
  return closePrefs;
}
// last python failure, surfaced in Settings so "后端离线" is never a mystery
let lastBackendError = '';
let backendLogFile = '';
// guarded so a double-click on "安装" cannot run two extractors at once
let installBusy = false;

// ---- backend boot state machine -------------------------------------------
// `starting` is the important one: python imports torch + loads the model for
// 15–60 s before it answers /api/health. The UI used to paint that window as a
// red "后端离线", which reads as "it never started". Every state change is now
// broadcast so the renderer can show a boot ring with a live hint instead.
type ServerPhase = 'starting' | 'ready' | 'stopped' | 'error';
let serverPhase: ServerPhase = 'stopped';
let startStartedAt: number | null = null;
let startHint = '';
let startAttempt = 0;
let lastStartElapsedMs = 0;
// one shared promise = one python process, no matter how many callers ask
let startPromise: Promise<boolean> | null = null;
let stopping = false;
// bumped on every spawn; a slow attempt that lost its race must not repaint the UI
let bootGen = 0;

// supported layouts for a custom full-backend dir: backend-stage style
// (root/python/python.exe + root/site-packages) or cosyvoice-checkout style
// (root/.venv/Scripts/python.exe), both with server/app.py
function findPythonIn(root: string): string | null {
  const cands = [
    path.join(root, 'python', 'python.exe'),
    path.join(root, '.venv', 'Scripts', 'python.exe'),
    path.join(root, 'venv', 'Scripts', 'python.exe'),
    path.join(root, 'Scripts', 'python.exe'),
  ];
  return cands.find((c) => fs.existsSync(c)) || null;
}

function isDevCheckout(dir: string): boolean {
  return fs.existsSync(path.join(dir, '.venv', 'Scripts', 'python.exe'));
}

function codeDir(): string {
  const dev = path.resolve(__dirname, '..', '..', 'CosyVoice');
  const packaged = path.resolve(process.resourcesPath, 'backend');
  if (IS_DEV && fs.existsSync(path.join(dev, 'server', 'app.py'))) return dev;
  if (fs.existsSync(path.join(packaged, 'server', 'app.py'))) return packaged;
  return fs.existsSync(path.join(dev, 'server', 'app.py')) ? dev : packaged;
}

function gpuEnvDir(): string {
  return path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', 'env-gpu');
}

function cpuEnvDir(): string {
  return IS_DEV
    ? path.resolve(__dirname, '..', '..', 'backend-stage-cpu')
    : path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', 'env-cpu');
}

function bundledCpuEnvDir(): string {
  return path.resolve(process.resourcesPath, 'backend-cpu');
}

type ProviderPrefs = {
  cosyvoice?: { envKind?: 'gpu' | 'cpu' };
};

function providerPrefsFile(): string {
  return path.join(userDir(), 'provider-prefs.json');
}

function readProviderPrefs(): ProviderPrefs {
  try {
    const raw = JSON.parse(fs.readFileSync(providerPrefsFile(), 'utf-8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as ProviderPrefs : {};
  } catch {
    return {};
  }
}

function writeProviderPrefs(next: ProviderPrefs): void {
  try {
    fs.mkdirSync(userDir(), { recursive: true });
    fs.writeFileSync(providerPrefsFile(), JSON.stringify(next, null, 2));
  } catch (e) {
    console.error('[main] failed to save provider prefs', e);
  }
}

function resolveBackend(): { code: string; python: string; envPath: string; kind: 'gpu' | 'cpu' } | null {
  const gpu = gpuEnvDir();
  const cpu = cpuEnvDir();
  const bundled = bundledCpuEnvDir();
  const gpuOk = fs.existsSync(path.join(gpu, 'python', 'python.exe'));
  // a downloaded CPU env older than EXPECTED_ENV_VERSION predates the bundled
  // OpenVINO runtime; a fresh download is strictly newer, so skip the stale one
  const cpuOk = fs.existsSync(path.join(cpu, 'python', 'python.exe')) && envVersionAt(cpu) >= EXPECTED_ENV_VERSION;
  const bundledOk = fs.existsSync(path.join(bundled, 'python', 'python.exe'));
  const dev = path.resolve(__dirname, '..', '..', 'CosyVoice');
  const devOk = isDevCheckout(dev) && fs.existsSync(path.join(dev, 'server', 'app.py'));
  const use = (kind: 'gpu' | 'cpu') => {
    if (kind === 'gpu') return { code: codeDir(), python: path.join(gpu, 'python', 'python.exe'), envPath: path.join(gpu, 'site-packages'), kind };
    if (cpuOk) return { code: codeDir(), python: path.join(cpu, 'python', 'python.exe'), envPath: path.join(cpu, 'site-packages'), kind };
    if (bundledOk) return { code: codeDir(), python: path.join(bundled, 'python', 'python.exe'), envPath: path.join(bundled, 'site-packages'), kind };
    return null;
  };
  const pref = readProviderPrefs().cosyvoice?.envKind;
  if (pref === 'cpu') {
    const cpuChoice = use('cpu');
    if (cpuChoice) return cpuChoice;
    if (gpuOk) return use('gpu');
  } else if (pref === 'gpu' && gpuOk) {
    return use('gpu');
  }
  if (gpuOk) return use('gpu');
  const cpuChoice = use('cpu');
  if (cpuChoice) return cpuChoice;
  if (devOk) {
    return { code: dev, python: path.join(dev, '.venv', 'Scripts', 'python.exe'), envPath: '', kind: 'cpu' };
  }
  return null;
}

function voiceDir(): string {
  const bundled = path.resolve(process.resourcesPath, 'voices');
  if (IS_DEV) return path.resolve(__dirname, '..', '..', 'studio', 'resources', 'voices');
  return fs.existsSync(bundled) ? bundled : path.resolve(__dirname, '..', '..', 'studio', 'resources', 'voices');
}

function userDir(): string {
  return app.getPath('userData');
}

const EXPECTED_ENV_VERSION = 2;

function readAutoLoad(): boolean {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(userDir(), 'settings.json'), 'utf-8')).auto_load;
    return v === undefined ? true : !!v;
  } catch {
    return true;
  }
}

function readConfiguredPort(): number {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(userDir(), 'settings.json'), 'utf-8')).port;
    if (Number.isInteger(p) && p >= 1024 && p <= 65535) return p;
  } catch { /* default */ }
  return 51701;
}

let serverPort = 51701;
const serverUrlNow = () => `http://127.0.0.1:${serverPort}`;

function healthCheck(timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  return new Promise((resolve) => {
    const ping = () => {
      const req = http.get(`${serverUrlNow()}/api/health`, (res) => {
        res.resume();
        if (res.statusCode === 200) resolve(true);
        else retry();
      });
      req.on('error', retry);
      req.setTimeout(2000, () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) resolve(false);
      else setTimeout(ping, 1200);
    };
    ping();
  });
}

// Public entry point. Callers join the running attempt instead of spawning a
// twin python or (worse) reporting "failed" while the model is still loading.
function ensureServer(): Promise<boolean> {
  if (startPromise) return startPromise;
  const run = bootServer();
  const p: Promise<boolean> = run.finally(() => {
    // identity check: a restart may have detached us and started a newer boot
    if (startPromise === p) startPromise = null;
  });
  startPromise = p;
  return p;
}

async function bootServer(): Promise<boolean> {
  serverPort = readConfiguredPort();
  if (serverProc) {
    // python is alive but a previous attempt already gave up waiting; never
    // start a second process on top of it
    const ok = await healthCheck(10_000);
    serverAlive = ok;
    if (ok) setPhase('ready', '');
    else setPhase('starting', '推理进程仍在运行，但还没响应健康检查…');
    return ok;
  }
  if (await healthCheck(2500)) {
    console.log('[main] server already running, reusing');
    serverAlive = true;
    setPhase('ready', '');
    return true;
  }
  const backend = resolveBackend();
  if (!backend) {
    console.error('[main] no backend code/env found');
    lastBackendError = '未检测到推理环境，请到「下载管理」页下载 CPU 或 GPU 环境包';
    serverAlive = false;
    setPhase('error', lastBackendError);
    return false;
  }
  const py = backend.python;
  if (!fs.existsSync(py)) {
    console.error('[main] python not found:', py);
    lastBackendError = `推理环境的 Python 缺失：${py}`;
    serverAlive = false;
    setPhase('error', lastBackendError);
    return false;
  }
  const envPath = path.dirname(py);
  // Keep a real log. When the backend dies during import there is no window to
  // show it in, and "后端离线" with no reason is impossible to support.
  // The previous session is rotated to .prev instead of being truncated: a
  // failed launch writes its own log, and the restart that follows used to
  // erase exactly the evidence we need.
  backendLogFile = path.join(userDir(), 'backend.log');
  let logFd: number | null = null;
  try {
    fs.mkdirSync(path.dirname(backendLogFile), { recursive: true });
    try {
      if (fs.existsSync(backendLogFile) && fs.statSync(backendLogFile).size > 0) {
        fs.renameSync(backendLogFile, backendLogFile + '.prev');
      }
    } catch { /* a locked previous log must not block the boot */ }
    fs.writeFileSync(backendLogFile, '');
    logFd = fs.openSync(backendLogFile, 'a');
    fs.writeSync(logFd, `=== ${new Date().toISOString()} port=${serverPort} env=${backend.kind}\n`);
    fs.writeSync(logFd, `=== python=${py}\n=== cwd=${backend.code}\n`);
  } catch {
    logFd = null;
  }
  let stderrTail = '';
  const writeLog = (prefix: string, chunk: Buffer) => {
    const text = String(chunk);
    if (prefix === '[py:err]') {
      stderrTail = (stderrTail + text).slice(-8000);
    }
    if (logFd !== null) {
      try { fs.writeSync(logFd, text); } catch { /* disk gone */ }
    }
    if (prefix === '[py:err]') process.stderr.write(text);
    else process.stdout.write(text);
    noteBackendOutput(text);
  };
  lastBackendError = '';
  stopping = false;
  bootGen += 1;
  const gen = bootGen;
  startAttempt += 1;
  startStartedAt = Date.now();
  setPhase('starting', '正在初始化推理运行时…');
  const proc = spawn(py, ['server/app.py'], {
    cwd: backend.code,
    env: {
      ...process.env,
      PATH: envPath + path.delimiter + (process.env.PATH || ''),
      COSYVOICE_PORT: String(serverPort),
      COSYVOICE_VOICE_DIR: voiceDir(),
      COSYVOICE_USER_DIR: userDir(),
      PYTHONUNBUFFERED: '1',
      PYTHONNOUSERSITE: '1',
      // stdout is a pipe here, so Python falls back to the ANSI code page
      // (GBK on zh-CN) and any emoji print in third-party code — ov_cosyvoice
      // is full of ✅/⌛ — raises UnicodeEncodeError and kills OV inference.
      // Pin utf-8 with errors=replace so no library can ever crash on a glyph.
      PYTHONIOENCODING: 'utf-8:replace',
      PYTHONPATH: backend.envPath,
      COSYVOICE_LAZY: readAutoLoad() ? '0' : '1',
      // explicit so the server never has to guess where the IR drop landed
      COSYVOICE_OV_DIR: ovDest(),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc = proc;
  proc.stdout?.on('data', (d) => writeLog('[py:out]', d));
  proc.stderr?.on('data', (d) => writeLog('[py:err]', d));
  proc.on('error', (err) => {
    lastBackendError = `无法启动推理进程：${err.message}`;
    writeLog('[py:err]', Buffer.from(`spawn failed: ${err.message}\n`));
  });
  proc.on('exit', (code) => {
    console.log('[main] server exited with', code);
    // stopServer() detaches the process before killing it, so a detached child
    // here means the user asked for it; anything else is a real crash.
    const intentional = stopping || quitting || serverProc !== proc;
    if (!intentional && code !== 0) {
      const reason = lastErrorLine(stderrTail);
      if (reason) lastBackendError = reason;
    }
    try { if (logFd !== null) fs.closeSync(logFd); } catch { /* already closed */ }
    logFd = null;
    if (serverProc === proc) serverProc = null;
    if (gen !== bootGen) return; // stale attempt, a newer boot owns the UI state
    serverAlive = false;
    if (intentional) setPhase('stopped', '');
    else setPhase('error', lastBackendError || `推理进程已退出（代码 ${code}）`);
  });
  const ok = await healthCheck(180_000);
  if (gen !== bootGen) {
    // a newer attempt took over while we were waiting — do not touch the state
    return ok;
  }
  if (stopping) {
    // stopped (or restarted) while we were waiting — this attempt is void
    serverAlive = false;
    return false;
  }
  if (ok) {
    lastStartElapsedMs = startStartedAt ? Date.now() - startStartedAt : 0;
    serverAlive = true;
    setPhase('ready', '');
  } else {
    if (!lastBackendError) {
      lastBackendError = lastErrorLine(stderrTail) || '推理服务启动超时（180 秒内未响应 /api/health）';
    }
    serverAlive = false;
    // python may still be alive and merely slow — say so instead of "failed"
    setPhase(serverProc ? 'starting' : 'error', serverProc ? '仍在加载，稍后会自动重连…' : lastBackendError);
  }
  return ok;
}

// Hints derived from the python output, so the boot ring can say what it is
// waiting for instead of spinning silently for a minute.
const HINT_RULES: { re: RegExp; hint: string }[] = [
  { re: /address already in use|errno 10048/i, hint: '端口被占用，正在等待释放…' },
  { re: /model ready in|model ready/i, hint: '模型已加载，等待服务响应…' },
  { re: /Application startup complete/i, hint: '服务已启动，正在等待健康检查…' },
  { re: /lazy mode/i, hint: '服务已启动（模型按需加载）' },
  { re: /Loading (weights|llm|model)|load_state_dict|restore model/i, hint: '正在加载模型权重…' },
  { re: /No module named/i, hint: '缺少运行时依赖，正在收集错误…' },
  { re: /Traceback/i, hint: '启动过程中出现错误…' },
];
let lastHintAt = 0;

function noteBackendOutput(text: string): void {
  if (serverPhase !== 'starting') return;
  const hit = HINT_RULES.find((r) => r.re.test(text));
  if (!hit || hit.hint === startHint) return;
  // python prints whole tracebacks in one chunk; throttle the broadcasts
  if (Date.now() - lastHintAt < 600) return;
  lastHintAt = Date.now();
  setPhase('starting', hit.hint);
}

// Pull the most useful line out of a python traceback: the exception message
// beats a stack frame for a user-facing hint.
function lastErrorLine(text: string): string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '';
  const pick = [...lines].reverse().find((l) =>
    /Error|Exception|error:|failed|cannot|No module named/i.test(l),
  );
  return (pick || lines[lines.length - 1]).slice(0, 400);
}

function stopServer(): void {
  stopping = true;
  if (!serverProc) {
    serverAlive = false;
    setPhase('stopped', '');
    return;
  }
  const p = serverProc;
  serverProc = null;
  serverAlive = false;
  try { p.kill(); } catch { /* already gone */ }
  setPhase('stopped', '');
}

async function waitForServerDown(timeoutMs: number): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (!(await healthCheck(500))) return;
    await new Promise((r) => setTimeout(r, 300));
  }
}

async function restartServer(): Promise<boolean> {
  // A start already in flight is not a failure. Killing it throws away the
  // 15–60 s of python import + model load that just happened, which is exactly
  // how "点重启才成功" felt: the restart was killing a healthy boot.
  if (startPromise) {
    const inFlight = startPromise;
    const settled = await Promise.race([
      inFlight,
      new Promise<null>((r) => setTimeout(() => r(null), 45_000)),
    ]);
    if (settled === true) return true;
    // hung boot: detach so the respawn below is not forced to join it
    if (startPromise === inFlight) startPromise = null;
  }
  stopServer();
  // wait until the old process has actually released the port, otherwise the
  // immediate health check can see the dying server and "reuse" it
  await waitForServerDown(6000);
  return ensureServer();
}

function serverStatePayload() {
  return {
    running: serverAlive,
    pid: serverProc?.pid ?? null,
    port: serverPort,
    phase: serverPhase,
    startedAt: startStartedAt,
    hint: startHint,
    attempt: startAttempt,
    elapsedMs: serverPhase === 'starting' && startStartedAt
      ? Date.now() - startStartedAt
      : lastStartElapsedMs,
  };
}

function setPhase(phase: ServerPhase, hint?: string): void {
  const hintChanged = hint !== undefined && hint !== startHint;
  const phaseChanged = phase !== serverPhase;
  serverPhase = phase;
  if (hint !== undefined) startHint = hint;
  if (!phaseChanged && !hintChanged) return;
  broadcastServerState();
  // only rebuild the tray on real transitions: hints tick every few hundred ms
  // and rebuilding the menu would close it under the user's cursor
  if (phaseChanged) rebuildTrayMenu();
}

function broadcastServerState(): void {
  if (win && !win.isDestroyed()) {
    win.webContents.send('server:state', serverStatePayload());
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 660,
    frame: false,
    backgroundColor: '#FFFFFF',
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // Credit links live in the system browser; a bare <a target=_blank> would
  // otherwise open a chrome-less Electron window we do not control.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('maximize', () => win?.webContents.send('window:maximized', true));
  win.on('unmaximize', () => win?.webContents.send('window:maximized', false));
  // Tray app: closing the window keeps the backend alive in the notification area.
  win.on('close', (e) => {
    // Only hide when the tray is actually there — otherwise the app would
    // become unreachable with no window and no icon.
    if (quitting || !tray) return;
    e.preventDefault();
    if (!closePrefs.asked) {
      // First close: let the renderer show the app's own dialog and remember
      // the answer. Until a choice is saved, repeated clicks keep asking.
      // Restore first in case the window was closed from a minimized state.
      win?.show();
      if (win?.isMinimized()) win?.restore();
      win?.focus();
      win?.webContents.send('window:close-ask');
      return;
    }
    if (closePrefs.action === 'quit') {
      quitting = true;
      app.quit();
      return;
    }
    win?.hide();
  });
  win.on('show', () => win?.webContents.send('server:state', serverStatePayload()));
  if (IS_DEV) {
    win.loadURL('http://localhost:5173');
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

ipcMain.handle('win:minimize', () => win?.minimize());
ipcMain.handle('win:maximize', () => (win?.isMaximized() ? win?.unmaximize() : win?.maximize()));
ipcMain.handle('win:close', () => win?.close());
ipcMain.handle('win:closePrefs', () => closePrefs);
ipcMain.handle('win:setCloseAction', (_e, action: unknown) => {
  if (action !== 'minimize' && action !== 'quit') return closePrefs;
  return saveClosePrefs({ action, asked: true });
});
ipcMain.handle('win:answerCloseAsk', (_e, action: unknown) => {
  if (action === 'minimize' || action === 'quit') {
    saveClosePrefs({ action, asked: true });
    if (action === 'quit') {
      quitting = true;
      app.quit();
    } else {
      win?.hide();
    }
  }
  return closePrefs;
});

// ---- auxiliary panels -------------------------------------------------------
// The 对外服务 cards can be detached into an independent window. Messages are
// relayed between windows so the panel edits the same session state.
type PanelKind = 'stream';
const panelWins = new Map<string, BrowserWindow>();

function loadRendererPage(target: BrowserWindow, hash: string): void {
  if (IS_DEV) {
    void target.loadURL(`http://localhost:5173/#${hash}`);
  } else {
    void target.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { hash });
  }
}

function openPanel(kind: PanelKind, section?: string, opts?: { pin?: boolean; dark?: boolean }): { ok: boolean } {
  if (kind !== 'stream') return { ok: false };
  const key = `${kind}:${section || ''}`;
  const existing = panelWins.get(key);
  if (existing && !existing.isDestroyed()) {
    existing.show();
    existing.focus();
    return { ok: true };
  }
  const panel = new BrowserWindow({
    width: 620,
    height: 700,
    minWidth: 480,
    minHeight: 420,
    frame: false,
    resizable: true,
    maximizable: false,
    backgroundColor: opts?.dark ? '#0E1013' : '#FFFFFF',
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  panel.setMenuBarVisibility(false);
  panel.on('closed', () => panelWins.delete(key));
  if (opts?.pin) panel.setAlwaysOnTop(true);
  const hash = `panel=${kind}${section ? `&section=${encodeURIComponent(section)}` : ''}`;
  loadRendererPage(panel, hash);
  panelWins.set(key, panel);
  return { ok: true };
}

ipcMain.handle('panel:open', (_e, kind: PanelKind, section?: string, opts?: { pin?: boolean; dark?: boolean }) => openPanel(kind, section, opts));
ipcMain.handle('panel:close', (e) => {
  BrowserWindow.fromWebContents(e.sender)?.close();
  return { ok: true };
});
ipcMain.handle('panel:pin', (e, on: boolean) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w) return { ok: false, pinned: false };
  w.setAlwaysOnTop(!!on);
  return { ok: true, pinned: !!on };
});
ipcMain.handle('panel:state', (e) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  return { pinned: !!w?.isAlwaysOnTop() };
});
ipcMain.handle('panel:send', (e, msg: unknown) => {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.webContents === e.sender || w.isDestroyed()) continue;
    w.webContents.send('panel:msg', msg);
  }
  return { ok: true };
});
// Cloud/AI channels (cloud:*, ai:*, tts:cloud*); the secret store is created
// lazily on the first call, which is always after app 'ready'.
registerCloudIpc(() => win);
ipcMain.handle('window:show', () => {
  if (!win) createWindow();
  win?.show();
  win?.focus();
});
ipcMain.handle('server:url', () => serverUrlNow());
ipcMain.handle('server:state', () => serverStatePayload());
ipcMain.handle('backend:diagnostics', () => {
  const b = resolveBackend();
  return {
    running: serverAlive,
    port: serverPort,
    lastError: lastBackendError,
    logPath: backendLogFile || path.join(userDir(), 'backend.log'),
    logPrev: (backendLogFile || path.join(userDir(), 'backend.log')) + '.prev',
    phase: serverPhase,
    startedAt: startStartedAt,
    hint: startHint,
    python: b?.python || '',
    pythonExists: b ? fs.existsSync(b.python) : false,
    codeDir: b?.code || '',
    envKind: b?.kind || 'none',
    envPath: b?.envPath || '',
  };
});
ipcMain.handle('backend:openLog', async (_e, which?: 'prev') => {
  const base = backendLogFile || path.join(userDir(), 'backend.log');
  const p = which === 'prev' ? `${base}.prev` : base;
  if (!fs.existsSync(p)) {
    return { ok: false, message: which === 'prev' ? '还没有上一份日志（本次是第一次启动）' : '还没有后端日志（服务尚未启动过）' };
  }
  const err = await shell.openPath(p);
  return err ? { ok: false, message: err } : { ok: true, message: p };
});
ipcMain.handle('server:start', async () => {
  const ok = await ensureServer();
  return { ...serverStatePayload(), ok, running: ok, port: serverPort };
});
ipcMain.handle('server:stop', () => {
  stopServer();
  return { ok: true, running: false };
});
ipcMain.handle('server:restart', async (_e, opts?: { stopOnly?: boolean }) => {
  if (opts?.stopOnly) { stopServer(); return { ok: true, running: false }; }
  const before = Date.now();
  const ok = await restartServer();
  return { ...serverStatePayload(), ok, running: ok, port: serverPort, elapsedMs: Date.now() - before };
});
ipcMain.handle('app:relaunch', () => {
  quitting = true;
  app.relaunch();
  app.exit(0);
});

// ---- about page -----------------------------------------------------------
// Everything the detail page shows about the build comes from one place: the
// process that actually owns the version (main), not a hand-typed string in
// the renderer. In the browser preview there is no bridge, so the page falls
// back to a Vite-injected package version and the UA.
const OPEN_FOLDERS: Record<string, () => string> = {
  userData: () => userDir(),
  logs: () => app.getPath('logs'),
  install: () => path.dirname(app.getPath('exe')),
  audio: () => audioCacheDir(),
};

// Wizard prerequisites: which GPU is present (drives the "GPU 加速包" offer)
// and how much room the model download has to live in. Both are cached: the
// GPU probe spawns a shell, which is far too slow to run per render.
let gpuProbe: { at: number; name: string; cuda: boolean; vramMb: number; adapters: { name: string; vramMb: number; virtual: boolean }[] } | null = null;

// Remote-play / streaming tools install "virtual display adapters" that WMI
// lists like a real GPU (sometimes even first). Picking -First 1 once showed
// "GameViewer Virtual Display Adapter" as the user's graphics card, so every
// consumer now gets a filtered view and the raw list for display purposes.
const VIRTUAL_GPU_RE = /virtual|indirect|display\s*adapter\s*$|parsec|sunshine|gameviewer|todesk|duet|spacedesk|idd/i;

function probeGpu(): { name: string; cuda: boolean; vramMb: number; adapters: { name: string; vramMb: number; virtual: boolean }[] } {
  if (gpuProbe && Date.now() - gpuProbe.at < 60_000) return gpuProbe;
  let adapters: { name: string; vramMb: number; virtual: boolean }[] = [];
  try {
    const out = require('node:child_process').execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
        '(Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress)'],
      { encoding: 'utf8', timeout: 6000, windowsHide: true },
    ).trim();
    if (out) {
      const list = Array.isArray(JSON.parse(out)) ? JSON.parse(out) : [JSON.parse(out)];
      adapters = list.map((j: { Name?: string; AdapterRAM?: number }) => ({
        name: String(j.Name || '').trim(),
        vramMb: Math.round(Number(j.AdapterRAM || 0) / 1048576),
        virtual: VIRTUAL_GPU_RE.test(String(j.Name || '')),
      })).filter((a: { name: string }) => a.name);
    }
  } catch { /* no WMI / locked down: report unknown */ }
  // Hybrid laptops list the AMD/Intel iGPU first, so a plain "first real
  // adapter" pick reports the iGPU and hides the NVIDIA dGPU that CUDA runs on.
  // Prefer any NVIDIA adapter; only fall back to other vendors when none exist.
  const real = adapters.filter((a) => !a.virtual);
  const pick = real.find((a) => /nvidia/i.test(a.name))
    || real.find((a) => /radeon|arc|intel|amd/i.test(a.name))
    || real[0] || adapters[0];
  const name = pick?.name || '';
  const cuda = /nvidia/i.test(name);
  gpuProbe = { at: Date.now(), name, cuda, vramMb: pick?.vramMb || 0, adapters };
  return gpuProbe;
}

ipcMain.handle('app:gpu', () => probeGpu());

ipcMain.handle('app:disk', (_e, target?: string) => {
  const dir = typeof target === 'string' && target ? target : process.env.LOCALAPPDATA || '';
  try {
    const st = fs.statfsSync(dir || '.');
    return { ok: true, free: st.bavail * st.bsize, total: st.blocks * st.bsize };
  } catch (e) {
    return { ok: false, free: 0, total: 0, message: (e as Error).message };
  }
});

ipcMain.handle('app:info', () => ({
  name: app.getName(),
  version: app.getVersion(),
  packaged: app.isPackaged,
  electron: process.versions.electron || '',
  chrome: process.versions.chrome || '',
  node: process.versions.node || '',
  v8: process.versions.v8 || '',
  platform: process.platform,
  arch: process.arch,
  osVersion: process.getSystemVersion(),
  userData: userDir(),
  logs: app.getPath('logs'),
  exec: app.getPath('exe'),
}));

ipcMain.handle('app:openFolder', async (_e, which: unknown) => {
  const key = typeof which === 'string' ? which : '';
  const dir = OPEN_FOLDERS[key]?.();
  if (!dir) return { ok: false, message: '不认识的目录' };
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* read-only is fine, open will report */ }
  const err = await shell.openPath(dir);
  return err ? { ok: false, message: err } : { ok: true, message: dir };
});

// Only the pages this app actually credits. The about page should not be able
// to turn into a browser launcher for arbitrary URLs.
const TRUSTED_HOSTS = new Set([
  'github.com',
  'www.apache.org',
  'apache.org',
  'www.electronjs.org',
  'react.dev',
  'lucide.dev',
  'platform.deepseek.com',
  'api-docs.deepseek.com',
  'console.volcengine.com',
  'docs.volcengine.com',
  'bailian.console.aliyun.com',
  'help.aliyun.com',
]);
/** http is only for our own server. Plain loopback covers the default, but with
 *  LAN listening on the about page links to http://192.168.x.x:51701/docs, which
 *  is exactly what the user is meant to open on another device. Keep it to
 *  private ranges so this can never become a generic http launcher. */
const isLocalHost = (h: string): boolean =>
  h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]'
  || /^10\./.test(h)
  || /^192\.168\./.test(h)
  || /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  || h.endsWith('.local');

ipcMain.handle('app:openExternal', async (_e, raw: unknown) => {
  if (typeof raw !== 'string') return { ok: false };
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, message: '链接格式不对' }; }
  const local = u.protocol === 'http:' && isLocalHost(u.hostname);
  const trusted = u.protocol === 'https:' && TRUSTED_HOSTS.has(u.hostname);
  if (!local && !trusted) return { ok: false, message: '链接不在白名单里' };
  await shell.openExternal(u.toString());
  return { ok: true };
});


// Native file picker for env/model archives. Electron 32+ dropped File.path,
// so a renderer <input type=file> would hand us a bare File object; the setup
// page asks main for a real path instead.
ipcMain.handle('backend:pickArchive', async (_e, title: unknown) => {
  const dialogTitle = typeof title === 'string' && title.trim() ? title : '选择安装包';
  const filters = [
    { name: '安装包 (7z / zip)', extensions: ['7z', 'zip'] },
    { name: '所有文件', extensions: ['*'] },
  ];
  const res = win
    ? await dialog.showOpenDialog(win, { title: dialogTitle, properties: ['openFile'], filters })
    : await dialog.showOpenDialog({ title: dialogTitle, properties: ['openFile'], filters });
  if (res.canceled || !res.filePaths[0]) return { picked: false };
  return { picked: true, path: res.filePaths[0] };
});

// ---- synthesized audio cache ----
// IndexedDB is not guaranteed to work on the packaged `file://` origin, so
// every history clip is also mirrored to disk. The renderer reads memory first,
// then IndexedDB, then this folder.
function audioCacheDir(): string {
  return path.join(userDir(), 'audio');
}

function safeAudioId(id: unknown): string | null {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

ipcMain.handle('media:saveAudio', (_e, id: unknown, data: Uint8Array) => {
  const key = safeAudioId(id);
  if (!key || !data) return { ok: false };
  try {
    const dir = audioCacheDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${key}.wav`), Buffer.from(data));
    return { ok: true };
  } catch (e) {
    console.error('[main] saveAudio failed', e);
    return { ok: false };
  }
});

ipcMain.handle('media:readAudio', (_e, id: unknown) => {
  const key = safeAudioId(id);
  if (!key) return null;
  try {
    const buf = fs.readFileSync(path.join(audioCacheDir(), `${key}.wav`));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return null;
  }
});

ipcMain.handle('media:deleteAudio', (_e, id: unknown) => {
  const key = safeAudioId(id);
  if (!key) return { ok: false };
  try {
    fs.rmSync(path.join(audioCacheDir(), `${key}.wav`), { force: true });
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

ipcMain.handle('media:clearAudio', () => {
  try {
    fs.rmSync(audioCacheDir(), { recursive: true, force: true });
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

// Batch export: ask for one folder, then write every clip into it. Doing this
// through <a download> would pop a Save-As dialog per file under Electron.
// Export batches carry WAV clips or transcript side-cars (CSV/JSON), so the
// allow-list has to cover both; anything else is written as .wav.
const EXPORT_EXT = /\.(wav|csv|json|txt|md)$/i;
function safeExportName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const base = name.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!base) return null;
  return EXPORT_EXT.test(base) ? base : `${base}.wav`;
}

ipcMain.handle('media:exportBatch', async (_e, items: unknown) => {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return { ok: 0, failed: 0, canceled: true };

  const dialogTitle = '选择导出目录';
  const picked = win
    ? await dialog.showOpenDialog(win, { title: dialogTitle, properties: ['openDirectory', 'createDirectory'] })
    : await dialog.showOpenDialog({ title: dialogTitle, properties: ['openDirectory', 'createDirectory'] });
  if (picked.canceled || !picked.filePaths[0]) return { ok: 0, failed: list.length, canceled: true };

  const dir = picked.filePaths[0];
  const used = new Set<string>();
  let ok = 0;
  let failed = 0;

  for (const raw of list as Array<{ name?: unknown; data?: unknown }>) {
    const name = safeExportName(raw?.name);
    const data = raw?.data;
    if (!name || !(data instanceof Uint8Array) || data.byteLength === 0) {
      failed += 1;
      continue;
    }
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let final = name;
    let n = 2;
    while (used.has(final.toLowerCase())) {
      final = `${stem}_${n}${ext}`;
      n += 1;
    }
    try {
      fs.writeFileSync(path.join(dir, final), Buffer.from(data));
      used.add(final.toLowerCase());
      ok += 1;
    } catch (e) {
      console.error('[main] exportBatch write failed', final, e);
      failed += 1;
    }
  }
  if (ok > 0) void shell.openPath(dir);
  return { ok, failed, canceled: false, dir };
});

// ---- voice sharing (.cvvoice) ----
// A package is foreign input: inspectPackage only extracts allow-listed entry
// names and checks every hash before any audio reaches the backend.
interface ShareSession {
  dir: string;
  promptPath: string;
  manifest: VoicePackageManifest;
  createdAt: number;
}
const shareSessions = new Map<string, ShareSession>();
const SHARE_SESSION_TTL = 30 * 60_000;

function shareErr(e: unknown): string {
  if (e instanceof Error && e.name === 'AbortError') return '操作超时，请重试';
  return e instanceof Error ? e.message : String(e);
}

async function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function backendDetail(res: Response): Promise<string> {
  try {
    const body = await res.json() as { detail?: unknown };
    if (typeof body.detail === 'string' && body.detail) return body.detail;
  } catch { /* not json */ }
  return `HTTP ${res.status}`;
}

async function findDuplicateVoice(sha: string): Promise<{ id: string; name: string; source: 'user' | 'preset' } | null> {
  // Only user voices can be replaced; a package matching a shipped preset is
  // simply a new clone, so presets are not part of the duplicate scan.
  const roots: Array<{ root: string; source: 'user' | 'preset' }> = [
    { root: path.join(userDir(), 'voices'), source: 'user' },
  ];
  for (const { root, source } of roots) {
    let ids: string[] = [];
    try { ids = fs.readdirSync(root); } catch { continue; }
    for (const id of ids) {
      const dir = path.join(root, id);
      const wav = path.join(dir, 'prompt.wav');
      if (!fs.existsSync(wav)) continue;
      let digest = '';
      try { digest = sha256(fs.readFileSync(wav)); } catch { continue; }
      if (digest !== sha) continue;
      let name = id;
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as { name?: unknown };
        if (typeof meta.name === 'string' && meta.name) name = meta.name;
      } catch { /* keep id */ }
      return { id, name, source };
    }
  }
  return null;
}

ipcMain.handle('voice:shareExport', async (e, voiceId: unknown) => {
  if (typeof voiceId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(voiceId)) {
    return { ok: false, message: '无效的音色 ID' };
  }
  const dir = path.join(userDir(), 'voices', voiceId);
  const metaPath = path.join(dir, 'meta.json');
  if (!fs.existsSync(metaPath)) return { ok: false, message: '只能导出你自己克隆的音色' };
  const seven = sevenZipTool();
  if (!seven || !fs.existsSync(seven)) return { ok: false, message: '内置打包工具缺失' };

  let baseName = '我的音色';
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { name?: unknown };
    if (typeof meta.name === 'string' && meta.name.trim()) baseName = meta.name;
  } catch { /* fall back to default */ }
  baseName = baseName.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || '我的音色';

  const owner = BrowserWindow.fromWebContents(e.sender) ?? win;
  const saveOpts = {
    title: '导出音色分享包',
    defaultPath: path.join(app.getPath('documents'), `${baseName}${PACKAGE_EXT}`),
    filters: [{ name: '音色分享包', extensions: ['cvvoice'] }],
  };
  const picked = owner ? await dialog.showSaveDialog(owner, saveOpts) : await dialog.showSaveDialog(saveOpts);
  if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };

  const stage = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'cvvoice-export-'));
  try {
    const plan = buildExportStaging({ voiceDir: dir, stageDir: stage, appVersion: app.getVersion() });
    const zip = path.join(stage, 'voice.zip');
    await createZip(seven, stage, zip, plan.files);
    const dest = picked.filePath.toLowerCase().endsWith(PACKAGE_EXT) ? picked.filePath : `${picked.filePath}${PACKAGE_EXT}`;
    const part = `${dest}.part`;
    await fs.promises.copyFile(zip, part);
    try {
      await fs.promises.rename(part, dest);
    } catch (err) {
      await fs.promises.rm(part, { force: true }).catch(() => {});
      throw err;
    }
    return { ok: true, path: dest };
  } catch (err) {
    console.error('[main] share export failed', err);
    return { ok: false, message: shareErr(err) };
  } finally {
    fs.promises.rm(stage, { recursive: true, force: true }).catch(() => {});
  }
});

ipcMain.handle('voice:sharePick', async () => {
  const opts = {
    title: '导入音色分享包',
    properties: ['openFile' as const],
    filters: [{ name: '音色分享包', extensions: ['cvvoice'] }],
  };
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (res.canceled || !res.filePaths[0]) return { picked: false };
  return { picked: true, path: res.filePaths[0] };
});

ipcMain.handle('voice:shareInspect', async (_e, filePath: unknown) => {
  if (typeof filePath !== 'string' || !filePath) return { ok: false, error: '无效的文件路径' };
  if (!filePath.toLowerCase().endsWith(PACKAGE_EXT)) {
    return { ok: false, error: '请选择 .cvvoice 音色分享包' };
  }
  if (!fs.existsSync(filePath)) return { ok: false, error: '文件不存在或已被移动' };
  const seven = sevenZipTool();
  if (!seven || !fs.existsSync(seven)) return { ok: false, error: '内置解压工具缺失' };

  const work = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'cvvoice-import-'));
  try {
    const res = await inspectPackage({ archivePath: filePath, sevenZip: seven, workDir: work });
    if (!res.ok || !res.manifest || !res.promptPath || !res.promptSha) {
      await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
      return { ok: false, error: '分享包未通过校验', report: res.report };
    }
    const duplicate = await findDuplicateVoice(res.promptSha);
    const token = crypto.randomUUID();
    shareSessions.set(token, {
      dir: work,
      promptPath: res.promptPath,
      manifest: res.manifest,
      createdAt: Date.now(),
    });
    for (const [key, sess] of shareSessions) {
      if (Date.now() - sess.createdAt > SHARE_SESSION_TTL) {
        shareSessions.delete(key);
        fs.promises.rm(sess.dir, { recursive: true, force: true }).catch(() => {});
      }
    }
    return { ok: true, token, report: res.report, preview: res.preview, duplicate };
  } catch (err) {
    await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
    return { ok: false, error: shareErr(err) };
  }
});

ipcMain.handle('voice:shareImport', async (e, req: unknown) => {
  const body = (req ?? {}) as { token?: unknown; skipCheck?: unknown; duplicateAction?: unknown; replaceId?: unknown };
  const token = typeof body.token === 'string' ? body.token : '';
  const sess = shareSessions.get(token);
  if (!sess) return { ok: false, message: '分享会话已过期，请重新选择文件' };
  if (!(await healthCheck(2500))) {
    return { ok: false, message: '推理服务未运行，请先在合成页等待服务就绪' };
  }
  const sender = e.sender;
  const send = (phase: string, message: string): void => {
    try { sender.send('voice:shareProgress', { token, phase, message }); } catch { /* window closed */ }
  };
  let createdId: string | null = null;
  const rollback = async (): Promise<void> => {
    if (!createdId) return;
    const id = createdId;
    createdId = null;
    await fetchWithTimeout(`${serverUrlNow()}/api/voices/${encodeURIComponent(id)}?purge=1`, { method: 'DELETE' }, 15_000)
      .catch(() => undefined);
  };

  // The old voice is only removed after the new one is fully validated, so a
  // failed import can never cost the user the voice it was meant to replace.
  const replaceId = body.duplicateAction === 'replace' && typeof body.replaceId === 'string'
    && /^[A-Za-z0-9_-]{1,64}$/.test(body.replaceId) ? body.replaceId : null;

  try {
    send('install', '正在写入音色…');
    const prompt = await fs.promises.readFile(sess.promptPath);
    const form = new FormData();
    form.append('wav', new Blob([prompt], { type: 'audio/wav' }), 'prompt.wav');
    form.append('prompt_text', sess.manifest.voice.prompt_text);
    form.append('name', sess.manifest.voice.name);
    form.append('tags', sess.manifest.voice.tags.join(' '));
    form.append('origin', JSON.stringify({
      schema: PACKAGE_SCHEMA,
      imported_at: Date.now(),
      audio_sha256: sess.manifest.audio.sha256,
      author: sess.manifest.author || '',
    }));
    const res = await fetchWithTimeout(`${serverUrlNow()}/api/clone`, { method: 'POST', body: form }, 120_000);
    if (!res.ok) return { ok: false, message: `写入失败：${await backendDetail(res)}` };
    const meta = await res.json() as { id: string; name: string };
    createdId = meta.id;

    if (body.skipCheck !== true) {
      send('synth', '正在用该音色试合成，验证是否可用…');
      const check = await fetchWithTimeout(
        `${serverUrlNow()}/api/tts?voice_id=${encodeURIComponent(meta.id)}`
        + `&text=${encodeURIComponent('你好，这是音色分享导入测试。')}&speed=1&seed=0`,
        { method: 'POST' }, 300_000,
      );
      if (!check.ok) {
        const detail = await backendDetail(check);
        await rollback();
        return { ok: false, message: `试合成失败：${detail}` };
      }
      const info = parseWav(Buffer.from(await check.arrayBuffer()));
      if (!info.ok || info.durationS < 0.4 || info.rms < 0.003) {
        await rollback();
        return { ok: false, message: '试合成产出无效（空音频），这个音色可能无法正常使用' };
      }
      send('done', `试合成通过 · ${info.durationS.toFixed(1)} 秒`);
    }

    if (replaceId && replaceId !== meta.id) {
      send('install', '正在替换旧音色…');
      const del = await fetchWithTimeout(
        `${serverUrlNow()}/api/voices/${encodeURIComponent(replaceId)}?purge=1`,
        { method: 'DELETE' }, 20_000,
      ).catch(() => null);
      if (!del || (!del.ok && del.status !== 404)) {
        console.warn('[main] share import: could not remove replaced voice', replaceId, del?.status);
      }
    }

    shareSessions.delete(token);
    fs.promises.rm(sess.dir, { recursive: true, force: true }).catch(() => {});
    return { ok: true, voice: { id: meta.id, name: meta.name } };
  } catch (err) {
    await rollback();
    return { ok: false, message: shareErr(err) };
  }
});

ipcMain.handle('voice:shareDiscard', async (_e, token: unknown) => {
  if (typeof token !== 'string') return { ok: false };
  const sess = shareSessions.get(token);
  if (!sess) return { ok: true };
  shareSessions.delete(token);
  await fs.promises.rm(sess.dir, { recursive: true, force: true }).catch(() => {});
  return { ok: true };
});

// One-time GPU inference env installation: extract .7z/.zip into
// %LOCALAPPDATA%\CosyVoiceStudio\env-gpu using the bundled 7za.
async function installEnv(archivePath: string, kind: 'gpu' | 'cpu', signal?: AbortSignal): Promise<{ ok: boolean; message: string; dir?: string }> {
  if (installBusy) return { ok: false, message: '另一个安装任务正在进行，请稍候' };
  if (signal?.aborted) return { ok: false, message: '已取消' };
  if (!archivePath || !fs.existsSync(archivePath)) return { ok: false, message: '找不到推理环境包文件' };
  if (kind !== 'gpu' && kind !== 'cpu') return { ok: false, message: '未知的环境类型' };
  const sevenZip = sevenZipTool();
  if (!sevenZip) return { ok: false, message: '内置解压工具缺失' };
  installBusy = true;
  try {
    const base = path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio');
    const tmp = path.join(base, 'env-extract');
    const dest = path.join(base, kind === 'gpu' ? 'env-gpu' : 'env-cpu');
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    const code = await extractArchive(archivePath, tmp, kind === 'gpu' ? 'env-gpu' : 'env-cpu', signal);
    if (signal?.aborted) {
      fs.rmSync(tmp, { recursive: true, force: true });
      return { ok: false, message: '已取消' };
    }
    if (code !== 0) {
      fs.rmSync(tmp, { recursive: true, force: true });
      return { ok: false, message: `解压失败（exit ${code}）` };
    }
    sendInstallProgress(kind === 'gpu' ? 'env-gpu' : 'env-cpu', 100, 'finalize');
    // archive contains python/ + site-packages/ (optionally nested in one root dir)
    const src = collapseSingleRoot(tmp);
    if (!fs.existsSync(path.join(src, 'python', 'python.exe'))) {
      fs.rmSync(tmp, { recursive: true, force: true });
      return { ok: false, message: '推理环境包结构不正确（缺少 python/python.exe）' };
    }
    // replace atomically-ish: move the old env aside before renaming the new one
    const old = path.join(base, `env-${kind}-old`);
    fs.rmSync(old, { recursive: true, force: true });
    if (fs.existsSync(dest)) {
      try { fs.renameSync(dest, old); } catch { fs.rmSync(dest, { recursive: true, force: true }); }
    }
    try {
      fs.renameSync(src, dest);
    } catch (e) {
      // cross-device fallback
      fs.cpSync(src, dest, { recursive: true });
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    fs.rmSync(old, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.writeFileSync(path.join(dest, 'env-meta.json'), JSON.stringify({ env_version: EXPECTED_ENV_VERSION, kind, installed_at: Date.now() }));
    return { ok: true, message: (kind === 'gpu' ? 'GPU' : 'CPU') + ' 推理环境安装完成', dir: dest };
  } catch (e) {
    if (signal?.aborted) {
      try { fs.rmSync(path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', 'env-extract'), { recursive: true, force: true }); } catch { /* ignore */ }
      return { ok: false, message: '已取消' };
    }
    console.error('[main] env install failed', e);
    return { ok: false, message: `安装失败：${(e as Error).message}` };
  } finally {
    installBusy = false;
  }
}

ipcMain.handle('backend:install', (_e, archivePath: string, kind: 'gpu' | 'cpu') => installEnv(archivePath, kind));

ipcMain.handle('backend:uninstall', (_e, kind: 'gpu' | 'cpu') => {
  const dir = path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', kind === 'gpu' ? 'env-gpu' : 'env-cpu');
  if (!fs.existsSync(dir)) return { ok: false, message: '该环境未安装' };
  stopServer();
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, message: '已卸载，重启应用生效' };
});

function envVersionAt(dir: string): number {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'env-meta.json'), 'utf-8')).env_version ?? 1;
  } catch {
    return 1; // legacy installs assumed compatible
  }
}

function readEnvVersion(kind: 'gpu' | 'cpu'): number {
  return envVersionAt(path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', kind === 'gpu' ? 'env-gpu' : 'env-cpu'));
}

function cosyBackendStatus() {
  const b = resolveBackend();
  const la = process.env.LOCALAPPDATA || '';
  const gpuInstalled = fs.existsSync(path.join(la, 'CosyVoiceStudio', 'env-gpu', 'python', 'python.exe'));
  const userCpu = fs.existsSync(path.join(la, 'CosyVoiceStudio', 'env-cpu', 'python', 'python.exe'));
  // CPU env is a download now; installs made before 0.3.62 still carry the
  // bundled copy in resources — keep reporting it so their download page does
  // not claim "未安装" while the app is actually running fine.
  const cpuBundled = fs.existsSync(path.join(bundledCpuEnvDir(), 'python', 'python.exe'));
  const cpuInstalled = userCpu || cpuBundled;
  const gpuVer = gpuInstalled ? readEnvVersion('gpu') : 0;
  const cpuVer = userCpu ? readEnvVersion('cpu') : 0;
  return {
    installed: !!b,
    dir: b?.code || '',
    envKind: b?.kind || 'none',
    envDir: b?.envPath || '',
    gpuInstalled, cpuInstalled, cpuBundled, cpuDownloaded: userCpu,
    gpuCompatible: !gpuInstalled || gpuVer >= EXPECTED_ENV_VERSION,
    // only a *downloaded* CPU env can be stale — a bundled copy shipped with
    // the build itself, so it can never be incompatible
    cpuCompatible: !userCpu || cpuVer >= EXPECTED_ENV_VERSION,
    autoLoad: readAutoLoad(),
  };
}

ipcMain.handle('backend:status', () => cosyBackendStatus());

// pick + validate an external backend directory (user's own CosyVoice env)
// 7za with -bsp1 prints " 12%" progress to stdout (CR-separated). Forward it to
// the renderer so the install overlay can show a real ring instead of guessing.
type InstallKind = 'env-gpu' | 'env-cpu' | 'models';

function sendInstallProgress(kind: InstallKind, percent: number, phase: 'extract' | 'finalize'): void {
  if (win && !win.isDestroyed()) {
    win.webContents.send('install:progress', { kind, percent: Math.max(0, Math.min(100, percent)), phase });
  }
}

function sevenZipTool(): string | null {
  const bundled = path.resolve(process.resourcesPath, 'tools', '7za.exe');
  const fallback = path.resolve(__dirname, '..', 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');
  const tool = fs.existsSync(bundled) ? bundled : fallback;
  return fs.existsSync(tool) ? tool : null;
}

// 7za only prints its "NN%" meter when stdout is a console — piped it stays at
// 0%, which is why the old bar never moved. Instead list the archive once to
// learn how many entries it holds, then count the "- <path>" lines that
// `x -bb1` streams for every extracted entry.
function archiveEntryCount(tool: string, archivePath: string): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn(tool, ['l', '-slt', archivePath], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout?.on('data', (d) => { out += String(d); });
    p.on('exit', () => {
      const sep = out.indexOf('----------');
      const body = sep >= 0 ? out.slice(sep) : '';
      const n = (body.match(/^Path = /gm) || []).length;
      resolve(n);
    });
    p.on('error', () => resolve(0));
  });
}

async function extractArchive(archivePath: string, tmp: string, kind: InstallKind, signal?: AbortSignal): Promise<number> {
  if (signal?.aborted) return 1;
  const tool = sevenZipTool();
  if (!tool) return 1;
  const total = await archiveEntryCount(tool, archivePath);
  if (signal?.aborted) return 1;
  return new Promise<number>((resolve) => {
    const p = spawn(tool, ['x', '-y', '-bb1', `-o${tmp}`, archivePath], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const onAbort = (): void => { p.kill(); };
    signal?.addEventListener('abort', onAbort, { once: true });
    let seen = 0;
    let buf = '';
    let lastSent = 0;
    const onChunk = (chunk: Buffer) => {
      buf += String(chunk);
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('- ')) continue;
        seen += 1;
      }
      if (total > 0) {
        const now = Date.now();
        if (now - lastSent > 120) {
          lastSent = now;
          const pct = Math.min(99, Math.round((seen / total) * 100));
          sendInstallProgress(kind, pct, 'extract');
        }
      }
    };
    p.stdout?.on('data', onChunk);
    p.stderr?.on('data', onChunk);
    sendInstallProgress(kind, 0, 'extract');
    p.on('exit', (c) => {
      signal?.removeEventListener('abort', onAbort);
      // flush a trailing line without a newline
      if (buf.startsWith('- ')) seen += 1;
      if (!signal?.aborted && total > 0) sendInstallProgress(kind, Math.min(99, Math.round((seen / total) * 100)), 'extract');
      resolve(signal?.aborted ? 1 : (c ?? 1));
    });
    p.on('error', () => { signal?.removeEventListener('abort', onAbort); resolve(1); });
  });
}

function collapseSingleRoot(tmp: string): string {
  const entries = fs.readdirSync(tmp);
  if (entries.length === 1 && fs.statSync(path.join(tmp, entries[0])).isDirectory()) {
    return path.join(tmp, entries[0]);
  }
  return tmp;
}

ipcMain.handle('models:install', async (_e, archivePath: string) => {
  if (installBusy) return { ok: false, message: '另一个安装任务正在进行，请稍候' };
  if (!archivePath || !fs.existsSync(archivePath)) return { ok: false, message: '找不到模型包文件' };
  installBusy = true;
  try {
    const base = path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio');
    const modelsRoot = path.join(base, 'models');
    const tmp = path.join(base, 'models-extract');
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    const code = await extractArchive(archivePath, tmp, 'models');
    if (code !== 0) {
      fs.rmSync(tmp, { recursive: true, force: true });
      return { ok: false, message: `解压失败（exit ${code}）` };
    }
    sendInstallProgress('models', 100, 'finalize');
    const src = collapseSingleRoot(tmp);
    // locate the dir holding cosyvoice3.yaml (up to 3 levels deep)
    let modelDir: string | null = null;
    const findYaml = (root: string, depth: number): string | null => {
      if (fs.existsSync(path.join(root, 'cosyvoice3.yaml'))) return root;
      if (depth >= 3) return null;
      for (const e of fs.readdirSync(root)) {
        const p = path.join(root, e);
        if (fs.statSync(p).isDirectory()) {
          const r = findYaml(p, depth + 1);
          if (r) return r;
        }
      }
      return null;
    };
    modelDir = findYaml(src, 0);
    if (!modelDir) {
      fs.rmSync(tmp, { recursive: true, force: true });
      return { ok: false, message: '模型包结构不正确（未找到 cosyvoice3.yaml）' };
    }
    const dest = path.join(modelsRoot, path.basename(modelDir));
    fs.mkdirSync(modelsRoot, { recursive: true });
    if (fs.existsSync(dest)) {
      fs.rmSync(tmp, { recursive: true, force: true });
      return { ok: true, message: '模型已存在，无需重复安装', dir: dest, already: true };
    }
    try {
      fs.renameSync(modelDir, dest);
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // cross-device fallback: manual copy
      fs.cpSync(modelDir, dest, { recursive: true });
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    return { ok: true, message: '模型安装完成', dir: dest };
  } catch (e) {
    console.error('[main] model install failed', e);
    return { ok: false, message: `安装失败：${(e as Error).message}` };
  } finally {
    installBusy = false;
  }
});

/** Where the weights are, if they are anywhere the server would find them. */
function findModelOnDisk(): string {
  const local = path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', 'models');
  const cands = [
    process.env.COSYVOICE_MODEL_DIR || '',
    path.join(local, MODEL_DIR_NAME),
    path.resolve(process.resourcesPath, 'backend', 'pretrained_models', MODEL_DIR_NAME),
    path.resolve(__dirname, '..', '..', 'CosyVoice', 'pretrained_models', MODEL_DIR_NAME),
    path.join(local, 'Fun-CosyVoice3-0.5B'),
  ];
  for (const c of cands) {
    if (c && fs.existsSync(path.join(c, 'cosyvoice3.yaml'))) return c;
  }
  return '';
}

ipcMain.handle('models:status', () => {
  const dir = findModelOnDisk();
  return { found: !!dir, dir };
});

// Removing the weights frees 5+ GB, but only the copy the app itself
// downloaded lives under %LOCALAPPDATA%\CosyVoiceStudio — a checkout or a
// resources-bundled copy must not be deleted from here.
ipcMain.handle('models:uninstall', () => {
  const dir = findModelOnDisk();
  if (!dir) return { ok: false, message: '模型尚未安装' };
  const localModels = path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', 'models');
  const rel = path.relative(localModels, dir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, message: '该模型不在应用数据目录内（内置或外部目录），请手动删除以释放空间' };
  }
  stopServer();
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, message: '模型文件已卸载，重启应用生效' };
});

ipcMain.handle('dl:uninstall-ov', () => {
  const dir = ovDest();
  if (!fs.existsSync(path.join(dir, 'openvino_model.xml'))) return { ok: false, message: 'OpenVINO 模型未下载' };
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, message: 'OpenVINO 模型已卸载' };
});

// ---- external local engines (IndexTTS-2.5 / GPT-SoVITS V5) -----------------

function isEngineId(v: unknown): v is EngineId {
  return typeof v === 'string' && ENGINE_IDS.includes(v);
}

ipcMain.handle('engine:status', () => {
  return ENGINE_IDS.map((id) => engineStatus(userDir(), id));
});

ipcMain.handle('engine:install', async (_e, id: unknown, opts?: { variant?: string }) => {
  if (!isEngineId(id)) return { ok: false, message: '未知的本地引擎' };
  if (dlJob?.isRunning || installBusy) return { ok: false, message: '已有下载任务在进行' };
  return installEngine(userDir(), id, opts, {
    emit: sendDl,
    setJob: (j) => { dlJob = j; },
  });
});

ipcMain.handle('engine:installEnv', async (_e, id: unknown, kind: unknown) => {
  if (!isEngineId(id)) return { ok: false, message: '未知的本地引擎' };
  if (kind !== 'gpu' && kind !== 'cpu') return { ok: false, message: '未知的运行环境类型' };
  if (dlJob?.isRunning || installBusy) return { ok: false, message: '已有下载或安装任务在进行' };
  return installEngineEnv(userDir(), id, { kind }, {
    emit: sendDl,
    setJob: (j) => { dlJob = j; },
  });
});

ipcMain.handle('engine:configure', (_e, id: unknown, patch: EnginePatch) => {
  if (!isEngineId(id)) return { ok: false, message: '未知的本地引擎' };
  try {
    configureEngine(userDir(), id, patch || {});
    return { ok: true, message: '已保存，重启推理服务后生效' };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
});

ipcMain.handle('engine:uninstall', (_e, id: unknown) => {
  if (!isEngineId(id)) return { ok: false, message: '未知的本地引擎' };
  if (dlJob?.isRunning) return { ok: false, message: '下载任务进行中，无法卸载' };
  return uninstallEngine(userDir(), id);
});

ipcMain.handle('engine:pickPath', async (_e, kind: 'dir' | 'file', title?: string, start?: string) => {
  const opts = {
    title: title || '选择路径',
    defaultPath: start || undefined,
    properties: (kind === 'dir' ? ['openDirectory'] : ['openFile']) as ('openDirectory' | 'openFile')[],
  };
  const r = win && !win.isDestroyed()
    ? await dialog.showOpenDialog(win, opts)
    : await dialog.showOpenDialog(opts);
  if (r.canceled || !r.filePaths.length) return { picked: false };
  return { picked: true, path: r.filePaths[0] };
});

ipcMain.handle('engine:openFolder', async (_e, id: unknown, which?: 'base' | 'src' | 'models' | 'log') => {
  if (!isEngineId(id)) return { ok: false, message: '未知的本地引擎' };
  const p = resolveEnginePaths(userDir(), id);
  const target = which === 'src' ? p.src : which === 'models' ? p.models : which === 'log' ? p.log : p.base;
  if (!fs.existsSync(target)) return { ok: false, message: '路径尚未创建' };
  const err = await shell.openPath(target);
  return err ? { ok: false, message: err } : { ok: true };
});

// ---- ModelScope downloader -------------------------------------------------
// Models are no longer shipped in the installer (9 GB). They are pulled from
// ModelScope on first run; the same code path also fetches the optional GPU
// env archive from a dataset repo, so there is one progress bar, one resume
// implementation and one checksum policy for both.
const MODEL_REPO = process.env.COSYVOICE_MODEL_REPO || 'FunAudioLLM/Fun-CosyVoice3-0.5B-2512';
const MODEL_DIR_NAME = process.env.COSYVOICE_MODEL_NAME || 'Fun-CosyVoice3-0.5B-2512';
// The GPU env archive is hosted as a plain file inside a ModelScope *model*
// repo rather than a dataset: the model repo file API is the one that is
// verified to work without auth and it accepts arbitrary binaries (git LFS),
// so one downloader covers both jobs. Override with COSYVOICE_ENV_REPO.
const ENV_REPO = process.env.COSYVOICE_ENV_REPO ?? 'yuukisnow/cosyvoice-studio-env';
const ENV_ARCHIVE = process.env.COSYVOICE_ENV_ARCHIVE || 'CosyVoice_Env_GPU.7z';
// The CPU env used to ship inside the installer (resources/backend-cpu); it now
// lives in the same ModelScope repo under a fixed name, like the GPU drop.
const ENV_ARCHIVE_CPU = process.env.COSYVOICE_ENV_ARCHIVE_CPU || 'CosyVoice_Env_CPU.7z';
// Converted OpenVINO graphs (2.7 GB). Separate from the .pt drop because the two
// engines are alternatives, not a superset: a torch user should not pay for the
// IR files and an iGPU user should not pay for 5 GB of PyTorch weights.
const OV_REPO = process.env.COSYVOICE_OV_REPO || 'snake7gun/Fun-CosyVoice3-0.5B-2512-fp16-ov';
const OV_DIR_NAME = process.env.COSYVOICE_OV_NAME || 'Fun-CosyVoice3-0.5B-2512-ov';

let dlJob: JobHandle | null = null;
let dlLast: DlProgress | null = null;
let dlPlan: { at: number; files: number; lite: number; full: number; ov: number } | null = null;

function modelsDest(): string {
  return path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', 'models', MODEL_DIR_NAME);
}

function ovDest(): string {
  return path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', 'models', OV_DIR_NAME);
}

function sendDl(p: DlProgress): void {
  dlLast = p;
  if (win && !win.isDestroyed()) win.webContents.send('dl:progress', p);
}

// Sizes drive the wizard copy ("精简 5.4 GB / 完整 9.1 GB") and the disk check,
// so they are read from the repo instead of being hardcoded and going stale.
ipcMain.handle('dl:plan', async (_e, opts?: { refresh?: boolean }) => {
  if (dlPlan && !opts?.refresh && Date.now() - dlPlan.at < 10 * 60_000) {
    return { ok: true, ...dlPlan };
  }
  try {
    const files = await listRepo('models', MODEL_REPO);
    const bytes = variantBytes(files);
    // The OV repo is a separate listing; a failure there must not break the
    // model plan, so it degrades to "unknown size" instead of throwing.
    let ov = 0;
    try {
      ov = variantBytes(await listRepo('models', OV_REPO)).ov;
    } catch { /* leave 0 */ }
    dlPlan = { at: Date.now(), files: files.length, lite: bytes.lite, full: bytes.full, ov };
    return { ok: true, ...dlPlan };
  } catch (e) {
    return { ok: false, message: `无法连接 ModelScope：${(e as Error).message}` };
  }
});

// ---- App update ------------------------------------------------------------
// The installer and a tiny manifest live in the same ModelScope repo as the
// env archive. latest.json: { version, file, size?, notes? }. Hosting there
// keeps the whole update path China-direct and auth-free, like the downloads
// above. A failed check must never block the page: everything degrades to a
// message the renderer can show.

type UpdateManifest = { version: string; file: string; size?: number; notes?: string };

function cmpVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

async function readUpdateManifest(): Promise<{
  ok: boolean; message?: string;
  current?: string; latest?: string; file?: string; size?: number; notes?: string;
  updateAvailable?: boolean; staged?: boolean;
}> {
  const current = app.getVersion();
  try {
    const m: UpdateManifest = await fetchRepoJson('models', ENV_REPO, 'latest.json');
    if (!m || typeof m.version !== 'string' || typeof m.file !== 'string') {
      return { ok: false, message: '版本清单格式不对（latest.json）', current };
    }
    const updateAvailable = cmpVersions(m.version, current) > 0;
    const s = stagedInstaller();
    return {
      ok: true, current, latest: m.version, file: m.file,
      size: Number(m.size) || 0, notes: m.notes || '',
      updateAvailable, staged: updateAvailable && !!s && s.file === m.file,
    };
  } catch (e) {
    return { ok: false, message: `检查更新失败：${(e as Error).message}`, current };
  }
}

ipcMain.handle('updater:check', () => readUpdateManifest());

function appUpdateDir(): string {
  return path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', 'app-update');
}

/** Newest installer this app downloaded, if any. */
function stagedInstaller(): { file: string; path: string } | null {
  const dir = appUpdateDir();
  try {
    const rows = fs.readdirSync(dir)
      .filter((f) => /\.exe$/i.test(f))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    return rows.length ? { file: rows[0].f, path: path.join(dir, rows[0].f) } : null;
  } catch {
    return null;
  }
}

// A finished install leaves its setup exe behind (~200 MB). Anything at or
// below the running version can never be needed again.
function cleanStaleInstallers(): void {
  const dir = appUpdateDir();
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return; }
  const current = app.getVersion();
  for (const name of names) {
    if (!/\.exe$/i.test(name)) continue;
    const ver = name.match(/^(?:Voice_Desktop|CosyVoice_Studio)_([\d.]+)/)?.[1];
    if (!ver || cmpVersions(ver, current) <= 0) {
      try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* installer still running */ }
    }
  }
}

// The regular NSIS wizard needs the old app gone before it copies files, and
// the user has to click through it. runAfterFinish then relaunches the new
// version by itself; quitting here keeps our own shutdown (backend, tray)
// graceful instead of letting NSIS kill the process mid-flight.
ipcMain.handle('updater:install', () => {
  const s = stagedInstaller();
  if (!s) return { ok: false, message: '安装包不存在，请重新下载' };
  const child = spawn(s.path, [], { detached: true, stdio: 'ignore', cwd: path.dirname(s.path) });
  child.unref();
  setTimeout(() => {
    quitting = true;
    app.quit();
  }, 1200);
  return { ok: true, message: '安装程序已打开，完成安装后会自动启动新版本' };
});

async function cleanupJobTemp(job: string): Promise<void> {
  const retryRm = async (dir: string): Promise<void> => {
    for (let i = 0; i < 6; i += 1) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* retry */ }
      if (!fs.existsSync(dir)) return;
      await new Promise((r) => setTimeout(r, 150));
    }
  };
  if (job === 'models') {
    cleanPartials(modelsDest());
  } else if (job === 'ov') {
    cleanPartials(ovDest());
  } else if (job === 'env-gpu' || job === 'env-cpu') {
    const base = path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio');
    await retryRm(path.join(base, 'env-download'));
    await retryRm(path.join(base, 'env-extract'));
  } else if (job === 'app-update') {
    cleanPartials(appUpdateDir());
  } else if (job.startsWith('engine-')) {
    cleanEngineTemp(userDir(), job.slice('engine-'.length));
  }
}

async function startDlJob(opts: { job: 'models' | 'env-gpu' | 'env-cpu' | 'ov' | 'app-update'; variant?: ModelVariant }) {
  if (dlJob?.isRunning) return { ok: false, message: '已有下载任务在进行' };
  const job = opts?.job;
  if (job === 'models') {
    const dest = modelsDest();
    const dl = new RepoDownloader(
      { job: 'models', kind: 'models' as RepoKind, repo: MODEL_REPO, dest, variant: opts.variant || 'lite' },
      sendDl,
    );
    dlJob = dl;
    const r = await dl.run();
    if (r.ok) {
      // the running python was started before the weights existed: it is in
      // model-less mode and would answer 503 until restarted
      void restartServer();
    }
    return r;
  }
  if (job === 'ov') {
    const dest = ovDest();
    const dl = new RepoDownloader(
      { job: 'ov', kind: 'models' as RepoKind, repo: OV_REPO, dest, variant: 'ov' },
      sendDl,
    );
    dlJob = dl;
    const r = await dl.run();
    // the server only learns about the IR drop at engine-switch time, but a
    // restart keeps /api/settings' availability list honest either way
    if (r.ok) void restartServer();
    return r;
  }
  if (job === 'env-gpu' || job === 'env-cpu') {
    const kind: 'gpu' | 'cpu' = job === 'env-gpu' ? 'gpu' : 'cpu';
    const archiveName = job === 'env-gpu' ? ENV_ARCHIVE : ENV_ARCHIVE_CPU;
    const sizeHint = job === 'env-gpu' ? '约 2.3 GB' : '约 1 GB';
    if (!ENV_REPO) return { ok: false, message: `${kind === 'gpu' ? 'GPU' : 'CPU'} 环境包尚未托管，请先配置托管地址` };
    const dlDir = path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', 'env-download');
    const archive = path.join(dlDir, archiveName);
    let currentDl: RepoDownloader | null = null;
    let abort: AbortController | null = null;
    let running = true;
    let cancelled = false;
    const handle: JobHandle = {
      get isRunning() { return running; },
      pause() { currentDl?.pause(); },
      cancel() { cancelled = true; currentDl?.cancel(); abort?.abort(); },
    };
    dlJob = handle;
    try {
      const dl = new RepoDownloader(
        { job, kind: 'models' as RepoKind, repo: ENV_REPO, dest: dlDir, only: [archiveName] },
        sendDl,
      );
      currentDl = dl;
      const r = await dl.run();
      currentDl = null;
      if (!r.ok) {
        if (r.message === '已取消') await cleanupJobTemp(job);
        return r;
      }
      if (cancelled) {
        await cleanupJobTemp(job);
        return { ok: false, message: '已取消' };
      }
      sendDl({
        job, phase: 'extract', percent: 100, doneBytes: 0, totalBytes: 0,
        speed: 0, etaSec: 0, file: `${archiveName} (${sizeHint})`, fileIndex: 1, fileCount: 1, message: '正在解压推理环境',
      });
      abort = new AbortController();
      const res = await installEnv(archive, kind, abort.signal);
      if (cancelled || abort.signal.aborted) {
        await cleanupJobTemp(job);
        return { ok: false, message: '已取消' };
      }
      if (res.ok) fs.rmSync(archive, { force: true });
      // No restart here: the new env only activates after an app relaunch anyway,
      // so booting the backend now would be thrown away. The renderer raises the
      // pending-restart banner instead and the user relaunches when ready.
      return res;
    } finally {
      running = false;
      if (dlJob === handle) dlJob = null;
    }
  }
  if (job === 'app-update') {
    // The manifest was already validated by updater:check; re-read it here so a
    // stale renderer cannot push an arbitrary exe from a changed repo state.
    const m = await readUpdateManifest();
    if (!m.ok || !m.updateAvailable) return { ok: false, message: m.message || '没有可用的新版本' };
    // Download only. Launching is a separate, explicit step (updater:install)
    // so the user gets the normal NSIS wizard instead of a silent /S run.
    const dl = new RepoDownloader(
      { job: 'app-update', kind: 'models' as RepoKind, repo: ENV_REPO, dest: appUpdateDir(), only: [m.file!] },
      sendDl,
    );
    dlJob = dl;
    const r = await dl.run();
    if (!r.ok) return r;
    sendDl({
      job: 'app-update', phase: 'extract', percent: 100, doneBytes: 0, totalBytes: 0,
      speed: 0, etaSec: 0, file: m.file!, fileIndex: 1, fileCount: 1, message: '下载完成，等待打开安装程序',
    });
    return { ok: true, message: '安装包已下载，点击「打开安装程序」完成安装' };
  }
  return { ok: false, message: '未知的下载任务' };
}

ipcMain.handle('dl:start', async (_e, opts: { job: 'models' | 'env-gpu' | 'env-cpu' | 'ov' | 'app-update'; variant?: ModelVariant }) => startDlJob(opts));

ipcMain.handle('dl:pause', () => {
  dlJob?.pause();
  return { ok: true };
});

ipcMain.handle('dl:cancel', async () => {
  const active = dlJob;
  const lastJob = dlLast?.job || '';
  if (active?.isRunning) {
    active.cancel();
    const t0 = Date.now();
    while (active.isRunning && Date.now() - t0 < 5000) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  await cleanupJobTemp(lastJob);
  return { ok: true };
});

ipcMain.handle('dl:status', () => {
  // any location the server would accept, not just the download target: a dev
  // checkout or a manually imported model must not trigger the wizard
  const dir = findModelOnDisk();
  // An IR-only install is complete for the OpenVINO engine — the wizard must not
  // reopen just because no .pt drop exists.
  const ovOk = fs.existsSync(path.join(ovDest(), 'openvino_model.xml'));
  return {
    running: !!dlJob?.isRunning,
    last: dlLast,
    plan: dlPlan,
    modelInstalled: (!!dir || ovOk) && process.env.COSYVOICE_FORCE_SETUP !== '1',
    modelDir: dir || modelsDest(),
    ovInstalled: ovOk,
    ovDir: ovDest(),
  };
});

// ---- unified local provider resources ---------------------------------------

function providerStatuses(): Record<string, any>[] {
  return localProviders().map((prov) => {
    if (prov.builtin) {
      const b = cosyBackendStatus();
      const dir = findModelOnDisk();
      const ovDir = ovDest();
      const ovInstalled = fs.existsSync(path.join(ovDir, 'openvino_model.xml'));
      const la = process.env.LOCALAPPDATA || '';
      const gpuDir = path.join(la, 'CosyVoiceStudio', 'env-gpu');
      const cpuDir = path.join(la, 'CosyVoiceStudio', 'env-cpu');
      return {
        id: prov.id,
        installed: !!dir && b.envKind !== 'none',
        model: { installed: !!dir, path: dir || modelsDest() },
        env: {
          installed: b.envKind !== 'none' || b.gpuInstalled || b.cpuInstalled,
          kind: b.envKind,
          gpuInstalled: b.gpuInstalled,
          cpuInstalled: b.cpuInstalled,
          gpuCompatible: b.gpuCompatible,
          cpuCompatible: b.cpuCompatible,
          cpuBundled: b.cpuBundled,
        },
        extras: {
          ov: { installed: ovInstalled, path: ovDir },
        },
        variant: '',
        device: 'auto',
        missing: [
          ...(!dir ? ['model'] : []),
          ...(b.envKind === 'none' ? ['env'] : []),
        ],
        canUninstall: true,
        paths: {
          base: dir || modelsDest(),
          modelDir: dir || modelsDest(),
          envGpu: gpuDir,
          envCpu: cpuDir,
          extraOv: ovDir,
          code: b.dir,
          envKind: b.envKind,
        },
      };
    }
    const st = engineStatus(userDir(), prov.id);
    return {
      id: prov.id,
      installed: st.installed && st.envReady,
      model: { installed: st.installed, path: st.paths.models || st.paths.src },
      env: {
        installed: st.envReady,
        kind: st.envKind,
        gpuInstalled: st.envReady && st.envKind === 'gpu',
        cpuInstalled: st.envReady && st.envKind === 'cpu',
        gpuCompatible: st.envKind === 'gpu' ? st.envCompatible : undefined,
        cpuCompatible: st.envKind === 'cpu' ? st.envCompatible : undefined,
        compatible: st.envCompatible,
      },
      extras: {},
      variant: st.paths.variant,
      device: st.paths.device,
      missing: st.missing,
      canUninstall: st.canUninstall,
      paths: {
        base: st.paths.base,
        src: st.paths.src,
        models: st.paths.models,
        python: st.paths.python,
        venv: st.paths.venv,
        log: st.paths.log,
      },
    };
  });
}

function isLocalProviderId(v: unknown): v is string {
  return typeof v === 'string' && !!providerById(v);
}

ipcMain.handle('providers:manifest', () => readManifest());
ipcMain.handle('providers:status', () => providerStatuses());

ipcMain.handle('providers:installModel', async (_e, id: unknown, opts?: { variant?: string }) => {
  if (!isLocalProviderId(id)) return { ok: false, message: '未知的本地引擎' };
  const prov = providerById(id)!;
  if (prov.builtin) {
    const variant = opts?.variant === 'full' ? 'full' : 'lite';
    return startDlJob({ job: 'models', variant });
  }
  if (dlJob?.isRunning || installBusy) return { ok: false, message: '已有下载任务在进行' };
  return installEngine(userDir(), id, opts, {
    emit: sendDl,
    setJob: (j) => { dlJob = j; },
  });
});

ipcMain.handle('providers:uninstallModel', async (_e, id: unknown) => {
  if (!isLocalProviderId(id)) return { ok: false, message: '未知的本地引擎' };
  const prov = providerById(id)!;
  if (!prov.builtin) {
    if (dlJob?.isRunning) return { ok: false, message: '下载任务进行中，无法卸载' };
    return uninstallEngine(userDir(), id);
  }
  const dir = findModelOnDisk();
  if (!dir) return { ok: false, message: '模型尚未安装' };
  const localModels = path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', 'models');
  const rel = path.relative(localModels, dir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, message: '该模型不在应用数据目录内（内置或外部目录），请手动删除以释放空间' };
  }
  stopServer();
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, message: '模型文件已卸载，重启应用生效' };
});

ipcMain.handle('providers:installEnv', async (_e, id: unknown, kind: unknown) => {
  if (!isLocalProviderId(id)) return { ok: false, message: '未知的本地引擎' };
  if (kind !== 'gpu' && kind !== 'cpu') return { ok: false, message: '未知的运行环境类型' };
  const prov = providerById(id)!;
  if (prov.builtin) {
    return startDlJob({ job: kind === 'gpu' ? 'env-gpu' : 'env-cpu' });
  }
  if (dlJob?.isRunning || installBusy) return { ok: false, message: '已有下载或安装任务在进行' };
  return installEngineEnv(userDir(), id, { kind }, {
    emit: sendDl,
    setJob: (j) => { dlJob = j; },
  });
});

ipcMain.handle('providers:useEnv', async (_e, id: unknown, kind: unknown) => {
  if (!isLocalProviderId(id)) return { ok: false, message: '未知的本地引擎' };
  if (kind !== 'gpu' && kind !== 'cpu') return { ok: false, message: '未知的运行环境类型' };
  const prov = providerById(id)!;
  if (!prov.builtin) {
    const st = engineStatus(userDir(), id);
    if (st.envReady && st.envKind === kind) return { ok: true, message: '当前已使用该运行环境' };
    return { ok: false, message: '该运行环境尚未安装，请先下载安装' };
  }
  const installed = kind === 'gpu'
    ? fs.existsSync(path.join(gpuEnvDir(), 'python', 'python.exe'))
    : (fs.existsSync(path.join(cpuEnvDir(), 'python', 'python.exe'))
      || fs.existsSync(path.join(bundledCpuEnvDir(), 'python', 'python.exe')));
  if (!installed) return { ok: false, message: '该运行环境尚未安装，请先下载安装' };
  const prefs = readProviderPrefs();
  prefs.cosyvoice = { ...(prefs.cosyvoice || {}), envKind: kind };
  writeProviderPrefs(prefs);
  if (serverAlive || serverPhase === 'starting') {
    const ok = await restartServer();
    return { ok, message: ok ? '已切换运行环境' : '已切换运行环境，但推理服务重启失败' };
  }
  return { ok: true, message: '已切换运行环境' };
});

ipcMain.handle('providers:uninstallEnv', async (_e, id: unknown, kind: unknown) => {
  if (!isLocalProviderId(id)) return { ok: false, message: '未知的本地引擎' };
  if (kind !== 'gpu' && kind !== 'cpu') return { ok: false, message: '未知的运行环境类型' };
  const prov = providerById(id)!;
  if (prov.builtin) {
    const dir = path.join(process.env.LOCALAPPDATA || '', 'CosyVoiceStudio', kind === 'gpu' ? 'env-gpu' : 'env-cpu');
    if (!fs.existsSync(dir)) return { ok: false, message: '该环境未安装' };
    stopServer();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      return { ok: false, message: `卸载失败：${(e as Error).message}` };
    }
    const prefs = readProviderPrefs();
    if (prefs.cosyvoice?.envKind === kind) {
      delete prefs.cosyvoice.envKind;
      writeProviderPrefs(prefs);
    }
    return { ok: true, message: '已卸载，重启应用生效' };
  }
  const base = path.join(userDir(), 'engines', prov.vocab_dir || id);
  const envDir = path.join(base, 'env');
  try {
    const root = path.resolve(path.join(userDir(), 'engines')) + path.sep;
    if (!path.resolve(envDir).startsWith(root)) return { ok: false, message: '拒绝删除应用数据目录之外的路径' };
    if (!fs.existsSync(envDir)) return { ok: false, message: '该运行环境尚未安装' };
    fs.rmSync(envDir, { recursive: true, force: true });
    return { ok: true, message: '运行环境已卸载' };
  } catch (e) {
    return { ok: false, message: `卸载失败（可能正在被推理进程占用，请先切换到其他引擎）：${(e as Error).message}` };
  }
});

ipcMain.handle('providers:installExtra', async (_e, id: unknown, extraId: unknown) => {
  if (!isLocalProviderId(id)) return { ok: false, message: '未知的本地引擎' };
  const prov = providerById(id)!;
  const extra = (prov.assets?.extras || []).find((x: any) => x.id === extraId);
  if (!extra) return { ok: false, message: '未知的附加资源' };
  if (prov.builtin && extra.id === 'ov') return startDlJob({ job: 'ov' });
  return { ok: false, message: '暂不支持在线下载该资源' };
});

ipcMain.handle('providers:uninstallExtra', async (_e, id: unknown, extraId: unknown) => {
  if (!isLocalProviderId(id)) return { ok: false, message: '未知的本地引擎' };
  const prov = providerById(id)!;
  const extra = (prov.assets?.extras || []).find((x: any) => x.id === extraId);
  if (!extra) return { ok: false, message: '未知的附加资源' };
  if (prov.builtin && extra.id === 'ov') {
    const dir = ovDest();
    if (!fs.existsSync(path.join(dir, 'openvino_model.xml'))) return { ok: false, message: 'OpenVINO 模型未下载' };
    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: true, message: 'OpenVINO 模型已卸载' };
  }
  return { ok: false, message: '暂不支持卸载该资源' };
});

ipcMain.handle('providers:configure', (_e, id: unknown, patch: EnginePatch) => {
  if (!isLocalProviderId(id)) return { ok: false, message: '未知的本地引擎' };
  const prov = providerById(id)!;
  if (prov.builtin) return { ok: false, message: '该引擎无需额外配置' };
  try {
    configureEngine(userDir(), id, patch || {});
    return { ok: true, message: '已保存，重启推理服务后生效' };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
});

// ---- tray ----
function trayIconPath(): string {
  const packaged = path.resolve(process.resourcesPath, 'tray.png');
  if (fs.existsSync(packaged)) return packaged;
  const dev = path.resolve(__dirname, '..', 'build', 'icon.png');
  return fs.existsSync(dev) ? dev : packaged;
}

let uiLang: 'zh' | 'en' = 'zh';

function rebuildTrayMenu(): void {
  if (!tray) return;
  const en = uiLang === 'en';
  const elapsed = startStartedAt ? ` ${Math.round((Date.now() - startStartedAt) / 1000)}s` : '…';
  const menu = Menu.buildFromTemplate([
    {
      label: en ? 'Show Main Window' : '显示主窗口',
      click: () => {
        if (!win || win.isDestroyed()) createWindow();
        win?.show();
        win?.focus();
      },
    },
    { type: 'separator' },
    {
      label: serverPhase === 'starting'
        ? (en ? `Inference Service: starting${elapsed}` : `推理服务：启动中${elapsed}`)
        : serverAlive
          ? (en ? 'Inference Service: running' : '推理服务：运行中')
          : (en ? 'Inference Service: stopped' : '推理服务：已停止'),
      enabled: false,
    },
    {
      label: en ? 'Start Inference Service' : '开始推理服务',
      enabled: !serverAlive && serverPhase !== 'starting',
      click: () => { void ensureServer(); },
    },
    {
      label: en ? 'Pause Inference Service' : '暂停推理服务',
      enabled: serverAlive,
      click: () => { stopServer(); },
    },
    { type: 'separator' },
    {
      label: en ? 'Quit Voice Desktop' : '退出 Voice Desktop',
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(serverAlive
    ? (en ? 'Voice Desktop · Inference service running' : 'Voice Desktop · 推理服务运行中')
    : serverPhase === 'starting'
      ? (en ? 'Voice Desktop · Inference service starting…' : 'Voice Desktop · 推理服务启动中…')
      : (en ? 'Voice Desktop · Service stopped' : 'Voice Desktop · 服务已停止'));
}

ipcMain.on('app:setLang', (_e, lang: unknown) => {
  const next: 'zh' | 'en' = lang === 'en' ? 'en' : 'zh';
  if (next === uiLang) return;
  uiLang = next;
  rebuildTrayMenu();
});

function createTray(): void {
  if (tray) return;
  try {
    const img = nativeImage.createFromPath(trayIconPath());
    if (img.isEmpty()) {
      console.warn('[main] tray icon missing at', trayIconPath());
      return;
    }
    tray = new Tray(img.resize({ width: 16, height: 16 }));
    tray.on('click', () => {
      if (!win || win.isDestroyed()) createWindow();
      win?.show();
      win?.focus();
    });
    tray.on('double-click', () => {
      win?.show();
      win?.focus();
    });
    rebuildTrayMenu();
  } catch (e) {
    console.error('[main] tray init failed', e);
  }
}

// A tray app is easy to launch twice (desktop shortcut while an instance sits
// in the notification area). The second instance would spawn a second python
// that cannot bind the port, and its window would sit there saying "后端离线"
// until the user hit "重启后端" and the old server got reused. One instance,
// one backend: hand the second launch back to the running window.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) createWindow();
    win?.show();
    win?.restore();
    win?.focus();
  });

  app.whenReady().then(() => {
    cleanStaleInstallers();
    loadClosePrefs();
    createWindow();
    createTray();
    // Start immediately — the renderer reads the phase from server:state, so it
    // paints the boot ring instead of a red "离线" while python warms up.
    void ensureServer().then((ok) => {
      if (!ok) console.error('[main] WARNING: backend not healthy, UI will show offline state');
    });
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      win?.show();
    });
  });

  app.on('window-all-closed', () => {
    // Keep running in the tray; only an explicit quit tears the backend down.
    if (!tray && process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    quitting = true;
    tray?.destroy();
    tray = null;
    stopServer();
  });
}
