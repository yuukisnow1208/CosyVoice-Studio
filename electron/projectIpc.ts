// Project IPC. No Electron import at module load so unit tests can load it;
// the store and dialogs are created lazily inside handlers after app ready.
import * as path from 'node:path';
import type { BrowserWindow } from 'electron';
import type { ProjectFile, ProjectLayoutSummary } from './projectModel';
import { ProjectError } from './projectModel';
import {
  PROJECT_PACKAGE_EXT,
  computeProjectLayout,
  exportProjectJson,
  exportProjectPackage,
  exportProjectSubtitles,
  exportProjectWav,
  importProjectPackage,
  type ProjectLayout,
} from './projectExport';
import { ProjectStore, type WriteTakeInput } from './projectStore';

export interface ProjectIpcOptions {
  getWin: () => BrowserWindow | null;
  sevenZip: () => string | null;
}

export function layoutSummary(layout: ProjectLayout): ProjectLayoutSummary {
  return {
    subtitleLevel: layout.subtitleLevel,
    hasAlignment: layout.hasAlignment,
    outputSampleRate: layout.outputSampleRate,
    totalMs: layout.totalMs,
    totalSamples: layout.totalSamples,
    segments: layout.segments.length,
    skipped: layout.skipped,
    resampledTakes: layout.resampledTakes,
  };
}

function safeFileName(title: string): string {
  const clean = title.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80);
  return clean || '项目';
}

function withExt(filePath: string, ext: string): string {
  return filePath.toLowerCase().endsWith(ext) ? filePath : `${filePath}${ext}`;
}

function fail(err: unknown): { ok: false; message: string; code?: string } {
  if (err instanceof ProjectError) return { ok: false, message: err.message, code: err.code };
  console.error('[projects] ipc failed', err);
  return { ok: false, message: err instanceof Error && err.message ? err.message : '项目操作失败' };
}

export function registerProjectIpc(opts: ProjectIpcOptions): () => ProjectStore {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { app, BrowserWindow, dialog, ipcMain } = require('electron') as typeof import('electron');

  let store: ProjectStore | null = null;
  const getStore = (): ProjectStore => {
    if (!store) store = new ProjectStore({ root: path.join(app.getPath('userData'), 'projects') });
    return store;
  };

  const ownerWindow = (e: { sender: Electron.WebContents }): BrowserWindow | null =>
    BrowserWindow.fromWebContents(e.sender) ?? opts.getWin();

  const pickSave = async (e: { sender: Electron.WebContents }, title: string, defaultName: string, ext: string, filterName: string): Promise<string | null> => {
    const defaultPath = path.join(app.getPath('documents'), `${safeFileName(defaultName)}${ext}`);
    const saveOpts = {
      title,
      defaultPath,
      filters: [{ name: filterName, extensions: [ext.replace(/^\./, '')] }],
    };
    const owner = ownerWindow(e);
    const res = owner ? await dialog.showSaveDialog(owner, saveOpts) : await dialog.showSaveDialog(saveOpts);
    if (res.canceled || !res.filePath) return null;
    return withExt(res.filePath, ext);
  };

  const pickOpen = async (e: { sender: Electron.WebContents }, title: string, ext: string, filterName: string): Promise<string | null> => {
    const openOpts = {
      title,
      properties: ['openFile' as const],
      filters: [{ name: filterName, extensions: [ext.replace(/^\./, '')] }],
    };
    const owner = ownerWindow(e);
    const res = owner ? await dialog.showOpenDialog(owner, openOpts) : await dialog.showOpenDialog(openOpts);
    if (res.canceled || !res.filePaths[0]) return null;
    return res.filePaths[0];
  };

  ipcMain.handle('projects:list', async () => {
    try {
      return { ok: true, projects: await getStore().list() };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:create', async (_e, input: unknown) => {
    try {
      const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
      const project = await getStore().create({
        title: typeof raw.title === 'string' ? raw.title : '',
        defaultSnapshot: raw.defaultSnapshot,
        outputSampleRate: typeof raw.outputSampleRate === 'number' ? raw.outputSampleRate : undefined,
      });
      return { ok: true, project };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:read', async (_e, id: unknown) => {
    try {
      if (typeof id !== 'string') throw new ProjectError('无效的项目 ID', 'bad_id');
      const project = await getStore().read(id);
      return { ok: true, project };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:save', async (_e, id: unknown, project: unknown) => {
    try {
      if (typeof id !== 'string') throw new ProjectError('无效的项目 ID', 'bad_id');
      const saved = await getStore().save(id, project);
      return { ok: true, project: saved };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:delete', async (_e, id: unknown, confirmTitle: unknown) => {
    try {
      if (typeof id !== 'string') throw new ProjectError('无效的项目 ID', 'bad_id');
      const res = await getStore().delete(id, typeof confirmTitle === 'string' ? confirmTitle : '');
      return { ok: true, trashName: res.trashName };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:writeTake', async (_e, projectId: unknown, segmentId: unknown, input: unknown) => {
    try {
      if (typeof projectId !== 'string') throw new ProjectError('无效的项目 ID', 'bad_id');
      if (typeof segmentId !== 'string') throw new ProjectError('无效的片段 ID', 'bad_id');
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ProjectError('缺少 take 数据', 'bad_take');
      const res = await getStore().writeTake(projectId, segmentId, input as WriteTakeInput);
      return { ok: true, project: res.project, take: res.take };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:readAudio', async (_e, projectId: unknown, takeId: unknown) => {
    try {
      if (typeof projectId !== 'string') throw new ProjectError('无效的项目 ID', 'bad_id');
      if (typeof takeId !== 'string') throw new ProjectError('无效的 take ID', 'bad_id');
      const data = await getStore().readAudio(projectId, takeId);
      return data ? { ok: true, data } : { ok: false, message: '音频文件缺失或已损坏' };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:layout', async (_e, projectId: unknown) => {
    try {
      if (typeof projectId !== 'string') throw new ProjectError('无效的项目 ID', 'bad_id');
      const store = getStore();
      const project = await store.read(projectId);
      const layout = computeProjectLayout(project, store.resolveProjectPath(projectId));
      return { ok: true, layout: layoutSummary(layout) };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:exportWav', async (e, projectId: unknown) => {
    try {
      if (typeof projectId !== 'string') throw new ProjectError('无效的项目 ID', 'bad_id');
      const store = getStore();
      const project = await store.read(projectId);
      const dest = await pickSave(e, '导出项目音频', `${project.title}.wav`, '.wav', 'WAV 音频');
      if (!dest) return { ok: false, canceled: true };
      const res = exportProjectWav(project, store.resolveProjectPath(projectId), dest);
      return { ok: true, path: res.path, bytes: res.bytes, layout: layoutSummary(res.layout) };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:exportSrt', async (e, projectId: unknown) => {
    try {
      if (typeof projectId !== 'string') throw new ProjectError('无效的项目 ID', 'bad_id');
      const store = getStore();
      const project = await store.read(projectId);
      const dest = await pickSave(e, '导出 SRT 字幕', `${project.title}.srt`, '.srt', 'SRT 字幕');
      if (!dest) return { ok: false, canceled: true };
      const res = exportProjectSubtitles(project, store.resolveProjectPath(projectId), dest, 'srt');
      return { ok: true, path: res.path, layout: layoutSummary(res.layout), cues: res.cues.length };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:exportVtt', async (e, projectId: unknown) => {
    try {
      if (typeof projectId !== 'string') throw new ProjectError('无效的项目 ID', 'bad_id');
      const store = getStore();
      const project = await store.read(projectId);
      const dest = await pickSave(e, '导出 VTT 字幕', `${project.title}.vtt`, '.vtt', 'VTT 字幕');
      if (!dest) return { ok: false, canceled: true };
      const res = exportProjectSubtitles(project, store.resolveProjectPath(projectId), dest, 'vtt');
      return { ok: true, path: res.path, layout: layoutSummary(res.layout), cues: res.cues.length };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:exportJson', async (e, projectId: unknown) => {
    try {
      if (typeof projectId !== 'string') throw new ProjectError('无效的项目 ID', 'bad_id');
      const store = getStore();
      const project = await store.read(projectId);
      const dest = await pickSave(e, '导出项目 JSON', `${project.title}.json`, '.json', 'JSON');
      if (!dest) return { ok: false, canceled: true };
      const res = exportProjectJson(project, dest);
      return { ok: true, path: res.path };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:exportPackage', async (e, projectId: unknown) => {
    try {
      if (typeof projectId !== 'string') throw new ProjectError('无效的项目 ID', 'bad_id');
      const seven = opts.sevenZip();
      if (!seven) return { ok: false, message: '内置打包工具缺失' };
      const store = getStore();
      const project = await store.read(projectId);
      const dest = await pickSave(e, '导出项目包', `${project.title}${PROJECT_PACKAGE_EXT}`, PROJECT_PACKAGE_EXT, '项目包');
      if (!dest) return { ok: false, canceled: true };
      const res = await exportProjectPackage({
        project,
        projectDir: store.resolveProjectPath(projectId),
        destPath: dest,
        sevenZip: seven,
        appVersion: app.getVersion(),
      });
      return { ok: true, path: res.path, bytes: res.bytes, files: res.manifest.files.length };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('projects:importPackage', async (e) => {
    try {
      const seven = opts.sevenZip();
      if (!seven) return { ok: false, message: '内置解压工具缺失' };
      const archive = await pickOpen(e, '导入项目包', PROJECT_PACKAGE_EXT, '项目包');
      if (!archive) return { ok: false, canceled: true };
      const store = getStore();
      const res = await importProjectPackage({
        archivePath: archive,
        projectsRoot: store.root,
        sevenZip: seven,
      });
      return { ok: true, project: res.project };
    } catch (err) {
      return fail(err);
    }
  });

  return getStore;
}

export type { ProjectFile };
