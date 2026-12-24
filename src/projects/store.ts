import { create } from 'zustand';
import {
  findSegment, allSegments, orderedChapters, uniqueId,
  type ProjectChapter, type ProjectFile, type ProjectLayoutSummary, type ProjectSegment, type ProjectSegmentFile,
  type ProjectDictionaryEntry, type ProjectSummary, type ProjectTakeFile, type SegmentOverrides, type SegmentState,
} from '../../electron/projectModel';
import { useStudio } from '../store';
import { runTtsPlan, describeGenerationError, GenerationError } from '../generation/executor';
import {
  captureDefaultSnapshot, resolveSegmentConfig, validateSegmentPlan,
  type ProjectStudioContext,
} from './config';

function bridge() {
  const p = typeof window !== 'undefined' ? window.studio?.projects : undefined;
  if (!p) throw new Error('当前环境不支持项目存储');
  return p;
}

function unwrap<T extends { ok: boolean; message?: string }>(r: T): T {
  if (!r.ok) throw new Error(r.message || '项目操作失败');
  return r;
}

function errorText(err: unknown, fallback = '项目操作失败'): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function firstSegmentId(project: ProjectFile | null): string {
  if (!project) return '';
  return allSegments(project)[0]?.id || '';
}

function makeId(project: ProjectFile, prefix: string): string {
  const ids = new Set<string>();
  for (const ch of project.chapters) {
    ids.add(ch.id);
    for (const sg of ch.segments) {
      ids.add(sg.id);
      for (const t of sg.takes) ids.add(t.id);
    }
  }
  return uniqueId(ids, prefix);
}

function patchSegment(
  project: ProjectFile,
  segmentId: string,
  patch: (seg: ProjectSegmentFile) => ProjectSegmentFile,
): ProjectFile {
  return {
    ...project,
    updatedAt: Date.now(),
    chapters: project.chapters.map((ch) => ({
      ...ch,
      segments: ch.segments.map((sg) => (sg.id === segmentId ? patch(sg) : sg)),
    })),
  };
}

function isSegmentUnfinished(seg: ProjectSegmentFile): boolean {
  if (seg.locked) return false;
  if (seg.state === 'interrupted' || seg.state === 'failed') return true;
  if (!seg.activeTakeId) return true;
  return !seg.takes.some((t) => t.id === seg.activeTakeId);
}

function orderedFlat(project: ProjectFile): ProjectSegmentFile[] {
  return orderedChapters(project).flatMap((ch) => ch.segments as ProjectSegmentFile[]);
}

function applyTakeToProject(
  project: ProjectFile,
  segmentId: string,
  take: ProjectTakeFile,
): ProjectFile {
  return patchSegment(project, segmentId, (seg) => ({
    ...seg,
    takes: seg.takes.some((t) => t.id === take.id) ? seg.takes : [...seg.takes, take],
    activeTakeId: take.id,
    state: 'idle',
    stateMessage: '',
  }));
}

export interface ProjectQueueState {
  active: boolean;
  stopRequested: boolean;
  currentSegmentId: string | null;
  pendingIds: string[];
  total: number;
  done: number;
  failed: number;
  skipped: number;
  lastMessage: string;
}

export interface ExportActionResult {
  ok: boolean;
  canceled?: boolean;
  path?: string;
  bytes?: number;
  files?: number;
  cues?: number;
  message?: string;
  layout?: ProjectLayoutSummary;
}

interface ProjectUiState {
  summaries: ProjectSummary[];
  project: ProjectFile | null;
  selectedSegmentId: string;
  loading: boolean;
  saving: boolean;
  error: string;
  notice: string;
  layout: ProjectLayoutSummary | null;
  layoutLoading: boolean;
  queue: ProjectQueueState;
  appVersion: string;

  initProjects(): Promise<void>;
  refreshSummaries(): Promise<void>;
  openProject(id: string): Promise<void>;
  closeProject(): Promise<void>;
  createProject(title: string): Promise<void>;
  renameProject(title: string): Promise<void>;
  deleteProject(confirmTitle: string): Promise<void>;
  importProjectPackage(): Promise<ExportActionResult>;
  selectSegment(id: string): void;
  addChapter(): void;
  renameChapter(chapterId: string, title: string): void;
  deleteChapter(chapterId: string): void;
  moveChapter(sourceId: string, targetId: string): void;
  addSegment(chapterId: string): void;
  updateSegmentText(segmentId: string, text: string): void;
  toggleLock(segmentId: string): void;
  updatePause(segmentId: string, patch: { pauseBeforeMs?: number; pauseAfterMs?: number }): void;
  patchOverrides(segmentId: string, patch: Partial<SegmentOverrides>): void;
  setDictionary(entries: ProjectDictionaryEntry[]): void;
  setActiveTake(segmentId: string, takeId: string): void;
  moveSegment(segmentId: string, targetChapterId: string, targetSegmentId?: string): void;

  generateAllUnlocked(): Promise<void>;
  continueUnfinished(): Promise<void>;
  generateFromSegment(segmentId: string): Promise<void>;
  generateSegment(segmentId: string): Promise<void>;
  stopQueue(): void;

  refreshLayout(): Promise<ProjectLayoutSummary | null>;
  exportProject(kind: 'wav' | 'srt' | 'vtt' | 'json' | 'package'): Promise<ExportActionResult>;
  readTakeAudio(takeId: string): Promise<Uint8Array | null>;
}

const EMPTY_QUEUE: ProjectQueueState = {
  active: false,
  stopRequested: false,
  currentSegmentId: null,
  pendingIds: [],
  total: 0,
  done: 0,
  failed: 0,
  skipped: 0,
  lastMessage: '',
};

let opChain: Promise<unknown> = Promise.resolve();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSave = false;
let queueRunning = false;
let queueStop = false;
let activeCancel: (() => void) | null = null;

function enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = opChain.catch(() => undefined).then(fn);
  opChain = next.catch(() => undefined);
  return next;
}

function studioContext(): ProjectStudioContext {
  const s = useStudio.getState();
  return {
    engine: s.engine,
    localEngine: s.localEngine,
    voices: s.voices,
    localEngines: s.localEngines,
    localParams: s.localParams,
    synthParams: s.synthParams,
    chips: s.chips,
    customInstruct: s.customInstruct,
    localStream: s.localStream,
    volcParams: s.volcParams,
    aliParams: s.aliParams,
    minimaxParams: s.minimaxParams,
    serverOnline: s.serverOnline,
    cloud: s.cloud,
    cloudCatalogs: s.cloudCatalogs,
    inferEngine: s.inferEngine,
    trainingAssetActive: s.trainingAssetActive,
    health: s.health,
    globalDictionary: s.dictionary,
    appVersion: useProjectStore.getState().appVersion,
  };
}

export const useProjectStore = create<ProjectUiState>((set, get) => {
  const enqueueSave = (): Promise<void> => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    pendingSave = false;
    return enqueueOp(async () => {
      const project = get().project;
      if (!project) return;
      set({ saving: true });
      try {
        const r = await bridge().save(project.id, project);
        if (!r.ok) throw new Error(r.message || '保存项目失败');
        // Server normalizes the project; local edits may have advanced since,
        // so only refresh the timestamp if nothing else changed.
        const latest = get().project;
        if (latest && latest.id === project.id) {
          set({ project: { ...latest, updatedAt: r.project?.updatedAt || latest.updatedAt } });
        }
      } catch (err) {
        set({ error: errorText(err, '保存项目失败') });
        throw err;
      } finally {
        if (!pendingSave) set({ saving: false });
      }
    }).then(() => undefined);
  };

  const scheduleSave = (): void => {
    pendingSave = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void enqueueSave().catch(() => { /* surfaced in state */ });
    }, 350);
  };

  const flushPending = async (): Promise<void> => {
    if (!pendingSave && !saveTimer) return;
    try {
      await enqueueSave();
    } catch { /* surfaced in state */ }
  };

  const saveNow = async (): Promise<void> => {
    await enqueueSave();
  };

  const mutate = (
    fn: (project: ProjectFile) => ProjectFile,
    persist: 'debounce' | 'now' | 'none' = 'debounce',
  ): ProjectFile | null => {
    const current = get().project;
    if (!current) return null;
    const next = fn({ ...current, updatedAt: Date.now() });
    if (next === current) return current;
    set({ project: next });
    if (persist === 'debounce') scheduleSave();
    else if (persist === 'now') void enqueueSave().catch(() => { /* surfaced in state */ });
    return next;
  };

  const markSegmentFailed = (projectId: string, segmentId: string, message: string): void => {
    const cur = get().project;
    if (!cur || cur.id !== projectId) return;
    const next = patchSegment(cur, segmentId, (seg) => ({
      ...seg,
      state: 'failed' as SegmentState,
      stateMessage: message,
    }));
    set({ project: next });
    scheduleSave();
  };

  const runQueue = async (ids: string[], label: string): Promise<void> => {
    const startProject = get().project;
    if (!startProject) return;
    if (queueRunning) return;
    if (!ids.length) {
      set({ notice: label === '生成未完成片段' ? '没有未完成片段' : '没有可生成的片段' });
      return;
    }
    queueRunning = true;
    queueStop = false;
    const projectId = startProject.id;
    const targets = [...ids];
    const targetSet = new Set(targets);
    const segMap = new Map(orderedFlat(startProject).map((s) => [s.id, s]));
    // Locked segments are never queued; count them for the summary.
    let skippedLocked = 0;
    for (const id of targets) {
      const seg = segMap.get(id);
      if (seg?.locked) skippedLocked += 1;
    }
    const filtered = targets.filter((id) => !segMap.get(id)?.locked);
    if (!filtered.length) {
      set({ notice: '所选片段均已锁定' });
      queueRunning = false;
      return;
    }
    const queuedIds = new Set(filtered);
    mutate((project) => ({
      ...project,
      chapters: project.chapters.map((ch) => ({
        ...ch,
        segments: ch.segments.map((seg) => (
          queuedIds.has(seg.id) && seg.state !== 'generating'
            ? { ...seg, state: 'queued' as SegmentState, stateMessage: '' }
            : seg
        )),
      })),
    }), 'none');
    set({
      queue: {
        active: true,
        stopRequested: false,
        currentSegmentId: null,
        pendingIds: [...filtered],
        total: filtered.length,
        done: 0,
        failed: 0,
        skipped: skippedLocked,
        lastMessage: label,
      },
      error: '',
      notice: '',
    });
    try { await saveNow(); } catch { /* keep going with local state */ }

    let done = 0;
    let failed = 0;
    let skipped = skippedLocked;
    let currentId: string | null = null;
    let stopped = false;
    let offlineAbort = false;

    while (targets.length && !queueStop) {
      const segmentId = targets.shift() as string;
      const projectNow = get().project;
      if (!projectNow || projectNow.id !== projectId) break;
      const seg = findSegment(projectNow, segmentId) as ProjectSegmentFile | null;
      if (!seg) continue;
      if (seg.locked) {
        skipped += 1;
        set((s) => ({ queue: { ...s.queue, pendingIds: [...targets], skipped } }));
        continue;
      }
      currentId = segmentId;
      mutate((project) => patchSegment(project, segmentId, (sg) => ({
        ...sg,
        state: 'queued' as SegmentState,
        stateMessage: '准备生成…',
      })), 'none');
      set((s) => ({
        queue: {
          ...s.queue,
          currentSegmentId: segmentId,
          pendingIds: [...targets],
          done,
          failed,
          skipped,
        },
      }));

      const ctx = studioContext();
      const projectForRun = get().project;
      if (!projectForRun) break;
      const freshSeg = findSegment(projectForRun, segmentId) as ProjectSegmentFile | null;
      if (!freshSeg) continue;
      let config;
      try {
        config = resolveSegmentConfig(projectForRun, freshSeg, ctx);
      } catch (err) {
        failed += 1;
        markSegmentFailed(projectId, segmentId, errorText(err, '无法构造生成请求'));
        set((s) => ({ queue: { ...s.queue, failed } }));
        continue;
      }
      const validation = validateSegmentPlan(freshSeg, config, ctx);
      if (validation) {
        failed += 1;
        markSegmentFailed(projectId, segmentId, validation);
        set((s) => ({ queue: { ...s.queue, failed } }));
        continue;
      }
      mutate((project) => patchSegment(project, segmentId, (sg) => ({
        ...sg,
        state: 'generating' as SegmentState,
        stateMessage: '生成中…',
      })), 'none');
      scheduleSave();

      const run = runTtsPlan(config.plan);
      activeCancel = run.cancel;
      let result;
      try {
        result = await run.promise;
      } catch (err) {
        activeCancel = null;
        const wasStop = queueStop;
        if (wasStop) {
          stopped = true;
          const cur = get().project;
          if (cur && cur.id === projectId) {
            mutate((project) => patchSegment(project, segmentId, (sg) => ({
              ...sg,
              state: 'interrupted' as SegmentState,
              stateMessage: '已停止',
            })), 'none');
          }
          break;
        }
        if (err instanceof GenerationError && err.category === 'offline') {
          offlineAbort = true;
          const cur = get().project;
          if (cur && cur.id === projectId) {
            mutate((project) => patchSegment(project, segmentId, (sg) => ({
              ...sg,
              state: 'interrupted' as SegmentState,
              stateMessage: '推理服务中断',
            })), 'none');
          }
          break;
        }
        failed += 1;
        markSegmentFailed(projectId, segmentId, describeGenerationError(err));
        set((s) => ({ queue: { ...s.queue, failed } }));
        continue;
      }
      activeCancel = null;
      if (queueStop) {
        // The clip finished right as stop arrived; keep the completed take.
      }
      const bytes = new Uint8Array(await result.blob.arrayBuffer());
      const takeId = `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      try {
        await enqueueOp(async () => {
          const r = unwrap(await bridge().writeTake(projectId, segmentId, {
            takeId,
            audio: bytes,
            timeline: result.timeline,
            sourceHash: config.sourceHash,
            ignoredTags: result.ignoredTags,
            snapshot: result.snapshot,
          }));
          const latest = get().project;
          if (latest && latest.id === projectId && r.take) {
            set({ project: applyTakeToProject(latest, segmentId, r.take) });
          }
        });
        done += 1;
        set((s) => ({ queue: { ...s.queue, done } }));
      } catch (err) {
        failed += 1;
        markSegmentFailed(projectId, segmentId, errorText(err, '保存 take 失败'));
        set((s) => ({ queue: { ...s.queue, failed } }));
      }
    }

    // Anything left unstarted returns to idle; current stopped segment stays interrupted.
    const remaining = new Set(targets);
    const cur = get().project;
    if (cur && cur.id === projectId) {
      const next = {
        ...cur,
        updatedAt: Date.now(),
        chapters: cur.chapters.map((ch) => ({
          ...ch,
          segments: ch.segments.map((sg) => {
            if (remaining.has(sg.id) && sg.state === 'queued') {
              return { ...sg, state: 'idle' as SegmentState, stateMessage: '' };
            }
            if (sg.state === 'queued' && sg.id !== currentId && !remaining.has(sg.id)) {
              return { ...sg, state: 'idle' as SegmentState, stateMessage: '' };
            }
            if (sg.id === currentId && sg.state === 'generating') {
              return { ...sg, state: 'interrupted' as SegmentState, stateMessage: stopped ? '已停止' : '已中断' };
            }
            if (sg.state === 'queued' && sg.id === currentId) {
              return { ...sg, state: 'interrupted' as SegmentState, stateMessage: stopped ? '已停止' : '已中断' };
            }
            return sg;
          }),
        })),
      };
      set({ project: next });
    }
    const summary = stopped
      ? `已停止：成功 ${done}，失败 ${failed}`
      : offlineAbort
        ? `服务中断：成功 ${done}，失败 ${failed}${skipped ? `，跳过锁定 ${skipped}` : ''}`
        : `生成结束：成功 ${done}，失败 ${failed}${skipped ? `，跳过锁定 ${skipped}` : ''}`;
    set({
      queue: {
        ...EMPTY_QUEUE,
        total: filtered.length,
        done,
        failed,
        skipped,
        lastMessage: summary,
        stopRequested: false,
      },
      notice: summary,
    });
    queueRunning = false;
    queueStop = false;
    activeCancel = null;
    currentId = null;
    try { await saveNow(); } catch { /* surfaced in state */ }
    void get().refreshSummaries();
  };

  return {
    summaries: [],
    project: null,
    selectedSegmentId: '',
    loading: false,
    saving: false,
    error: '',
    notice: '',
    layout: null,
    layoutLoading: false,
    queue: { ...EMPTY_QUEUE },
    appVersion: '0.0.0',

    initProjects: async () => {
      if (get().loading || get().project) return;
      set({ loading: true, error: '' });
      let version = get().appVersion;
      try {
        const info = await window.studio?.app?.info?.();
        if (info?.version) version = info.version;
      } catch { /* browser preview */ }
      set({ appVersion: version });
      try {
        const r = unwrap(await bridge().list());
        const summaries = r.projects || [];
        set({ summaries });
        if (!get().project && summaries.length && !queueRunning) {
          await get().openProject(summaries[0].id);
        } else {
          set({ loading: false });
        }
      } catch (err) {
        set({ loading: false, error: errorText(err, '读取项目列表失败') });
      }
    },

    refreshSummaries: async () => {
      try {
        const r = unwrap(await bridge().list());
        set({ summaries: r.projects || [] });
      } catch { /* keep previous list */ }
    },

    openProject: async (id: string) => {
      if (queueRunning) {
        set({ error: '请先停止当前生成队列' });
        return;
      }
      set({ error: '' });
      await flushPending();
      if (queueRunning) return;
      set({ loading: true });
      try {
        const r = unwrap(await bridge().read(id));
        const project = r.project as ProjectFile;
        set({
          project,
          selectedSegmentId: firstSegmentId(project),
          layout: null,
          loading: false,
          notice: '',
        });
      } catch (err) {
        set({ loading: false, error: errorText(err, '打开项目失败') });
      }
    },

    closeProject: async () => {
      if (queueRunning) return;
      await flushPending();
      set({ project: null, selectedSegmentId: '', layout: null, error: '', notice: '' });
    },

    createProject: async (title: string) => {
      if (queueRunning) { set({ error: '请先停止当前生成队列' }); return; }
      await flushPending();
      set({ error: '' });
      try {
        const defaultSnapshot = captureDefaultSnapshot(studioContext());
        const r = unwrap(await bridge().create({
          title: title.trim() || '未命名项目',
          defaultSnapshot,
          outputSampleRate: 24000,
        }));
        let project = r.project as ProjectFile;
        if (!project.chapters.length) {
          project = {
            ...project,
            chapters: [{
              id: `ch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
              title: '第一章',
              order: 0,
              segments: [],
            }],
          };
          const saved = unwrap(await bridge().save(project.id, project));
          project = saved.project as ProjectFile;
        }
        set({
          project,
          selectedSegmentId: firstSegmentId(project),
          layout: null,
          error: '',
          notice: '已创建项目',
        });
        await get().refreshSummaries();
      } catch (err) {
        set({ error: errorText(err, '新建项目失败') });
      }
    },

    renameProject: async (title: string) => {
      const current = get().project;
      if (!current) return;
      const clean = title.trim();
      if (!clean) { set({ error: '项目名称不能为空' }); return; }
      if (clean === current.title) return;
      const next = { ...current, title: clean, updatedAt: Date.now() };
      set({ project: next, error: '' });
      try {
        await saveNow();
        await get().refreshSummaries();
      } catch (err) {
        set({ error: errorText(err, '重命名失败') });
      }
    },

    deleteProject: async (confirmTitle: string) => {
      const current = get().project;
      if (!current) return;
      if (queueRunning) { set({ error: '请先停止当前生成队列' }); return; }
      try {
        unwrap(await bridge().delete(current.id, confirmTitle));
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
        pendingSave = false;
        set({ project: null, selectedSegmentId: '', layout: null, notice: '项目已移入回收站', error: '' });
        await get().refreshSummaries();
        const summaries = get().summaries;
        if (summaries.length) await get().openProject(summaries[0].id);
      } catch (err) {
        set({ error: errorText(err, '删除项目失败') });
        throw err;
      }
    },

    importProjectPackage: async () => {
      if (queueRunning) return { ok: false, message: '请先停止当前生成队列' };
      await flushPending();
      set({ error: '' });
      try {
        const r = await bridge().importPackage();
        if (r.canceled) return { ok: false, canceled: true };
        if (!r.ok) {
          set({ error: r.message || '导入项目包失败' });
          return { ok: false, message: r.message || '导入项目包失败' };
        }
        const project = r.project as ProjectFile;
        set({
          project,
          selectedSegmentId: firstSegmentId(project),
          layout: null,
          notice: `已导入「${project.title}」`,
          error: '',
        });
        await get().refreshSummaries();
        return { ok: true, path: project.id };
      } catch (err) {
        const message = errorText(err, '导入项目包失败');
        set({ error: message });
        return { ok: false, message };
      }
    },

    selectSegment: (id: string) => set({ selectedSegmentId: id }),

    addChapter: () => {
      mutate((project) => {
        const order = project.chapters.reduce((m, ch) => Math.max(m, ch.order), -1) + 1;
        const chapter: ProjectChapter = {
          id: makeId(project, 'ch'),
          title: `第 ${order + 1} 章`,
          order,
          segments: [],
        };
        return { ...project, chapters: [...project.chapters, chapter] };
      }, 'now');
    },

    renameChapter: (chapterId, title) => {
      const clean = title.trim();
      if (!clean) return;
      mutate((project) => ({
        ...project,
        chapters: project.chapters.map((ch) => (ch.id === chapterId ? { ...ch, title: clean.slice(0, 120) } : ch)),
      }), 'debounce');
    },

    deleteChapter: (chapterId) => {
      mutate((project) => {
        const chapters = project.chapters
          .filter((ch) => ch.id !== chapterId || ch.segments.length > 0)
          .map((ch, idx) => ({ ...ch, order: idx }));
        if (chapters.length === project.chapters.length) return project;
        const next = { ...project, chapters };
        const stillSelected = findSegment(next, get().selectedSegmentId);
        if (!stillSelected) set({ selectedSegmentId: firstSegmentId(next) });
        return next;
      }, 'now');
    },

    moveChapter: (sourceId, targetId) => {
      if (sourceId === targetId) return;
      mutate((project) => {
        const ordered = orderedChapters(project);
        const from = ordered.findIndex((ch) => ch.id === sourceId);
        const to = ordered.findIndex((ch) => ch.id === targetId);
        if (from < 0 || to < 0) return project;
        // Insert after the target when moving down, before it when moving up.
        const moved = [...ordered];
        const [item] = moved.splice(from, 1);
        const targetIndexAfter = moved.findIndex((ch) => ch.id === targetId);
        moved.splice(targetIndexAfter + (from < to ? 1 : 0), 0, item);
        return {
          ...project,
          chapters: moved.map((ch, idx) => ({ ...ch, order: idx })),
        };
      }, 'debounce');
    },

    addSegment: (chapterId: string) => {
      let newId = '';
      mutate((project) => {
        const chapter = project.chapters.find((ch) => ch.id === chapterId);
        if (!chapter) return project;
        newId = makeId(project, 'sg');
        const segment: ProjectSegmentFile = {
          id: newId,
          text: '',
          locked: false,
          pauseBeforeMs: 0,
          pauseAfterMs: 0,
          activeTakeId: '',
          takes: [],
          state: 'idle',
          stateMessage: '',
        };
        return {
          ...project,
          chapters: project.chapters.map((ch) => (
            ch.id === chapterId ? { ...ch, segments: [...ch.segments, segment] } : ch
          )),
        };
      }, 'now');
      if (newId) set({ selectedSegmentId: newId });
    },

    updateSegmentText: (segmentId, text) => {
      mutate((project) => patchSegment(project, segmentId, (seg) => {
        if (seg.locked) return seg;
        return { ...seg, text: text.slice(0, 50000), stateMessage: seg.state === 'failed' ? '' : seg.stateMessage };
      }), 'debounce');
    },

    toggleLock: (segmentId) => {
      mutate((project) => patchSegment(project, segmentId, (seg) => {
        if (seg.state === 'generating') return seg;
        return { ...seg, locked: !seg.locked };
      }), 'debounce');
    },

    updatePause: (segmentId, patch) => {
      mutate((project) => patchSegment(project, segmentId, (seg) => {
        const clamp = (v: number | undefined, cur: number): number => {
          if (typeof v !== 'number' || !Number.isFinite(v)) return cur;
          return Math.max(0, Math.min(60000, Math.round(v)));
        };
        return {
          ...seg,
          pauseBeforeMs: clamp(patch.pauseBeforeMs, seg.pauseBeforeMs),
          pauseAfterMs: clamp(patch.pauseAfterMs, seg.pauseAfterMs),
        };
      }), 'debounce');
    },

    patchOverrides: (segmentId, patch) => {
      mutate((project) => patchSegment(project, segmentId, (seg) => {
        const next: SegmentOverrides = { ...(seg.overrides || {}), ...patch };
        for (const key of Object.keys(next) as Array<keyof SegmentOverrides>) {
          const value = next[key];
          if (value === undefined) delete next[key];
        }
        const hasAny = Object.keys(next).length > 0;
        return { ...seg, overrides: hasAny ? next : undefined };
      }), 'debounce');
    },

    setDictionary: (entries) => {
      mutate((project) => ({ ...project, dictionary: entries }), 'debounce');
    },

    setActiveTake: (segmentId, takeId) => {
      const cur = get().project;
      if (!cur) return;
      const seg = findSegment(cur, segmentId);
      if (!seg || !seg.takes.some((t) => t.id === takeId)) return;
      mutate((project) => patchSegment(project, segmentId, (sg) => ({
        ...sg,
        activeTakeId: takeId,
      })), 'debounce');
    },

    moveSegment: (segmentId, targetChapterId, targetSegmentId) => {
      mutate((project) => {
        let moving: ProjectSegmentFile | null = null;
        for (const ch of project.chapters) {
          const found = ch.segments.find((sg) => sg.id === segmentId) as ProjectSegmentFile | undefined;
          if (found) { moving = found; break; }
        }
        if (!moving) return project;
        const targetChapter = project.chapters.find((ch) => ch.id === targetChapterId);
        if (!targetChapter) return project;
        const without = project.chapters.map((ch) => ({
          ...ch,
          segments: ch.segments.filter((sg) => sg.id !== segmentId),
        }));
        return {
          ...project,
          chapters: without.map((ch) => {
            if (ch.id !== targetChapterId) return ch;
            const segs = [...ch.segments];
            if (targetSegmentId) {
              const idx = segs.findIndex((sg) => sg.id === targetSegmentId);
              if (idx >= 0) {
                segs.splice(idx, 0, moving as ProjectSegmentFile);
                return { ...ch, segments: segs };
              }
            }
            segs.push(moving as ProjectSegmentFile);
            return { ...ch, segments: segs };
          }),
        };
      }, 'debounce');
    },

    generateAllUnlocked: async () => {
      if (queueRunning) return;
      const project = get().project;
      if (!project) return;
      const ids = orderedFlat(project).filter((sg) => !sg.locked).map((sg) => sg.id);
      await runQueue(ids, '生成全部未锁定片段');
    },

    continueUnfinished: async () => {
      if (queueRunning) return;
      const project = get().project;
      if (!project) return;
      const ids = orderedFlat(project).filter(isSegmentUnfinished).map((sg) => sg.id);
      await runQueue(ids, '生成未完成片段');
    },

    generateFromSegment: async (segmentId: string) => {
      if (queueRunning) return;
      const project = get().project;
      if (!project) return;
      const flat = orderedFlat(project);
      const idx = flat.findIndex((sg) => sg.id === segmentId);
      if (idx < 0) return;
      const ids = flat.slice(idx).filter((sg) => !sg.locked).map((sg) => sg.id);
      await runQueue(ids, '从当前片段开始生成');
    },

    generateSegment: async (segmentId: string) => {
      if (queueRunning) return;
      const project = get().project;
      if (!project) return;
      const seg = findSegment(project, segmentId);
      if (!seg || seg.locked) return;
      await runQueue([segmentId], '生成当前片段');
    },

    stopQueue: () => {
      if (!queueRunning) return;
      queueStop = true;
      set((s) => ({ queue: { ...s.queue, stopRequested: true, lastMessage: '正在停止…' } }));
      try { activeCancel?.(); } catch { /* noop */ }
    },

    refreshLayout: async () => {
      const current = get().project;
      if (!current) return null;
      set({ layoutLoading: true });
      try {
        await saveNow();
        const r = unwrap(await bridge().layout(current.id));
        set({ layout: r.layout || null, layoutLoading: false });
        return r.layout || null;
      } catch (err) {
        set({ layoutLoading: false, error: errorText(err, '计算导出布局失败') });
        return null;
      }
    },

    exportProject: async (kind): Promise<ExportActionResult> => {
      const current = get().project;
      if (!current) return { ok: false, message: '先打开一个项目' };
      if (queueRunning) return { ok: false, message: '请先停止当前生成队列' };
      set({ error: '' });
      try {
        await saveNow();
      } catch {
        return { ok: false, message: '保存项目失败，未导出' };
      }
      try {
        const p = bridge();
        let r: Awaited<ReturnType<typeof p.exportWav>> | Awaited<ReturnType<typeof p.exportJson>>;
        if (kind === 'wav') r = await p.exportWav(current.id);
        else if (kind === 'srt') r = await p.exportSrt(current.id);
        else if (kind === 'vtt') r = await p.exportVtt(current.id);
        else if (kind === 'json') r = await p.exportJson(current.id);
        else r = await p.exportPackage(current.id);
        if (r.ok) {
          if ('layout' in r && r.layout) set({ layout: r.layout });
          set({ notice: `已导出：${r.path || ''}` });
        } else if (!r.canceled) {
          set({ error: r.message || '导出失败' });
        }
        return r as ExportActionResult;
      } catch (err) {
        const message = errorText(err, '导出失败');
        set({ error: message });
        return { ok: false, message };
      }
    },

    readTakeAudio: async (takeId: string) => {
      const current = get().project;
      if (!current) return null;
      try {
        const r = await bridge().readAudio(current.id, takeId);
        if (!r.ok || !r.data) return null;
        return r.data;
      } catch {
        return null;
      }
    },
  };
});

