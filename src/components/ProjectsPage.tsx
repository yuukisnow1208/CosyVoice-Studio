import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  Plus, Pencil, Trash2, Upload, Download, Play, Square, RotateCw, GripVertical,
  Lock, LockOpen, ChevronRight, ChevronDown, ArrowLeftRight, Loader2, Pause,
  X, RefreshCw, SlidersHorizontal, StepForward, Check, FileAudio, FolderOpen,
  TriangleAlert, BookOpen,
} from 'lucide-react';
import { useStudio } from '../store';
import { useShallow } from 'zustand/react/shallow';
import { useProjectStore } from '../projects/store';
import {
  orderedChapters, type ProjectSegmentFile, type ProjectTakeFile,
  type ProjectLayoutSummary, type SegmentState,
} from '../../electron/projectModel';
import {
  resolveSegmentConfig, takeIsStale, validateSegmentPlan, engineDisplayLabel,
  cloudVoiceIdOf, usableLocalEngines, usableCloudEngines, type ProjectStudioContext,
} from '../projects/config';
import { Dropdown, type DropdownOpt } from './Dropdown';
import { ModalMask } from './ModalMask';
import { Collapse } from './Collapse';
import { Switch } from './Switch';
import { CompareModal, type CompareTakeOption } from './CompareModal';
import { DictionaryEditor } from './DictionaryEditor';
import {
  providerName, isProviderNoRef, providerNoRefLabel,
} from '../providers';
import {
  cloudEngineShort, cloudVoiceName, ALI_DEFAULTS,
} from '../cloud/engines';
import {
  VOLC_VOICES, MINIMAX_VOICES, voicesForAli, type CloudVoice,
} from '../cloud/catalog';
import { voiceFit } from '../voiceFit';
import type {
  AliModel, CloudEngineId, LocalEngineId, Voice,
} from '../types';

function useStudioContext(appVersion: string): ProjectStudioContext {
  const s = useStudio(useShallow((st) => ({
    engine: st.engine,
    localEngine: st.localEngine,
    voices: st.voices,
    localEngines: st.localEngines,
    localParams: st.localParams,
    synthParams: st.synthParams,
    chips: st.chips,
    customInstruct: st.customInstruct,
    localStream: st.localStream,
    volcParams: st.volcParams,
    aliParams: st.aliParams,
    minimaxParams: st.minimaxParams,
    serverOnline: st.serverOnline,
    cloud: st.cloud,
    cloudCatalogs: st.cloudCatalogs,
    inferEngine: st.inferEngine,
    trainingAssetActive: st.trainingAssetActive,
    health: st.health,
  })));
  return { ...s, appVersion };
}

function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function fmtMs(ms: number): string {
  const sec = Math.max(0, ms / 1000);
  if (sec < 60) return `${sec.toFixed(1)} s`;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function stateLabel(state: SegmentState, hasTake: boolean): string {
  if (state === 'queued') return '排队中';
  if (state === 'generating') return '生成中';
  if (state === 'interrupted') return '已中断';
  if (state === 'failed') return '失败';
  return hasTake ? '' : '未生成';
}

function stateClass(state: SegmentState): string {
  if (state === 'generating') return 'ok';
  if (state === 'interrupted') return 'warn';
  if (state === 'failed') return 'err';
  return '';
}

function localVoiceChoices(
  ctx: ProjectStudioContext,
  localEngine: LocalEngineId,
  localParams: Record<string, any>,
  currentId: string,
): DropdownOpt[] {
  if (isProviderNoRef(localEngine, localParams)) return [];
  const match = (v: Voice): boolean => v.source === 'user' || !v.engine || v.engine === localEngine;
  const list = ctx.voices.filter(match);
  const opts: DropdownOpt[] = list.map((v) => {
    const fit = voiceFit(v, localEngine, { voxMode: String(localParams.mode || '') });
    return {
      value: v.id,
      label: fit.status === 'blocked' ? `${v.name}（不兼容）` : v.name,
      disabled: fit.status === 'blocked',
    };
  });
  if (currentId && !opts.some((o) => o.value === currentId)) {
    const voice = ctx.voices.find((v) => v.id === currentId);
    opts.unshift({ value: currentId, label: voice?.name || currentId });
  }
  return opts;
}

function cloudVoiceChoices(
  engine: CloudEngineId,
  params: Record<string, any>,
  ctx: ProjectStudioContext,
): CloudVoice[] {
  const rows: CloudVoice[] = [];
  const seen = new Set<string>();
  const add = (v: { id: string; name: string }) => {
    if (!v.id || seen.has(v.id)) return;
    seen.add(v.id);
    rows.push({
      id: v.id,
      name: v.name || v.id,
      gender: '',
      langs: [],
      category: '',
      desc: '',
    });
  };
  if (engine === 'volc') {
    for (const v of VOLC_VOICES) add(v);
  } else if (engine === 'ali') {
    const model = (typeof params.model === 'string' ? params.model : ALI_DEFAULTS.model) as AliModel;
    for (const v of voicesForAli(model)) add(v);
  } else {
    for (const v of MINIMAX_VOICES) add(v);
  }
  for (const v of ctx.cloudCatalogs?.[engine]?.voices || []) add(v);
  return rows;
}

function takeMetaOf(take: ProjectTakeFile, voices: Voice[]): string {
  const snap = take.snapshot as unknown as Record<string, any> | undefined;
  if (!snap) return '';
  const out: string[] = [];
  const engine = String(snap.engine || '');
  if (engine === 'local') {
    const le = String(snap.localEngine || 'cosyvoice');
    out.push(providerName(le));
    const voice = voices.find((v) => v.id === snap.voiceId);
    if (voice?.name) out.push(voice.name);
    const p = snap.params || {};
    if (typeof p.speed === 'number') out.push(`语速 ${fmtNum(p.speed)}`);
    if (snap.seed != null) out.push(`种子 ${snap.seed}`);
    const chips = snap.expression?.chips;
    if (Array.isArray(chips) && chips.length) out.push(chips.join(' / '));
  } else if (engine === 'volc' || engine === 'ali' || engine === 'minimax') {
    const ce = engine as CloudEngineId;
    out.push(cloudEngineShort(ce));
    if (snap.voiceId) out.push(cloudVoiceName(ce, String(snap.voiceId)));
    const p = snap.params || {};
    const rate = ce === 'ali' ? p.rate : p.speed;
    if (typeof rate === 'number') out.push(`语速 ${fmtNum(rate)}`);
    if (snap.seed != null) out.push(`种子 ${snap.seed}`);
  }
  return out.join(' · ');
}

function CommitNum({
  value, onCommit, min, max, step = 1, ariaLabel, suffix,
}: {
  value: number;
  onCommit(v: number): void;
  min?: number;
  max?: number;
  step?: number;
  ariaLabel: string;
  suffix?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft(String(value)); }, [value]);
  const commit = () => {
    const raw = draft.trim();
    let n = Number(raw);
    if (!raw || !Number.isFinite(n)) {
      setDraft(String(value));
      return;
    }
    if (min !== undefined) n = Math.max(min, n);
    if (max !== undefined) n = Math.min(max, n);
    setDraft(String(n));
    if (n !== value) onCommit(n);
  };
  return (
    <span className="proj-num">
      <input
        type="number"
        aria-label={ariaLabel}
        value={draft}
        min={min}
        max={max}
        step={step}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit();
            (e.target as HTMLInputElement).blur();
          } else if (e.key === 'Escape') {
            setDraft(String(value));
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      {suffix && <em>{suffix}</em>}
    </span>
  );
}

function ChapterTitleInput({
  chapterId, title, onCommit,
}: {
  chapterId: string;
  title: string;
  onCommit(id: string, title: string): void;
}) {
  const [draft, setDraft] = useState(title);
  useEffect(() => { setDraft(title); }, [title]);
  const commit = () => {
    const clean = draft.trim();
    if (clean && clean !== title) onCommit(chapterId, clean);
    else if (!clean) setDraft(title);
  };
  return (
    <input
      className="proj-ch-title"
      aria-label="章节名称"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        else if (e.key === 'Escape') {
          setDraft(title);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

type DragItem =
  | { kind: 'chapter'; id: string }
  | { kind: 'segment'; id: string; chapterId: string };

export function ProjectsPage() {
  const {
    summaries, project, selectedSegmentId, loading, saving, error, notice, layout,
    layoutLoading, queue, appVersion,
    initProjects, openProject, createProject, renameProject, deleteProject,
    importProjectPackage, selectSegment, addChapter, renameChapter, deleteChapter,
    moveChapter, addSegment, updateSegmentText, toggleLock, updatePause,
    patchOverrides, setActiveTake, moveSegment, generateAllUnlocked,
    continueUnfinished, generateFromSegment, generateSegment, stopQueue,
    refreshLayout, exportProject, readTakeAudio, setDictionary,
  } = useProjectStore();

  const ctx = useStudioContext(appVersion);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [playingTake, setPlayingTake] = useState('');
  const [playError, setPlayError] = useState('');
  const [compareOpen, setCompareOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [creating, setCreating] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameTitle, setRenameTitle] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [dictOpen, setDictOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState('');
  const [exportMsg, setExportMsg] = useState('');
  const [dragOver, setDragOver] = useState('');

  const dragRef = useRef<DragItem | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const selectedIdRef = useRef(selectedSegmentId);
  selectedIdRef.current = selectedSegmentId;
  const playUrlsRef = useRef(new Map<string, string>());

  useEffect(() => { void initProjects(); }, [initProjects]);

  const chapters = useMemo(
    () => (project ? orderedChapters(project) : []),
    [project],
  );
  const flat = useMemo(
    () => chapters.flatMap((ch) => ch.segments) as ProjectSegmentFile[],
    [chapters],
  );
  const segIndex = useMemo(() => {
    const map = new Map<string, number>();
    flat.forEach((sg, idx) => map.set(sg.id, idx));
    return map;
  }, [flat]);

  const selected = useMemo(
    () => (project && selectedSegmentId
      ? (flat.find((sg) => sg.id === selectedSegmentId) || null)
      : null),
    [project, selectedSegmentId, flat],
  );

  useEffect(() => {
    if (!project) return;
    if (selected) return;
    if (flat.length && selectedSegmentId !== flat[0].id) selectSegment(flat[0].id);
    else if (!flat.length && selectedSegmentId) selectSegment('');
  }, [project, selected, flat, selectedSegmentId, selectSegment]);

  useEffect(() => {
    setPlayingTake('');
    setPlayError('');
    audioRef.current?.pause();
    const urls = playUrlsRef.current;
    for (const u of urls.values()) {
      try { URL.revokeObjectURL(u); } catch { /* noop */ }
    }
    urls.clear();
  }, [project?.id, selectedSegmentId]);

  useEffect(() => () => {
    audioRef.current?.pause();
    const urls = playUrlsRef.current;
    for (const u of urls.values()) {
      try { URL.revokeObjectURL(u); } catch { /* noop */ }
    }
    urls.clear();
  }, []);

  useEffect(() => {
    if (!exportOpen) return;
    setExportMsg('');
    void refreshLayout();
  }, [exportOpen, refreshLayout]);

  let resolved: ReturnType<typeof resolveSegmentConfig> | null = null;
  if (project && selected) {
    try { resolved = resolveSegmentConfig(project, selected, ctx); } catch { resolved = null; }
  }
  const validation = selected && resolved ? validateSegmentPlan(selected, resolved, ctx) : null;
  const activeTake = selected
    ? (selected.takes.find((t) => t.id === selected.activeTakeId) || null)
    : null;
  const activeTakeIndex = selected && activeTake
    ? selected.takes.findIndex((t) => t.id === activeTake.id)
    : -1;
  const activeStale = activeTake && resolved ? takeIsStale(activeTake, resolved.sourceHash) : false;
  const hasOverrides = !!selected?.overrides && Object.keys(selected.overrides).length > 0;

  let engineKey = '';
  const engineOptions: DropdownOpt[] = [];
  if (resolved) {
    for (const e of usableLocalEngines(ctx)) engineOptions.push({ value: `local:${e.id}`, label: e.label });
    for (const e of usableCloudEngines(ctx)) engineOptions.push({ value: e.id, label: e.label });
    engineKey = resolved.engine === 'local' ? `local:${resolved.localEngine}` : resolved.engine;
    if (engineKey && !engineOptions.some((o) => o.value === engineKey)) {
      engineOptions.unshift({
        value: engineKey,
        label: `${engineDisplayLabel(resolved.engine, resolved.localEngine, ctx)}（不可用）`,
      });
    }
    if (!engineOptions.length) engineOptions.push({ value: engineKey, label: '没有可用引擎' });
  }

  let voiceKey = '';
  let voiceOptions: DropdownOpt[] = [];
  let noRefText = '';
  if (selected && resolved) {
    if (resolved.engine === 'local') {
      if (resolved.noRef) {
        noRefText = providerNoRefLabel(resolved.localEngine, resolved.localParams);
      } else {
        voiceKey = resolved.voice?.id || '';
        voiceOptions = localVoiceChoices(ctx, resolved.localEngine, resolved.localParams, voiceKey);
        if (!voiceOptions.length) voiceOptions = [{ value: '', label: '没有可用角色' }];
      }
    } else {
      const ce = resolved.engine as CloudEngineId;
      const params = (resolved.plan.requestParams || resolved.cloudParams) as Record<string, any>;
      voiceKey = cloudVoiceIdOf(ce, params);
      const rows = cloudVoiceChoices(ce, params, ctx);
      voiceOptions = rows.map((r) => ({ value: r.id, label: r.name || r.id }));
      if (voiceKey && !voiceOptions.some((o) => o.value === voiceKey)) {
        voiceOptions.unshift({ value: voiceKey, label: cloudVoiceName(ce, voiceKey) });
      }
      if (!voiceOptions.length) voiceOptions = [{ value: '', label: '没有可用角色' }];
    }
  }

  const isCloud = resolved && resolved.engine !== 'local' ? resolved.engine as CloudEngineId : null;
  const speed = resolved
    ? (resolved.engine === 'local'
      ? resolved.synthParams.speed
      : Number((resolved.engine === 'ali' ? resolved.cloudParams.rate : resolved.cloudParams.speed) ?? 1))
    : 1;
  const cloudSpeedKey = resolved?.engine === 'ali' ? 'rate' : 'speed';
  const sp = resolved?.synthParams;
  const cp = resolved?.cloudParams || {};

  const compareTakes: CompareTakeOption[] = useMemo(() => (
    selected
      ? selected.takes.map((take, idx) => ({
        id: take.id,
        label: `Take ${idx + 1}`,
        meta: takeMetaOf(take, ctx.voices),
      }))
      : []
  ), [selected, ctx.voices]);

  const patchSynth = (patch: Record<string, unknown>) => {
    if (!selected) return;
    patchOverrides(selected.id, {
      synthParams: { ...(selected.overrides?.synthParams || {}), ...patch },
    });
  };
  const patchCloud = (patch: Record<string, unknown>) => {
    if (!selected) return;
    patchOverrides(selected.id, {
      cloudParams: { ...(selected.overrides?.cloudParams || {}), ...patch },
    });
  };
  const clearOverrides = () => {
    if (!selected) return;
    patchOverrides(selected.id, {
      voiceId: undefined,
      engine: undefined,
      localEngine: undefined,
      synthParams: undefined,
      localParams: undefined,
      cloudParams: undefined,
      chips: undefined,
      customInstruct: undefined,
    });
  };

  const changeEngine = (val: string) => {
    if (!selected || !val) return;
    if (val.startsWith('local:')) {
      const le = val.slice(6) as LocalEngineId;
      patchOverrides(selected.id, {
        engine: 'local',
        localEngine: le,
        voiceId: undefined,
        localParams: undefined,
        cloudParams: undefined,
      });
    } else {
      patchOverrides(selected.id, {
        engine: val,
        localEngine: undefined,
        voiceId: undefined,
        localParams: undefined,
        cloudParams: undefined,
      });
    }
  };

  const stopPlayback = () => {
    try { audioRef.current?.pause(); } catch { /* noop */ }
    setPlayingTake('');
  };

  const togglePlay = async (takeId: string) => {
    if (!project) return;
    if (playingTake === takeId) {
      stopPlayback();
      return;
    }
    stopPlayback();
    setPlayError('');
    const startedFor = selectedIdRef.current;
    const bytes = await readTakeAudio(takeId);
    if (!bytes) {
      if (selectedIdRef.current === startedFor) setPlayError('音频文件缺失或已损坏');
      return;
    }
    if (selectedIdRef.current !== startedFor) return;
    let url = playUrlsRef.current.get(takeId);
    if (!url) {
      url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: 'audio/wav' }));
      playUrlsRef.current.set(takeId, url);
    }
    let audio = audioRef.current;
    if (!audio) {
      audio = new Audio();
      audioRef.current = audio;
    }
    audio.onended = () => setPlayingTake('');
    audio.onerror = () => {
      setPlayingTake('');
      setPlayError('音频文件缺失或已损坏');
    };
    audio.src = url;
    try { audio.currentTime = 0; } catch { /* noop */ }
    try {
      await audio.play();
      setPlayingTake(takeId);
    } catch {
      setPlayingTake('');
    }
  };

  const startDrag = (e: DragEvent, item: DragItem) => {
    dragRef.current = item;
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', item.id);
    } catch { /* noop */ }
  };

  const endDrag = () => {
    dragRef.current = null;
    setDragOver('');
  };

  const onChapterDragOver = (e: DragEvent, chapterId: string) => {
    const d = dragRef.current;
    if (!d) return;
    if (d.kind === 'chapter' && d.id === chapterId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOver(`ch:${chapterId}`);
  };

  const onChapterDrop = (e: DragEvent, chapterId: string) => {
    e.preventDefault();
    const d = dragRef.current;
    endDrag();
    if (!d) return;
    if (d.kind === 'chapter') {
      if (d.id !== chapterId) moveChapter(d.id, chapterId);
    } else {
      moveSegment(d.id, chapterId);
    }
  };

  const onSegmentDragOver = (e: DragEvent, chapterId: string, segmentId: string) => {
    const d = dragRef.current;
    if (!d || d.kind !== 'segment' || d.id === segmentId) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDragOver(`sg:${segmentId}`);
  };

  const onSegmentDrop = (e: DragEvent, chapterId: string, segmentId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const d = dragRef.current;
    endDrag();
    if (!d || d.kind !== 'segment' || d.id === segmentId) return;
    moveSegment(d.id, chapterId, segmentId);
  };

  const submitNew = async () => {
    if (creating) return;
    setCreating(true);
    await createProject(newTitle);
    setCreating(false);
    const st = useProjectStore.getState();
    if (!st.error) {
      setNewOpen(false);
      setNewTitle('');
    }
  };

  const submitRename = async () => {
    const clean = renameTitle.trim();
    if (!clean) return;
    await renameProject(clean);
    if (!useProjectStore.getState().error) setRenameOpen(false);
  };

  const submitDelete = async () => {
    if (!project || deleteConfirm.trim() !== project.title) return;
    try {
      await deleteProject(deleteConfirm.trim());
      setDeleteOpen(false);
      setDeleteConfirm('');
    } catch { /* error surfaced in state */ }
  };

  const handleExport = async (kind: 'wav' | 'srt' | 'vtt' | 'json' | 'package') => {
    if (exportBusy) return;
    setExportMsg('');
    setExportBusy(kind);
    const res = await exportProject(kind);
    setExportBusy('');
    if (res.ok) setExportMsg(res.path ? `已导出：${res.path}` : '已导出');
    else if (!res.canceled) setExportMsg(res.message || '导出失败');
  };

  const projectOptions: DropdownOpt[] = summaries.map((s) => ({
    value: s.id,
    label: s.title,
  }));
  const orderedChaptersView = chapters;
  const unlockedCount = flat.filter((sg) => !sg.locked).length;
  const unfinishedCount = flat.filter((sg) => !sg.locked && (
    sg.state === 'interrupted' || sg.state === 'failed' || !sg.activeTakeId
  )).length;
  const queueTotal = queue.total;
  const queueDone = queue.done + queue.failed;
  const queueIndex = queue.currentSegmentId ? (segIndex.get(queue.currentSegmentId) || 0) + 1 : 0;

  const renderDictModal = () => {
    if (!dictOpen || !project) return null;
    return (
      <ModalMask
        className="ovl-mask dialog-ovl no-chain"
        onClose={() => setDictOpen(false)}
        onClick={() => setDictOpen(false)}
        role="dialog"
        aria-modal="true"
        aria-label="项目词典"
      >
        <div className="params-modal proj-dict-modal" onClick={(e) => e.stopPropagation()}>
          <div className="synth-card-head">
            <span className="synth-card-icon"><BookOpen size={18} /></span>
            <b>项目词典</b>
            <span className="synth-flag">{project.title}</span>
            <button className="cs-iconbtn" aria-label="关闭" onClick={() => setDictOpen(false)}>
              <X size={18} />
            </button>
          </div>
          <div className="params-modal-body proj-dict-body">
            <DictionaryEditor
              key={project.id}
              entries={project.dictionary || []}
              onChange={setDictionary}
            />
          </div>
        </div>
      </ModalMask>
    );
  };

  const renderExportModal = () => {
    if (!exportOpen) return null;
    const sum = layout as ProjectLayoutSummary | null;
    const levelText = sum?.subtitleLevel === 'sentence' ? '句级' : '段落级';
    const subtitleNote = sum?.subtitleLevel === 'sentence' ? '句级' : '段落级（无逐句对齐）';
    return (
      <ModalMask
        className="ovl-mask dialog-ovl"
        onClose={() => { if (!exportBusy) setExportOpen(false); }}
        onClick={() => { if (!exportBusy) setExportOpen(false); }}
        role="dialog"
        aria-modal="true"
        aria-label="导出项目"
      >
        <div className="ovl-card dialog-card proj-dialog proj-export-dialog" onClick={(e) => e.stopPropagation()}>
          <b className="dialog-title">导出项目</b>
          {layoutLoading || !sum ? (
            <div className="proj-export-loading"><Loader2 size={16} className="spin" />正在计算布局…</div>
          ) : (
            <>
              <div className="proj-export-sum">
                <div><span>采样率</span><b>{sum.outputSampleRate} Hz</b></div>
                <div><span>总时长</span><b>{fmtMs(sum.totalMs)}</b></div>
                <div><span>片段</span><b>{sum.segments}</b></div>
                <div><span>字幕级别</span><b className={sum.subtitleLevel === 'sentence' ? '' : 'level-seg'}>{levelText}</b></div>
              </div>
              <div className="proj-export-rows">
                <div className="proj-export-row">
                  <FileAudio size={16} />
                  <div>
                    <b>WAV 音频</b>
                    <span>
                      {`${sum.outputSampleRate} Hz · ${fmtMs(sum.totalMs)}`}
                      {sum.resampledTakes.length ? ` · 重采样 ${sum.resampledTakes.length} 个 take` : ''}
                    </span>
                  </div>
                  <button className="cs-ghost sm" disabled={!!exportBusy} onClick={() => void handleExport('wav')}>
                    {exportBusy === 'wav' ? <Loader2 size={14} className="spin" /> : <Download size={14} />}导出
                  </button>
                </div>
                <div className="proj-export-row">
                  <FileAudio size={16} />
                  <div>
                    <b>SRT 字幕</b>
                    <span>{`字幕级别：${subtitleNote}`}</span>
                  </div>
                  <button className="cs-ghost sm" disabled={!!exportBusy} onClick={() => void handleExport('srt')}>
                    {exportBusy === 'srt' ? <Loader2 size={14} className="spin" /> : <Download size={14} />}导出
                  </button>
                </div>
                <div className="proj-export-row">
                  <FileAudio size={16} />
                  <div>
                    <b>VTT 字幕</b>
                    <span>{`字幕级别：${subtitleNote}`}</span>
                  </div>
                  <button className="cs-ghost sm" disabled={!!exportBusy} onClick={() => void handleExport('vtt')}>
                    {exportBusy === 'vtt' ? <Loader2 size={14} className="spin" /> : <Download size={14} />}导出
                  </button>
                </div>
                <div className="proj-export-row">
                  <FileAudio size={16} />
                  <div>
                    <b>项目 JSON</b>
                    <span>{`${sum.segments} 个片段与参数快照`}</span>
                  </div>
                  <button className="cs-ghost sm" disabled={!!exportBusy} onClick={() => void handleExport('json')}>
                    {exportBusy === 'json' ? <Loader2 size={14} className="spin" /> : <Download size={14} />}导出
                  </button>
                </div>
                <div className="proj-export-row">
                  <FileAudio size={16} />
                  <div>
                    <b>项目包</b>
                    <span>含清单、音频与校验和</span>
                  </div>
                  <button className="cs-ghost sm" disabled={!!exportBusy} onClick={() => void handleExport('package')}>
                    {exportBusy === 'package' ? <Loader2 size={14} className="spin" /> : <Download size={14} />}导出
                  </button>
                </div>
              </div>
              {sum.skipped.length > 0 && (
                <div className="proj-export-note">
                  {`跳过 ${sum.skipped.length} 个片段：${sum.skipped.map((s) => s.reason).filter(Boolean).slice(0, 3).join('；')}`}
                </div>
              )}
              {exportMsg && (
                <div className={`proj-export-note ${exportMsg.startsWith('已导出') ? '' : 'proj-export-err'}`}>{exportMsg}</div>
              )}
            </>
          )}
          <div className="dialog-actions">
            <button className="cs-ghost" disabled={!!exportBusy} onClick={() => setExportOpen(false)}>关闭</button>
          </div>
        </div>
      </ModalMask>
    );
  };

  if (!project) {
    return (
      <>
        <div className="proj-page">
          <div className="proj-empty-page">
            {loading ? (
              <Loader2 size={22} className="spin" />
            ) : (
              <>
                <div className="proj-empty-art"><FolderOpen size={26} /></div>
                <b>还没有项目</b>
                <div className="proj-empty-actions">
                  <button className="cs-primary" onClick={() => { setNewOpen(true); setNewTitle(''); }}>
                    <Plus size={16} />新建项目
                  </button>
                  <button className="cs-ghost" onClick={() => void importProjectPackage()}>
                    <Upload size={16} />导入项目包
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
        {newOpen && (
          <ModalMask className="ovl-mask dialog-ovl" role="dialog" aria-modal="true" aria-label="新建项目" onClose={() => setNewOpen(false)} onClick={() => setNewOpen(false)}>
            <div className="ovl-card dialog-card proj-dialog" onClick={(e) => e.stopPropagation()}>
              <div className="dialog-mark info" aria-hidden="true"><Plus size={24} /></div>
              <b className="dialog-title">新建项目</b>
              <input
                className="proj-dialog-input"
                autoFocus
                placeholder="项目名称"
                aria-label="项目名称"
                value={newTitle}
                maxLength={80}
                onChange={(e) => setNewTitle(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void submitNew(); }}
              />
              <div className="dialog-actions">
                <button className="cs-text" onClick={() => setNewOpen(false)}>取消</button>
                <button className="cs-primary" disabled={creating} onClick={() => void submitNew()}>
                  {creating ? '创建中…' : '创建'}
                </button>
              </div>
            </div>
          </ModalMask>
        )}
      </>
    );
  }

  return (
    <>
      <div className="proj-page">
        <div className="proj-bar">
          <div className="proj-bar-left">
            <b className="proj-title" title={project.title}>{project.title}</b>
            <button
              className="cs-iconbtn"
              title="重命名项目"
              aria-label="重命名项目"
              onClick={() => { setRenameTitle(project.title); setRenameOpen(true); }}
            >
              <Pencil size={16} />
            </button>
            <button
              className="cs-iconbtn"
              title="删除项目"
              aria-label="删除项目"
              onClick={() => { setDeleteConfirm(''); setDeleteOpen(true); }}
            >
              <Trash2 size={16} />
            </button>
            {saving && <span className="proj-saving">保存中…</span>}
          </div>
          <div className="proj-bar-right">
            {queue.active ? (
              <>
                <span className="proj-qstat">
                  {queue.stopRequested
                    ? '正在停止…'
                    : `${queueDone}/${queueTotal}${queueIndex ? ` · 片段 ${queueIndex}` : ''}`}
                </span>
                <button className="cs-primary sm stop" onClick={stopQueue}>
                  <Square size={15} />停止
                </button>
              </>
            ) : (
              <>
                <button
                  className="cs-ghost sm"
                  disabled={!unfinishedCount}
                  title="只生成未锁定且未完成、已中断或失败的片段"
                  onClick={() => void continueUnfinished()}
                >
                  <RotateCw size={15} />继续未完成
                </button>
                <button
                  className="cs-ghost sm"
                  disabled={!selected || selected.locked}
                  title="从当前片段开始生成未锁定片段"
                  onClick={() => { if (selected) void generateFromSegment(selected.id); }}
                >
                  <StepForward size={15} />从选中开始
                </button>
                <button
                  className="cs-primary sm"
                  disabled={!unlockedCount}
                  onClick={() => void generateAllUnlocked()}
                >
                  <Play size={15} />生成全部
                </button>
              </>
            )}
            <button
              className="cs-ghost sm"
              disabled={queue.active}
              onClick={() => setDictOpen(true)}
            >
              <BookOpen size={15} />词典
            </button>
            <button
              className="cs-ghost sm"
              disabled={queue.active}
              onClick={() => setExportOpen(true)}
            >
              <Download size={15} />导出
            </button>
          </div>
        </div>

        {(error || notice) && (
          <div className={`proj-msg ${error ? 'err' : ''}`} role="status">
            <span>{error || notice}</span>
            <button
              className="cs-iconbtn"
              aria-label="关闭提示"
              onClick={() => useProjectStore.setState({ error: '', notice: '' })}
            >
              <X size={14} />
            </button>
          </div>
        )}

        <div className="proj-work">
          <section className="proj-pane proj-left" aria-label="项目结构">
            <div className="proj-pane-head">
              <Dropdown
                value={project.id}
                options={projectOptions}
                onChange={(id) => { if (id && id !== project.id) void openProject(id); }}
                ariaLabel="选择项目"
                disabled={queue.active}
              />
              <button
                className="cs-iconbtn"
                title="新建项目"
                aria-label="新建项目"
                onClick={() => { setNewTitle(''); setNewOpen(true); }}
              >
                <Plus size={16} />
              </button>
              <button
                className="cs-iconbtn"
                title="导入项目包"
                aria-label="导入项目包"
                disabled={queue.active}
                onClick={() => void importProjectPackage()}
              >
                <Upload size={16} />
              </button>
            </div>
            <div className="proj-scroll">
              {orderedChaptersView.length === 0 && (
                <div className="proj-empty">还没有章节</div>
              )}
              {orderedChaptersView.map((ch) => {
                const isCollapsed = collapsed.has(ch.id);
                return (
                  <div
                    key={ch.id}
                    className={`proj-chapter ${dragOver === `ch:${ch.id}` ? 'drop' : ''}`}
                    onDragOver={(e) => onChapterDragOver(e, ch.id)}
                    onDrop={(e) => onChapterDrop(e, ch.id)}
                  >
                    <div className="proj-chapter-head">
                      <span
                        className="proj-grip"
                        draggable={!queue.active}
                        title="拖拽排序章节"
                        onDragStart={(e) => startDrag(e, { kind: 'chapter', id: ch.id })}
                        onDragEnd={endDrag}
                      >
                        <GripVertical size={14} />
                      </span>
                      <button
                        className="proj-ch-chev"
                        aria-label={isCollapsed ? '展开章节' : '收起章节'}
                        onClick={() => {
                          setCollapsed((prev) => {
                            const next = new Set(prev);
                            if (next.has(ch.id)) next.delete(ch.id); else next.add(ch.id);
                            return next;
                          });
                        }}
                      >
                        {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                      </button>
                      <ChapterTitleInput chapterId={ch.id} title={ch.title} onCommit={renameChapter} />
                      <span className="proj-ch-count">{ch.segments.length}</span>
                      <button
                        className="proj-mini-btn"
                        title="新建片段"
                        aria-label={`在 ${ch.title} 新建片段`}
                        disabled={queue.active}
                        onClick={() => {
                          addSegment(ch.id);
                          setCollapsed((prev) => {
                            if (!prev.has(ch.id)) return prev;
                            const next = new Set(prev);
                            next.delete(ch.id);
                            return next;
                          });
                        }}
                      >
                        <Plus size={14} />
                      </button>
                      {ch.segments.length === 0 && (
                        <button
                          className="proj-mini-btn"
                          title="删除空章节"
                          aria-label="删除空章节"
                          disabled={queue.active}
                          onClick={() => deleteChapter(ch.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                    {!isCollapsed && (
                      <div className="proj-segs">
                        {ch.segments.map((seg) => {
                          const sg = seg as ProjectSegmentFile;
                          const isSel = selected?.id === sg.id;
                          const isQueueCurrent = queue.active && queue.currentSegmentId === sg.id;
                          return (
                            <div
                              key={sg.id}
                              className={`proj-seg ${isSel ? 'active' : ''} ${dragOver === `sg:${sg.id}` ? 'drop' : ''}`}
                              role="button"
                              tabIndex={0}
                              onClick={() => selectSegment(sg.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  selectSegment(sg.id);
                                }
                              }}
                              onDragOver={(e) => onSegmentDragOver(e, ch.id, sg.id)}
                              onDrop={(e) => onSegmentDrop(e, ch.id, sg.id)}
                            >
                              <span
                                className="proj-grip"
                                draggable={!queue.active}
                                title="拖拽排序片段"
                                onClick={(e) => e.stopPropagation()}
                                onDragStart={(e) => startDrag(e, { kind: 'segment', id: sg.id, chapterId: ch.id })}
                                onDragEnd={endDrag}
                              >
                                <GripVertical size={13} />
                              </span>
                              <span className="proj-seg-no">{(segIndex.get(sg.id) || 0) + 1}</span>
                              <span className={`proj-seg-txt ${!sg.text.trim() ? 'empty' : ''}`}>
                                {sg.text.trim().replace(/\s+/g, ' ') || '空片段'}
                              </span>
                              <span className={`proj-seg-ic ${sg.state === 'generating' || isQueueCurrent ? 'gen' : ''}`}>
                                {sg.locked && <Lock size={12} />}
                                {sg.state === 'generating' && <Loader2 size={12} className="spin" />}
                                {sg.state === 'queued' && <i className="proj-dot queued" />}
                                {sg.state === 'failed' && <i className="proj-dot failed" />}
                                {sg.state === 'interrupted' && <i className="proj-dot interrupted" />}
                                {sg.state === 'idle' && sg.takes.length > 0 && <span className="proj-take-n">{sg.takes.length}</span>}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
              <button className="proj-add-ch" disabled={queue.active} onClick={addChapter}>
                <Plus size={14} />新建章节
              </button>
            </div>
          </section>

          <section className="proj-pane proj-mid" aria-label="片段编辑">
            {!selected ? (
              <div className="proj-mid-empty">
                {flat.length === 0 ? '在左侧新建章节和片段' : '选择一个片段'}
              </div>
            ) : (
              <>
                <div className="proj-seg-head">
                  <div className="proj-seg-title">
                    <b>片段 {(segIndex.get(selected.id) || 0) + 1}</b>
                    <span className="proj-seg-of">/ {flat.length}</span>
                    {(stateLabel(selected.state, !!activeTake) || selected.locked) && (
                      <span className={`proj-badge ${stateClass(selected.state)}`}>
                        {selected.locked && <Lock size={11} />}
                        {selected.locked ? (selected.state === 'idle' ? '已锁定' : `已锁定 · ${stateLabel(selected.state, true)}`) : stateLabel(selected.state, !!activeTake)}
                      </span>
                    )}
                  </div>
                  <div className="proj-seg-actions">
                    <span className={`proj-seg-take ${activeStale ? 'stale' : ''}`}>
                      {activeTake
                        ? `当前 Take ${activeTakeIndex + 1}${activeStale ? ' · 过期' : ''}`
                        : '未生成'}
                    </span>
                    <button
                      className={`proj-lockbtn ${selected.locked ? 'on' : ''}`}
                      title={selected.locked ? '解锁片段' : '锁定片段（批量跳过，正文不可编辑）'}
                      aria-label={selected.locked ? '解锁片段' : '锁定片段'}
                      aria-pressed={selected.locked}
                      disabled={selected.state === 'generating'}
                      onClick={() => toggleLock(selected.id)}
                    >
                      {selected.locked ? <LockOpen size={16} /> : <Lock size={16} />}
                    </button>
                  </div>
                </div>
                <div className="proj-editor-wrap">
                  <textarea
                    className="proj-editor"
                    aria-label="片段文本"
                    value={selected.text}
                    placeholder="输入片段文本"
                    spellCheck={false}
                    disabled={selected.locked}
                    onChange={(e) => updateSegmentText(selected.id, e.target.value)}
                  />
                </div>
                <div className="proj-seg-foot">
                  {playError ? (
                    <span className="warn">{playError}</span>
                  ) : selected.stateMessage ? (
                    <span className={selected.state === 'failed' ? 'warn' : ''}>{selected.stateMessage}</span>
                  ) : selected.locked ? (
                    <span>已锁定，正文不可编辑</span>
                  ) : (
                    <span>{`${selected.text.length} 字`}</span>
                  )}
                </div>
              </>
            )}
          </section>

          <section className="proj-pane proj-right" aria-label="片段设置">
            <div className="proj-pane-head">
              <b>片段设置</b>
              {selected && hasOverrides && (
                <button className="proj-reset" onClick={clearOverrides}>
                  <RefreshCw size={12} />恢复默认
                </button>
              )}
            </div>
            {!selected ? (
              <div className="proj-mid-empty">选择一个片段</div>
            ) : (
              <>
                <div className="proj-scroll">
                  <div className="proj-field">
                    <label>引擎</label>
                    <Dropdown
                      value={engineKey}
                      options={engineOptions}
                      onChange={changeEngine}
                      ariaLabel="片段引擎"
                    />
                  </div>
                  <div className="proj-field">
                    <label>角色</label>
                    {noRefText ? (
                      <div className="proj-readonly">{noRefText}</div>
                    ) : (
                      <Dropdown
                        value={voiceKey}
                        options={voiceOptions}
                        onChange={(id) => patchOverrides(selected.id, { voiceId: id || undefined })}
                        ariaLabel="片段角色"
                        disabled={!voiceOptions.length || voiceOptions.every((o) => !o.value)}
                      />
                    )}
                  </div>
                  <div className="proj-field">
                    <div className="proj-field-head">
                      <label>语速</label>
                      <b>{fmtNum(speed)}×</b>
                    </div>
                    <input
                      className="md-slider"
                      type="range"
                      min={0.5}
                      max={2}
                      step={0.05}
                      value={speed}
                      aria-label="片段语速"
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (resolved?.engine === 'local') patchSynth({ speed: v });
                        else if (isCloud) patchCloud({ [cloudSpeedKey]: v });
                      }}
                    />
                  </div>
                  <div className="proj-field">
                    <label>停顿</label>
                    <div className="proj-pause-row">
                      <CommitNum
                        value={selected.pauseBeforeMs}
                        ariaLabel="片段前停顿"
                        min={0}
                        max={60000}
                        step={100}
                        suffix="前 ms"
                        onCommit={(v) => updatePause(selected.id, { pauseBeforeMs: v })}
                      />
                      <CommitNum
                        value={selected.pauseAfterMs}
                        ariaLabel="片段后停顿"
                        min={0}
                        max={60000}
                        step={100}
                        suffix="后 ms"
                        onCommit={(v) => updatePause(selected.id, { pauseAfterMs: v })}
                      />
                    </div>
                  </div>
                  <div className="proj-inspector">
                    <button
                      className={`proj-insp-head ${inspectorOpen ? 'open' : ''}`}
                      aria-expanded={inspectorOpen}
                      onClick={() => setInspectorOpen((v) => !v)}
                    >
                      <SlidersHorizontal size={14} />
                      <span>参数覆盖</span>
                      {hasOverrides && <i className="proj-insp-flag">已覆盖</i>}
                      <ChevronDown size={14} className="chev" />
                    </button>
                    <Collapse open={inspectorOpen}>
                      <div className="proj-insp-body">
                        {resolved?.engine === 'local' && sp && (
                          <>
                            <div className="proj-adv-row">
                              <span>种子</span>
                              <input
                                className="proj-inp"
                                type="number"
                                min={0}
                                max={999999999}
                                placeholder="随机"
                                aria-label="种子覆盖"
                                value={sp.seed == null ? '' : String(sp.seed)}
                                onChange={(e) => {
                                  const raw = e.target.value.trim();
                                  if (!raw) { patchSynth({ seed: null }); return; }
                                  const n = Number(raw);
                                  if (Number.isFinite(n)) patchSynth({ seed: Math.max(0, Math.min(999999999, Math.floor(n))) });
                                }}
                              />
                            </div>
                            <div className="proj-adv-row">
                              <span>固定逐句种子</span>
                              <Switch
                                on={!!sp.fixedSentenceSeed}
                                label="固定逐句种子"
                                onChange={(v) => patchSynth({ fixedSentenceSeed: v })}
                              />
                            </div>
                            <div className="proj-adv-row">
                              <span>采样 Top-K</span>
                              <CommitNum value={sp.topK} min={1} max={100} ariaLabel="Top-K 覆盖" onCommit={(v) => patchSynth({ topK: Math.round(v) })} />
                            </div>
                            <div className="proj-adv-row">
                              <span>推理步数</span>
                              <CommitNum value={sp.flowSteps} min={2} max={40} ariaLabel="推理步数覆盖" onCommit={(v) => patchSynth({ flowSteps: Math.round(v) })} />
                            </div>
                            <div className="proj-adv-row">
                              <span>长度上限</span>
                              <CommitNum value={sp.maxRatio} min={2} max={60} step={0.5} ariaLabel="长度上限覆盖" suffix="×" onCommit={(v) => patchSynth({ maxRatio: v })} />
                            </div>
                            <div className="proj-adv-row">
                              <span>长度下限</span>
                              <CommitNum value={sp.minRatio} min={1} max={20} step={0.5} ariaLabel="长度下限覆盖" suffix="×" onCommit={(v) => patchSynth({ minRatio: v })} />
                            </div>
                            <div className="proj-adv-row">
                              <span>句长阈值</span>
                              <CommitNum value={sp.sentMinLen} min={4} max={80} ariaLabel="句长阈值覆盖" onCommit={(v) => patchSynth({ sentMinLen: Math.round(v) })} />
                            </div>
                            <div className="proj-adv-row">
                              <span>句间停顿</span>
                              <CommitNum value={sp.sentencePause} min={0} max={3} step={0.05} ariaLabel="句间停顿覆盖" suffix="s" onCommit={(v) => patchSynth({ sentencePause: v })} />
                            </div>
                          </>
                        )}
                        {isCloud === 'ali' && (
                          <>
                            <div className="proj-adv-row">
                              <span>种子</span>
                              <input
                                className="proj-inp"
                                type="number"
                                min={0}
                                max={999999999}
                                placeholder="随机"
                                aria-label="云端种子覆盖"
                                value={typeof cp.seed === 'number' ? String(cp.seed) : ''}
                                onChange={(e) => {
                                  const raw = e.target.value.trim();
                                  if (!raw) { patchCloud({ seed: null }); return; }
                                  const n = Number(raw);
                                  if (Number.isFinite(n)) patchCloud({ seed: Math.max(0, Math.min(999999999, Math.floor(n))) });
                                }}
                              />
                            </div>
                            <div className="proj-adv-row">
                              <span>音高</span>
                              <CommitNum value={Number(cp.pitch ?? 1)} min={0.5} max={2} step={0.05} ariaLabel="云端音高覆盖" onCommit={(v) => patchCloud({ pitch: v })} />
                            </div>
                            <div className="proj-adv-row">
                              <span>音量</span>
                              <CommitNum value={Number(cp.volume ?? 50)} min={0} max={100} ariaLabel="云端音量覆盖" onCommit={(v) => patchCloud({ volume: Math.round(v) })} />
                            </div>
                          </>
                        )}
                        {isCloud === 'volc' && (
                          <>
                            <div className="proj-adv-row">
                              <span>音高</span>
                              <CommitNum value={Number(cp.pitch ?? 0)} min={-12} max={12} ariaLabel="云端音高覆盖" onCommit={(v) => patchCloud({ pitch: Math.round(v) })} />
                            </div>
                            <div className="proj-adv-row">
                              <span>音量</span>
                              <CommitNum value={Number(cp.volume ?? 1)} min={0.5} max={2} step={0.05} ariaLabel="云端音量覆盖" onCommit={(v) => patchCloud({ volume: v })} />
                            </div>
                          </>
                        )}
                        {isCloud === 'minimax' && (
                          <>
                            <div className="proj-adv-row">
                              <span>音高</span>
                              <CommitNum value={Number(cp.pitch ?? 0)} min={-12} max={12} ariaLabel="云端音高覆盖" onCommit={(v) => patchCloud({ pitch: Math.round(v) })} />
                            </div>
                            <div className="proj-adv-row">
                              <span>音量</span>
                              <CommitNum value={Number(cp.volume ?? 10)} min={1} max={100} ariaLabel="云端音量覆盖" onCommit={(v) => patchCloud({ volume: Math.round(v) })} />
                            </div>
                          </>
                        )}
                        {!resolved && <div className="proj-takes-empty">无法解析当前参数</div>}
                      </div>
                    </Collapse>
                  </div>
                  <div className="proj-takes-head">
                    <b>Take</b>
                    <span className="proj-takes-count">{selected.takes.length}</span>
                    <button
                      className="cs-ghost sm"
                      disabled={selected.takes.length < 2 || queue.active}
                      title={selected.takes.length < 2 ? '至少需要两个 take' : '盲测对比'}
                      onClick={() => setCompareOpen(true)}
                    >
                      <ArrowLeftRight size={14} />对比
                    </button>
                  </div>
                  {selected.takes.length === 0 ? (
                    <div className="proj-takes-empty">还没有 take</div>
                  ) : (
                    <div className="proj-take-list">
                      {selected.takes.map((take, idx) => ({ take, idx })).reverse().map(({ take, idx }) => {
                        const isActive = take.id === selected.activeTakeId;
                        const stale = resolved ? takeIsStale(take, resolved.sourceHash) : false;
                        const meta = takeMetaOf(take, ctx.voices);
                        const isPlaying = playingTake === take.id;
                        return (
                          <div
                            key={take.id}
                            className={`proj-take ${isActive ? 'active' : ''}`}
                            role="button"
                            tabIndex={0}
                            onClick={() => setActiveTake(selected.id, take.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setActiveTake(selected.id, take.id);
                              }
                            }}
                          >
                            <button
                              className="proj-take-play"
                              aria-label={isPlaying ? `暂停 Take ${idx + 1}` : `播放 Take ${idx + 1}`}
                              onClick={(e) => { e.stopPropagation(); void togglePlay(take.id); }}
                            >
                              {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                            </button>
                            <div className="proj-take-main">
                              <b>
                                {`Take ${idx + 1}`}
                                {stale && <em>过期</em>}
                              </b>
                              <span>{`${meta ? `${meta} · ` : ''}${fmtMs(take.durationMs)}`}</span>
                            </div>
                            <span className="proj-take-flag">
                              {isActive ? <Check size={14} /> : null}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div className="proj-pane-foot">
                  {validation && !selected.locked && selected.text.trim() && !queue.active && (
                    <div className="proj-foot-warn">{validation}</div>
                  )}
                  <button
                    className="cs-primary"
                    disabled={selected.locked || !selected.text.trim() || queue.active}
                    onClick={() => void generateSegment(selected.id)}
                  >
                    {queue.active && queue.currentSegmentId === selected.id
                      ? <Loader2 size={16} className="spin" />
                      : <Play size={16} />}
                    生成此片段
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      </div>

      {newOpen && (
        <ModalMask className="ovl-mask dialog-ovl" role="dialog" aria-modal="true" aria-label="新建项目" onClose={() => setNewOpen(false)} onClick={() => setNewOpen(false)}>
          <div className="ovl-card dialog-card proj-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-mark info" aria-hidden="true"><Plus size={24} /></div>
            <b className="dialog-title">新建项目</b>
            <input
              className="proj-dialog-input"
              autoFocus
              placeholder="项目名称"
              aria-label="项目名称"
              value={newTitle}
              maxLength={80}
              onChange={(e) => setNewTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void submitNew(); }}
            />
            <div className="dialog-actions">
              <button className="cs-text" onClick={() => setNewOpen(false)}>取消</button>
              <button className="cs-primary" disabled={creating} onClick={() => void submitNew()}>
                {creating ? '创建中…' : '创建'}
              </button>
            </div>
          </div>
        </ModalMask>
      )}

      {renameOpen && (
        <ModalMask className="ovl-mask dialog-ovl" role="dialog" aria-modal="true" aria-label="重命名项目" onClose={() => setRenameOpen(false)} onClick={() => setRenameOpen(false)}>
          <div className="ovl-card dialog-card proj-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-mark info" aria-hidden="true"><Pencil size={24} /></div>
            <b className="dialog-title">重命名项目</b>
            <input
              className="proj-dialog-input"
              autoFocus
              placeholder="项目名称"
              aria-label="项目名称"
              value={renameTitle}
              maxLength={80}
              onChange={(e) => setRenameTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void submitRename(); }}
            />
            <div className="dialog-actions">
              <button className="cs-text" onClick={() => setRenameOpen(false)}>取消</button>
              <button className="cs-primary" disabled={!renameTitle.trim() || renameTitle.trim() === project.title} onClick={() => void submitRename()}>
                保存
              </button>
            </div>
          </div>
        </ModalMask>
      )}

      {deleteOpen && (
        <ModalMask className="ovl-mask dialog-ovl" role="dialog" aria-modal="true" aria-label="删除项目" onClose={() => setDeleteOpen(false)} onClick={() => setDeleteOpen(false)}>
          <div className="ovl-card dialog-card proj-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-mark error" aria-hidden="true"><TriangleAlert size={24} /></div>
            <b className="dialog-title">删除项目</b>
            <p className="dialog-msg">{`项目「${project.title}」将移入回收站。输入项目名称确认删除。`}</p>
            <input
              className="proj-dialog-input"
              autoFocus
              placeholder={project.title}
              aria-label="确认项目名称"
              value={deleteConfirm}
              onChange={(e) => setDeleteConfirm(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void submitDelete(); }}
            />
            <div className="dialog-actions">
              <button className="cs-text" onClick={() => setDeleteOpen(false)}>取消</button>
              <button
                className="cs-primary danger"
                disabled={deleteConfirm.trim() !== project.title}
                onClick={() => void submitDelete()}
              >
                确认删除
              </button>
            </div>
          </div>
        </ModalMask>
      )}

      {renderDictModal()}
      {renderExportModal()}

      {compareOpen && selected && (
        <CompareModal
          onClose={() => setCompareOpen(false)}
          text={selected.text}
          takes={compareTakes}
          loadAudio={async (takeId) => await readTakeAudio(takeId)}
        />
      )}
    </>
  );
}
