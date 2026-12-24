import { contextBridge, ipcRenderer } from 'electron';
import type {
  AliVoiceDesignRequest,
  AliVoiceDesignResult,
  AsrRequest,
  AsrResult,
  CloudAuditionRequest,
  CloudAuditionResult,
  CloudBridge,
  CloudCatalogRequest,
  CloudCatalogResult,
  CloudCloneRequest,
  CloudCloneResult,
  CloudConfig,
  CloudPrefs,
  CloudStartAck,
  CloudTestRequest,
  CloudTestResult,
  CloudTtsEvent,
  CloudTtsRequest,
  MinimaxVoiceDesignRequest,
  MinimaxVoiceDesignResult,
  PolishRequest,
  PolishResult,
  SecretId,
} from './cloud/contract';
import type { CheckItem, SharePreview } from './voicePackage';
import type { ProjectFile, ProjectSummary, ProjectSentenceStamp, ProjectTakeFile, ProjectLayoutSummary } from './projectModel';

type CloseAction = 'minimize' | 'quit';

const cloud: CloudBridge = {
  config: () => ipcRenderer.invoke('cloud:config') as Promise<CloudConfig>,
  setSecret: (id: SecretId, value: string | null) =>
    ipcRenderer.invoke('cloud:setSecret', id, value) as Promise<CloudConfig>,
  setPrefs: (patch: Partial<CloudPrefs>) =>
    ipcRenderer.invoke('cloud:setPrefs', patch) as Promise<CloudConfig>,
  test: (req: CloudTestRequest) =>
    ipcRenderer.invoke('cloud:test', req) as Promise<CloudTestResult>,
  polish: (req: PolishRequest) =>
    ipcRenderer.invoke('ai:polish', req) as Promise<PolishResult>,
  cancelPolish: (reqId: string) =>
    ipcRenderer.invoke('ai:polishCancel', reqId) as Promise<{ ok: boolean }>,
  ttsStart: (req: CloudTtsRequest) =>
    ipcRenderer.invoke('tts:cloudStart', req) as Promise<CloudStartAck>,
  ttsCancel: (jobId: string) =>
    ipcRenderer.invoke('tts:cloudCancel', jobId) as Promise<{ ok: boolean }>,
  onTtsEvent: (cb: (e: CloudTtsEvent) => void) => {
    const handler = (_event: unknown, event: CloudTtsEvent): void => cb(event);
    ipcRenderer.on('tts:cloudEvent', handler);
    return () => {
      ipcRenderer.removeListener('tts:cloudEvent', handler);
    };
  },
  asrTranscribe: (req: AsrRequest) =>
    ipcRenderer.invoke('asr:transcribe', req) as Promise<AsrResult>,
  asrCancel: (reqId: string) =>
    ipcRenderer.invoke('asr:cancel', reqId) as Promise<{ ok: boolean }>,
  asrTest: () => ipcRenderer.invoke('asr:test') as Promise<CloudTestResult>,
  clone: (req: CloudCloneRequest) =>
    ipcRenderer.invoke('cloud:clone', req) as Promise<CloudCloneResult>,
  aliDesign: (req: AliVoiceDesignRequest) =>
    ipcRenderer.invoke('cloud:aliDesign', req) as Promise<AliVoiceDesignResult>,
  aliDesignCancel: (reqId: string) =>
    ipcRenderer.invoke('cloud:aliDesignCancel', reqId) as Promise<{ ok: boolean }>,
  minimaxDesign: (req: MinimaxVoiceDesignRequest) =>
    ipcRenderer.invoke('cloud:minimaxDesign', req) as Promise<MinimaxVoiceDesignResult>,
  minimaxDesignCancel: (reqId: string) =>
    ipcRenderer.invoke('cloud:minimaxDesignCancel', reqId) as Promise<{ ok: boolean }>,
  catalog: (req: CloudCatalogRequest) =>
    ipcRenderer.invoke('cloud:catalog', req) as Promise<CloudCatalogResult>,
  audition: (req: CloudAuditionRequest) =>
    ipcRenderer.invoke('cloud:audition', req) as Promise<CloudAuditionResult>,
  auditionCancel: (reqId: string) =>
    ipcRenderer.invoke('cloud:auditionCancel', reqId) as Promise<{ ok: boolean }>,
};

type ServerStatePayload = {
  running: boolean;
  pid: number | null;
  port: number;
  phase: 'starting' | 'ready' | 'stopped' | 'error';
  startedAt: number | null;
  hint: string;
  attempt: number;
  elapsedMs: number;
};

contextBridge.exposeInMainWorld('studio', {
  serverUrl: () => ipcRenderer.invoke('server:url'),
  cloud,
  server: {
    state: () => ipcRenderer.invoke('server:state') as Promise<ServerStatePayload>,
    start: () => ipcRenderer.invoke('server:start') as Promise<ServerStatePayload & { ok: boolean }>,
    stop: () => ipcRenderer.invoke('server:stop') as Promise<{ ok: boolean; running: boolean }>,
    restart: (opts?: { stopOnly?: boolean }) =>
      ipcRenderer.invoke('server:restart', opts) as Promise<ServerStatePayload & { ok: boolean; elapsedMs: number }>,
    onState: (cb: (s: ServerStatePayload) => void) => {
      ipcRenderer.on('server:state', (_e, s) => cb(s));
    },
  },
  app: {
    relaunch: () => ipcRenderer.invoke('app:relaunch'),
    showWindow: () => ipcRenderer.invoke('window:show'),
    setLang: (lang: 'zh' | 'en') => ipcRenderer.send('app:setLang', lang),
    info: () => ipcRenderer.invoke('app:info') as Promise<{
      name: string; version: string; packaged: boolean;
      electron: string; chrome: string; node: string; v8: string;
      platform: string; arch: string; osVersion: string;
      userData: string; logs: string; exec: string;
    }>,
    openFolder: (which: 'userData' | 'logs' | 'install' | 'audio') =>
      ipcRenderer.invoke('app:openFolder', which) as Promise<{ ok: boolean; message?: string }>,
    openExternal: (url: string) =>
      ipcRenderer.invoke('app:openExternal', url) as Promise<{ ok: boolean; message?: string }>,
    clientToken: () => ipcRenderer.invoke('app:clientToken') as Promise<string>,
  },
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    maximize: () => ipcRenderer.invoke('win:maximize'),
    close: () => ipcRenderer.invoke('win:close'),
    closePrefs: () => ipcRenderer.invoke('win:closePrefs') as Promise<{ action: CloseAction; asked: boolean }>,
    setCloseAction: (action: CloseAction) =>
      ipcRenderer.invoke('win:setCloseAction', action) as Promise<{ action: CloseAction; asked: boolean }>,
    answerCloseAsk: (action: CloseAction | 'cancel') =>
      ipcRenderer.invoke('win:answerCloseAsk', action) as Promise<{ action: CloseAction; asked: boolean }>,
    onCloseAsk: (cb: () => void) => {
      const handler = () => cb();
      ipcRenderer.on('window:close-ask', handler);
      return () => {
        ipcRenderer.removeListener('window:close-ask', handler);
      };
    },
    onMaximized: (cb: (max: boolean) => void) => {
      ipcRenderer.on('window:maximized', (_e, v) => cb(v));
    },
  },
  backend: {
    status: () => ipcRenderer.invoke('backend:status') as Promise<{ installed: boolean; dir: string; envKind: 'gpu' | 'cpu' | 'none'; envDir: string; gpuInstalled: boolean; cpuInstalled: boolean; cpuBundled?: boolean; cpuDownloaded?: boolean; gpuCompatible: boolean; cpuCompatible: boolean; autoLoad: boolean }>,
    install: (archivePath: string, kind: 'gpu' | 'cpu') =>
      ipcRenderer.invoke('backend:install', archivePath, kind) as Promise<{ ok: boolean; message: string; dir?: string }>,
    uninstall: (kind: 'gpu' | 'cpu') =>
      ipcRenderer.invoke('backend:uninstall', kind) as Promise<{ ok: boolean; message: string }>,
    pickArchive: (title: string) =>
      ipcRenderer.invoke('backend:pickArchive', title) as Promise<{ picked: boolean; path?: string }>,
    onInstallProgress: (cb: (p: { kind: 'env-gpu' | 'env-cpu' | 'models'; percent: number; phase: 'extract' | 'finalize' }) => void) => {
      ipcRenderer.on('install:progress', (_e, p) => cb(p));
    },
    diagnostics: () => ipcRenderer.invoke('backend:diagnostics') as Promise<{
      running: boolean; port: number; lastError: string; logPath: string; logPrev: string;
      phase: 'starting' | 'ready' | 'stopped' | 'error'; startedAt: number | null; hint: string;
      python: string; pythonExists: boolean; codeDir: string;
      envKind: 'gpu' | 'cpu' | 'none'; envPath: string;
    }>,
    openLog: (which?: 'prev') => ipcRenderer.invoke('backend:openLog', which) as Promise<{ ok: boolean; message: string }>,
  },
  models: {
    install: (archivePath: string) =>
      ipcRenderer.invoke('models:install', archivePath) as Promise<{ ok: boolean; message: string; dir?: string }>,
    status: () => ipcRenderer.invoke('models:status') as Promise<{ found: boolean; dir: string }>,
    uninstall: () => ipcRenderer.invoke('models:uninstall') as Promise<{ ok: boolean; message: string }>,
  },
  media: {
    saveAudio: (id: string, data: Uint8Array) =>
      ipcRenderer.invoke('media:saveAudio', id, data) as Promise<{ ok: boolean }>,
    readAudio: (id: string) =>
      ipcRenderer.invoke('media:readAudio', id) as Promise<Uint8Array | null>,
    deleteAudio: (id: string) =>
      ipcRenderer.invoke('media:deleteAudio', id) as Promise<{ ok: boolean }>,
    clearAudio: () => ipcRenderer.invoke('media:clearAudio') as Promise<{ ok: boolean }>,
    exportBatch: (items: { name: string; data: Uint8Array }[]) =>
      ipcRenderer.invoke('media:exportBatch', items) as Promise<{
        ok: number;
        failed: number;
        canceled: boolean;
        dir?: string;
      }>,
  },
  voiceSharing: {
    exportVoice: (voiceId: string) =>
      ipcRenderer.invoke('voice:shareExport', voiceId) as Promise<{
        ok: boolean; canceled?: boolean; path?: string; message?: string;
      }>,
    pickPackage: () =>
      ipcRenderer.invoke('voice:sharePick') as Promise<{ picked: boolean; path?: string }>,
    inspect: (filePath: string) =>
      ipcRenderer.invoke('voice:shareInspect', filePath) as Promise<{
        ok: boolean; error?: string; token?: string; report?: CheckItem[];
        preview?: SharePreview; duplicate?: { id: string; name: string; source: 'user' | 'preset' } | null;
      }>,
    import: (req: { token: string; skipCheck?: boolean; duplicateAction?: 'new' | 'replace'; replaceId?: string }) =>
      ipcRenderer.invoke('voice:shareImport', req) as Promise<{
        ok: boolean; voice?: { id: string; name: string }; message?: string;
      }>,
    discard: (token: string) =>
      ipcRenderer.invoke('voice:shareDiscard', token) as Promise<{ ok: boolean }>,
    onProgress: (cb: (p: { token: string; phase: string; message: string }) => void) => {
      const handler = (_e: unknown, p: { token: string; phase: string; message: string }): void => cb(p);
      ipcRenderer.on('voice:shareProgress', handler);
      return () => {
        ipcRenderer.removeListener('voice:shareProgress', handler);
      };
    },
  },
  engines: {
    status: () =>
      ipcRenderer.invoke('engine:status') as Promise<{
        id: string;
        installed: boolean;
        envReady: boolean;
        envKind: 'gpu' | 'cpu' | 'legacy' | 'none';
        envCompatible: boolean;
        missing: string[];
        canUninstall: boolean;
        paths: {
          id: string; base: string; src: string; models: string; venv: string;
          python: string; variant: string; device: string; qwen_emo: string;
          gpt_weights: string; sovits_weights: string; lora_weights: string; log: string;
        };
      }[]>,
    install: (id: string, opts?: { variant?: string }) =>
      ipcRenderer.invoke('engine:install', id, opts) as Promise<{ ok: boolean; message: string; dir?: string }>,
    installEnv: (id: string, kind: 'gpu' | 'cpu') =>
      ipcRenderer.invoke('engine:installEnv', id, kind) as Promise<{ ok: boolean; message: string }>,
    configure: (
      id: string,
      patch: { src?: string; models?: string; python?: string; venv?: string; variant?: string; device?: string; qwen_emo?: string; gpt_weights?: string; sovits_weights?: string; lora_weights?: string },
    ) => ipcRenderer.invoke('engine:configure', id, patch) as Promise<{ ok: boolean; message: string }>,
    uninstall: (id: string) =>
      ipcRenderer.invoke('engine:uninstall', id) as Promise<{ ok: boolean; message: string }>,
    pickPath: (kind: 'dir' | 'file', title?: string, start?: string) =>
      ipcRenderer.invoke('engine:pickPath', kind, title, start) as Promise<{ picked: boolean; path?: string }>,
    openFolder: (id: string, which?: 'base' | 'src' | 'models' | 'log') =>
      ipcRenderer.invoke('engine:openFolder', id, which) as Promise<{ ok: boolean; message?: string }>,
  },
  dl: {
    plan: (refresh?: boolean) =>
      ipcRenderer.invoke('dl:plan', { refresh }) as Promise<{
        ok: boolean; files?: number; lite?: number; full?: number; ov?: number; message?: string;
      }>,
    start: (job: 'models' | 'env-gpu' | 'env-cpu' | 'ov' | 'app-update', variant?: 'lite' | 'full' | 'ov') =>
      ipcRenderer.invoke('dl:start', { job, variant }) as Promise<{ ok: boolean; message: string; dir?: string }>,
    pause: () => ipcRenderer.invoke('dl:pause') as Promise<{ ok: boolean }>,
    cancel: (clean?: boolean) => ipcRenderer.invoke('dl:cancel', { clean }) as Promise<{ ok: boolean }>,
    status: () =>
      ipcRenderer.invoke('dl:status') as Promise<{
        running: boolean;
        last: DlProgress | null;
        plan: { files: number; lite: number; full: number; ov?: number } | null;
        modelInstalled: boolean;
        modelDir: string;
        ovInstalled?: boolean;
        ovDir?: string;
      }>,
    onProgress: (cb: (p: DlProgress) => void) => {
      ipcRenderer.on('dl:progress', (_e, p) => cb(p));
    },
    uninstallOv: () => ipcRenderer.invoke('dl:uninstall-ov') as Promise<{ ok: boolean; message: string }>,
  },
  providers: {
    manifest: () => ipcRenderer.invoke('providers:manifest') as Promise<{
      schema: number; asset_repo?: string; cloud: any[]; local: any[];
    }>,
    status: () => ipcRenderer.invoke('providers:status') as Promise<any[]>,
    installModel: (id: string, opts?: { variant?: string }) =>
      ipcRenderer.invoke('providers:installModel', id, opts) as Promise<{ ok: boolean; message: string; dir?: string }>,
    uninstallModel: (id: string) =>
      ipcRenderer.invoke('providers:uninstallModel', id) as Promise<{ ok: boolean; message: string }>,
    installEnv: (id: string, kind: 'gpu' | 'cpu') =>
      ipcRenderer.invoke('providers:installEnv', id, kind) as Promise<{ ok: boolean; message: string }>,
    useEnv: (id: string, kind: 'gpu' | 'cpu') =>
      ipcRenderer.invoke('providers:useEnv', id, kind) as Promise<{ ok: boolean; message: string }>,
    uninstallEnv: (id: string, kind: 'gpu' | 'cpu') =>
      ipcRenderer.invoke('providers:uninstallEnv', id, kind) as Promise<{ ok: boolean; message: string }>,
    installExtra: (id: string, extraId: string) =>
      ipcRenderer.invoke('providers:installExtra', id, extraId) as Promise<{ ok: boolean; message: string }>,
    uninstallExtra: (id: string, extraId: string) =>
      ipcRenderer.invoke('providers:uninstallExtra', id, extraId) as Promise<{ ok: boolean; message: string }>,
    configure: (id: string, patch: Record<string, string>) =>
      ipcRenderer.invoke('providers:configure', id, patch) as Promise<{ ok: boolean; message: string }>,
  },
  gpu: () => ipcRenderer.invoke('app:gpu') as Promise<{
    name: string; cuda: boolean; vramMb: number;
    adapters: { name: string; vramMb: number; virtual: boolean }[];
  }>,
  updater: {
    check: () =>
      ipcRenderer.invoke('updater:check') as Promise<{
        ok: boolean; message?: string;
        current?: string; latest?: string; file?: string; size?: number; notes?: string;
        updateAvailable?: boolean; staged?: boolean;
      }>,
    /** open the downloaded NSIS wizard; the app quits and relaunches after install */
    install: () =>
      ipcRenderer.invoke('updater:install') as Promise<{ ok: boolean; message?: string }>,
  },
  projects: {
    list: () =>
      ipcRenderer.invoke('projects:list') as Promise<{ ok: boolean; projects?: ProjectSummary[]; message?: string; code?: string }>,
    create: (input: { title: string; defaultSnapshot?: unknown; outputSampleRate?: number }) =>
      ipcRenderer.invoke('projects:create', input) as Promise<{ ok: boolean; project?: ProjectFile; message?: string; code?: string }>,
    read: (id: string) =>
      ipcRenderer.invoke('projects:read', id) as Promise<{ ok: boolean; project?: ProjectFile; message?: string; code?: string }>,
    save: (id: string, project: ProjectFile) =>
      ipcRenderer.invoke('projects:save', id, project) as Promise<{ ok: boolean; project?: ProjectFile; message?: string; code?: string }>,
    delete: (id: string, confirmTitle: string) =>
      ipcRenderer.invoke('projects:delete', id, confirmTitle) as Promise<{ ok: boolean; trashName?: string; message?: string; code?: string }>,
    writeTake: (projectId: string, segmentId: string, input: {
      takeId: string;
      audio: Uint8Array;
      timeline?: ProjectSentenceStamp[];
      sourceHash?: string;
      ignoredTags?: string[];
      snapshot: unknown;
    }) =>
      ipcRenderer.invoke('projects:writeTake', projectId, segmentId, input) as Promise<{
        ok: boolean; project?: ProjectFile; take?: ProjectTakeFile; message?: string; code?: string;
      }>,
    readAudio: (projectId: string, takeId: string) =>
      ipcRenderer.invoke('projects:readAudio', projectId, takeId) as Promise<{ ok: boolean; data?: Uint8Array; message?: string; code?: string }>,
    layout: (projectId: string) =>
      ipcRenderer.invoke('projects:layout', projectId) as Promise<{ ok: boolean; layout?: ProjectLayoutSummary; message?: string; code?: string }>,
    exportWav: (projectId: string) =>
      ipcRenderer.invoke('projects:exportWav', projectId) as Promise<{
        ok: boolean; canceled?: boolean; path?: string; bytes?: number; layout?: ProjectLayoutSummary; message?: string; code?: string;
      }>,
    exportSrt: (projectId: string) =>
      ipcRenderer.invoke('projects:exportSrt', projectId) as Promise<{
        ok: boolean; canceled?: boolean; path?: string; layout?: ProjectLayoutSummary; cues?: number; message?: string; code?: string;
      }>,
    exportVtt: (projectId: string) =>
      ipcRenderer.invoke('projects:exportVtt', projectId) as Promise<{
        ok: boolean; canceled?: boolean; path?: string; layout?: ProjectLayoutSummary; cues?: number; message?: string; code?: string;
      }>,
    exportJson: (projectId: string) =>
      ipcRenderer.invoke('projects:exportJson', projectId) as Promise<{
        ok: boolean; canceled?: boolean; path?: string; message?: string; code?: string;
      }>,
    exportPackage: (projectId: string) =>
      ipcRenderer.invoke('projects:exportPackage', projectId) as Promise<{
        ok: boolean; canceled?: boolean; path?: string; bytes?: number; files?: number; message?: string; code?: string;
      }>,
    importPackage: () =>
      ipcRenderer.invoke('projects:importPackage') as Promise<{
        ok: boolean; canceled?: boolean; project?: ProjectFile; message?: string; code?: string;
      }>,
  },
  disk: (target?: string) =>
    ipcRenderer.invoke('app:disk', target) as Promise<{ ok: boolean; free: number; total: number; message?: string }>,
});

type DlProgress = {
  job: string;
  phase: 'listing' | 'download' | 'verify' | 'extract' | 'done' | 'error' | 'paused';
  percent: number;
  doneBytes: number;
  totalBytes: number;
  speed: number;
  etaSec: number;
  file: string;
  fileIndex: number;
  fileCount: number;
  message?: string;
};
