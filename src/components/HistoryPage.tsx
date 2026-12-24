import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Search, Play, Pause, Download, Trash2, Repeat, History, X, FolderDown, FileText,
  CheckSquare, Square, ListChecks, ChevronDown,
} from 'lucide-react';
import { useStudio } from '../store';
import { CoverArt, coverTint } from '../art';
import { fmtDur, clock, dayKey, dayTitle, fmtDateTime } from '../historyFormat';
import { LOCAL_ENGINE_LABELS } from '../types';
import type { HistoryItem } from '../types';
import { CLOUD_PROVIDERS, LOCAL_PROVIDER_IDS } from '../providers';
import { cloudEngineShort } from '../cloud/engines';
import { HelpTip } from './HelpTip';
import { Collapse } from './Collapse';
import { Dropdown } from './Dropdown';
import { DateFilter } from './DateFilter';
import { ClearHistoryDialog } from './ClearHistoryDialog';
import { ModalMask } from './ModalMask';
import { useShallow } from 'zustand/react/shallow';

const CLOUD_ENGINES = new Set(['volc', 'ali', 'minimax']);

function modelKeyOf(h: HistoryItem): string {
  return h.engine && CLOUD_ENGINES.has(h.engine)
    ? `cloud:${h.engine}`
    : `local:${h.localEngine || 'cosyvoice'}`;
}

function modelLabelOf(key: string): string {
  const [scope, id] = key.split(':');
  if (scope === 'cloud') {
    return CLOUD_PROVIDERS.find((p) => p.id === id)?.name || id;
  }
  return LOCAL_ENGINE_LABELS[id] || id;
}

export function HistoryPage() {
  const {
    history, removeHistory, setView, voices, selectVoice, setText,
    setEngine, setVolcParams, setAliParams, setMinimaxParams, setSynthMode, showDialog,
    localEngine, setLocalEngine,
    histId, histPlaying, histProgress, histElapsed, histDuration, histError,
    toggleHistoryPlay, stopHistory, downloadHistory, exportHistory, exportFile,
  } = useStudio(useShallow((s) => ({ history: s.history, removeHistory: s.removeHistory, setView: s.setView, voices: s.voices, selectVoice: s.selectVoice, setText: s.setText, setEngine: s.setEngine, setVolcParams: s.setVolcParams, setAliParams: s.setAliParams, setMinimaxParams: s.setMinimaxParams, setSynthMode: s.setSynthMode, showDialog: s.showDialog, localEngine: s.localEngine, setLocalEngine: s.setLocalEngine, histId: s.histId, histPlaying: s.histPlaying, histProgress: s.histProgress, histElapsed: s.histElapsed, histDuration: s.histDuration, histError: s.histError, toggleHistoryPlay: s.toggleHistoryPlay, stopHistory: s.stopHistory, downloadHistory: s.downloadHistory, exportHistory: s.exportHistory, exportFile: s.exportFile })));
  const [q, setQ] = useState('');
  const [clearOpen, setClearOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState('all');
  const [voiceFilter, setVoiceFilter] = useState('all');
  const [chipFilter, setChipFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  // date groups fold like the service-page panes; the set is remembered locally
  const [folded, setFolded] = useState<Set<string>>(() => {
    try {
      const keys = JSON.parse(localStorage.getItem('cosy-hist-folded') || '[]');
      return new Set(Array.isArray(keys) ? keys.filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k))) : []);
    } catch { return new Set(); }
  });
  const toggleFold = (key: string) => {
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      localStorage.setItem('cosy-hist-folded', JSON.stringify([...next]));
      return next;
    });
  };
  const [note, setNote] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [textFormat, setTextFormat] = useState<'csv' | 'json'>('csv');
  const [rowMenu, setRowMenu] = useState<{ id: string; left: number; top: number } | null>(null);
  const rowMenuRef = useRef<HTMLDivElement | null>(null);

  // ---- multi-select mode -----------------------------------------------------
  // Batch export used to be all-or-nothing for the current filter. Selection
  // mode lets the user check individual rows (e.g. one day, one voice after
  // filtering) and export just those.
  const [selMode, setSelMode] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const toggleSel = (id: string) => {
    setSel((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const exitSelMode = () => { setSelMode(false); setSel(new Set()); };

  // Close the per-row transcript menu on outside click, Escape or page scroll.
  useEffect(() => {
    if (!rowMenu) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (rowMenuRef.current?.contains(t as Node)) return;
      if (t?.closest?.(`[data-row-export="${rowMenu.id}"]`)) return;
      setRowMenu(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setRowMenu(null); };
    const onScroll = () => setRowMenu(null);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [rowMenu]);

  useEffect(() => {
    if (!exportOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !exporting) setExportOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [exportOpen, exporting]);

  const modelOptions = useMemo(() => {
    const counts = new Map<string, number>();
    history.forEach((h) => {
      const key = modelKeyOf(h);
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    const order = [
      ...LOCAL_PROVIDER_IDS.map((id) => `local:${id}`),
      ...CLOUD_PROVIDERS.map((p) => `cloud:${p.id}`),
    ];
    const out: [string, { label: string; count: number }][] = [];
    order.forEach((key) => {
      const count = counts.get(key);
      if (count) {
        out.push([key, { label: modelLabelOf(key), count }]);
        counts.delete(key);
      }
    });
    counts.forEach((count, key) => out.push([key, { label: modelLabelOf(key), count }]));
    return out;
  }, [history]);

  const kindCounts = useMemo(() => {
    let tts = 0;
    let vc = 0;
    history.forEach((h) => { if (h.kind === 'vc') vc += 1; else tts += 1; });
    return { tts, vc };
  }, [history]);

  // Voices that actually appear in the history, most used first.
  const voiceOptions = useMemo(() => {
    const map = new Map<string, { name: string; count: number }>();
    history.forEach((h) => {
      const cur = map.get(h.voiceId) || { name: h.voiceName, count: 0 };
      cur.count += 1;
      map.set(h.voiceId, cur);
    });
    return [...map.entries()].sort((a, b) => b[1].count - a[1].count);
  }, [history]);

  // Instruction chips are free text, so the list is derived from what exists.
  const chipOptions = useMemo(() => {
    const map = new Map<string, number>();
    history.forEach((h) => h.chips.forEach((c) => map.set(c, (map.get(c) || 0) + 1)));
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [history]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const days = dateFilter.length ? new Set(dateFilter) : null;
    return [...history].sort((a, b) => b.createdAt - a.createdAt).filter((h) => {
      if (days && !days.has(dayKey(h.createdAt))) return false;
      if (modelFilter !== 'all' && modelKeyOf(h) !== modelFilter) return false;
      if (kindFilter !== 'all' && (h.kind === 'vc' ? 'vc' : 'tts') !== kindFilter) return false;
      if (voiceFilter !== 'all' && h.voiceId !== voiceFilter) return false;
      if (chipFilter !== 'all' && !h.chips.includes(chipFilter)) return false;
      if (!needle) return true;
      return (
        h.text.toLowerCase().includes(needle) ||
        h.voiceName.toLowerCase().includes(needle) ||
        h.chips.join(' ').toLowerCase().includes(needle)
      );
    });
  }, [history, q, modelFilter, kindFilter, voiceFilter, chipFilter, dateFilter]);

  const scopeItems = useMemo(
    () => (selMode && sel.size > 0 ? history.filter((h) => sel.has(h.id)) : filtered),
    [selMode, sel, history, filtered],
  );

  const openRowMenu = (id: string, btn: HTMLElement) => {
    if (rowMenu?.id === id) { setRowMenu(null); return; }
    const r = btn.getBoundingClientRect();
    const w = 264, h = 92, m = 12;
    const left = Math.max(m, Math.min(r.right - w, window.innerWidth - w - m));
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - m) top = Math.max(m, r.top - h - 6);
    setRowMenu({ id, left, top });
  };

  const groups = useMemo(() => {
    const map = new Map<string, HistoryItem[]>();
    filtered.forEach((h) => {
      const k = dayKey(h.createdAt);
      const arr = map.get(k) || [];
      arr.push(h);
      map.set(k, arr);
    });
    return [...map.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, items]) => ({ key, title: dayTitle(key), items }));
  }, [filtered]);

  const totalSec = history.reduce((a, h) => a + (h.duration || 0), 0);

  const reuse = async (h: HistoryItem) => {
    const switchLocal = async (target: typeof localEngine): Promise<boolean> => {
      if (localEngine === target) return true;
      const ok = await setLocalEngine(target);
      if (!ok) {
        showDialog({
          tone: 'warn',
          title: `无法切换到 ${LOCAL_ENGINE_LABELS[target]}`,
          message: useStudio.getState().localEngineError || '请先在 设置 → 下载管理 安装该引擎并完成运行环境配置。',
        });
      }
      return ok;
    };
    // VC sources are temporary uploads; only the converted result is stored.
    if (h.kind === 'vc') {
      if (!(await switchLocal('cosyvoice'))) return;
      if (voices.some((v) => v.id === h.voiceId)) selectVoice(h.voiceId);
      setSynthMode('vc');
      setView('synth');
      showDialog({
        tone: 'warn',
        title: '源语音没有保留',
        message: `「${h.sourceName || '上次的源语音'}」只在转换时临时保存。回到「语音转语音」后重新添加同一段语音，目标音色已经替你选好。`,
      });
      return;
    }
    // Cloud rows store "<engine>:<voiceId>" and no local voice exists for them,
    // so restore the engine + that engine's voice instead of a square-page pick.
    if (h.engine === 'volc' || h.engine === 'ali' || h.engine === 'minimax') {
      setSynthMode('tts');
      setEngine(h.engine);
      const colon = h.voiceId.indexOf(':');
      const voiceId = colon >= 0 ? h.voiceId.slice(colon + 1) : '';
      if (voiceId) {
        if (h.engine === 'volc') setVolcParams({ voiceId });
        else if (h.engine === 'ali') setAliParams({ voice: voiceId });
        else setMinimaxParams({ voiceId });
      }
      setText(h.text);
      setView('synth');
      return;
    }
    const target = h.localEngine || 'cosyvoice';
    if (!(await switchLocal(target))) return;
    if (voices.some((v) => v.id === h.voiceId)) selectVoice(h.voiceId);
    setSynthMode('tts');
    setText(h.text);
    setView('square');
  };

  const resetFilters = () => {
    setQ('');
    setModelFilter('all');
    setKindFilter('all');
    setVoiceFilter('all');
    setChipFilter('all');
    setDateFilter([]);
  };

  // Transcript side-car: CSV for spreadsheets (BOM so Excel detects UTF-8),
  // JSON for scripts that want the full record.
  const buildTranscript = (list: HistoryItem[], kind: 'csv' | 'json') => {
    const pad = (n: number) => String(n).padStart(2, '0');
    const d = new Date();
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    const iso = (ts: number) => new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
    const wavName = (h: HistoryItem) => {
      const t = new Date(h.createdAt);
      const s = `${t.getFullYear()}${pad(t.getMonth() + 1)}${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}`;
      return `cosyvoice_${h.voiceId || 'voice'}_${s}.wav`;
    };

    let name: string;
    let text: string;
    if (kind === 'csv') {
      const cell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
      const rows = [
        ['时间', '音色', '文本', '指令', '时长(秒)', '音频文件', 'ID', '类型', '源文件'].join(','),
        ...list.map((h) => [
          cell(iso(h.createdAt)),
          cell(h.voiceName),
          cell(h.text),
          cell(h.chips.join(' ')),
          h.duration || 0,
          cell(wavName(h)),
          cell(h.id),
          cell(h.kind === 'vc' ? '语音转换' : '文字合成'),
          cell(h.sourceName || ''),
        ].join(',')),
      ];
      name = `cosyvoice_history_${stamp}.csv`;
      text = `\ufeff${rows.join('\r\n')}\r\n`;
    } else {
      name = `cosyvoice_history_${stamp}.json`;
      text = JSON.stringify({
        exportedAt: new Date().toISOString(),
        count: list.length,
        items: list.map((h) => ({
          id: h.id,
          text: h.text,
          voiceId: h.voiceId,
          voiceName: h.voiceName,
          chips: h.chips,
          duration: h.duration || 0,
          createdAt: new Date(h.createdAt).toISOString(),
          audio: wavName(h),
          kind: h.kind || 'tts',
          sourceName: h.sourceName,
          segments: h.segments,
          ...(h.timeline?.length ? { timeline: h.timeline } : {}),
        })),
      }, null, 2);
    }
    const mime = kind === 'csv' ? 'text/csv;charset=utf-8' : 'application/json';
    return { name, text, mime };
  };

  const saveTranscript = async (list: HistoryItem[], kind: 'csv' | 'json'): Promise<boolean> => {
    const { name, text, mime } = buildTranscript(list, kind);
    return exportFile(name, text, mime);
  };

  const exportRowText = async (h: HistoryItem, kind: 'csv' | 'json') => {
    setRowMenu(null);
    setNote('');
    const ok = await saveTranscript([h], kind);
    setNote(ok ? `已导出 1 条为 ${kind.toUpperCase()}` : '已取消导出');
  };

  const runExport = async (mode: 'audio' | 'text' | 'all') => {
    const list = scopeItems;
    if (list.length === 0 || exporting) return;
    setExportOpen(false);
    setExporting(true);
    setNote('');
    const fmt = textFormat.toUpperCase();
    let audioNote = '';
    if (mode === 'audio' || mode === 'all') {
      const r = await exportHistory(list.map((h) => h.id));
      if (r.canceled) { setExporting(false); setNote('已取消导出'); return; }
      audioNote = r.failed ? `已导出 ${r.ok} 条，${r.failed} 条音频缺失` : `已导出 ${r.ok} 条 WAV`;
      if (mode === 'audio') { setExporting(false); setNote(audioNote); return; }
    }
    const ok = await saveTranscript(list, textFormat);
    setExporting(false);
    if (mode === 'all') {
      setNote(`${audioNote}，${ok ? `文本已导出为 ${fmt}` : '已取消文本导出'}`);
    } else {
      setNote(ok ? `已导出 ${list.length} 条为 ${fmt}` : '已取消导出');
    }
  };

  return (
    <div className="hist-wrap">
      <div className="hist-head">
        <div>
          <h1 className="cs-h1">
            合成历史
            <HelpTip
              label="合成历史：查看说明"
              text="音频保存在本机用户目录，可随时重播或导出（CSV / JSON）。上方筛选可按模型、类型、音色、指令、具体日期（支持多选）组合使用；记录按日历日期分组，每天折叠状态单独记忆。"
            />
          </h1>
          <p className="hist-sub">
            共 {history.length} 条 · 累计 {fmtDur(totalSec)}
            {filtered.length !== history.length && <> · <b className="hist-sub-filter">当前筛选 {filtered.length} 条</b></>}
          </p>
        </div>
        <div className="hist-head-actions">
          <div className="hist-search">
            <Search size={14} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索文本 / 音色 / 指令" />
            {q && <button className="cs-iconbtn" aria-label="清除搜索" onClick={() => setQ('')}><X size={13} /></button>}
          </div>

          <Dropdown
            value={modelFilter}
            ariaLabel="按模型筛选"
            onChange={setModelFilter}
            options={[
              { value: 'all', label: `全部模型（${history.length}）` },
              ...modelOptions.map(([id, m]) => ({ value: id, label: `${m.label}（${m.count}）` })),
            ]}
          />

          <Dropdown
            value={kindFilter}
            ariaLabel="按类型筛选"
            onChange={setKindFilter}
            options={[
              { value: 'all', label: `全部类型（${history.length}）` },
              { value: 'tts', label: `文字合成（${kindCounts.tts}）` },
              { value: 'vc', label: `语音转换（${kindCounts.vc}）` },
            ]}
          />

          <Dropdown
            value={voiceFilter}
            ariaLabel="按音色筛选"
            onChange={setVoiceFilter}
            options={[
              { value: 'all', label: `全部音色（${history.length}）` },
              ...voiceOptions.map(([id, v]) => ({ value: id, label: `${v.name}（${v.count}）` })),
            ]}
          />

          {chipOptions.length > 1 && (
            <Dropdown
              value={chipFilter}
              ariaLabel="按指令筛选"
              onChange={setChipFilter}
              options={[
                { value: 'all', label: '全部指令' },
                ...chipOptions.map(([c, n]) => ({ value: c, label: `${c}（${n}）` })),
              ]}
            />
          )}

          <DateFilter value={dateFilter} onChange={setDateFilter} />

          {history.length > 0 && (
            <button
              className={`cs-ghost sm hist-export ${selMode ? 'sel-on' : ''}`}
              onClick={() => (selMode ? exitSelMode() : setSelMode(true))}
              aria-pressed={selMode}
            >
              <ListChecks size={14} />
              {selMode ? '退出多选' : '多选'}
            </button>
          )}

          {history.length > 0 && (
            <button className="cs-tonal sm hist-export"
              disabled={exporting || scopeItems.length === 0}
              aria-haspopup="dialog" aria-expanded={exportOpen}
              onClick={() => { setRowMenu(null); setExportOpen(true); }}>
              <FolderDown size={14} />
              {exporting ? '导出中…' : `导出 ${scopeItems.length} 条`}
            </button>
          )}

          {history.length > 0 && (
            <button
              className="cs-text"
              aria-haspopup="dialog"
              onClick={() => { setNote(''); setClearOpen(true); }}
            >清空历史</button>
          )}
        </div>
      </div>

      {note && (
        <div className="hist-note">
          <span>{note}</span>
          <button className="cs-iconbtn" aria-label="关闭提示" onClick={() => setNote('')}>
            <X size={14} />
          </button>
        </div>
      )}

      {selMode && history.length > 0 && (
        <div className="hist-selbar">
          <b>已选 {sel.size} 条</b>
          <span>/ 当前筛选 {filtered.length} 条</span>
          <button className="cs-text sm"
            onClick={() => setSel(new Set(filtered.map((h) => h.id)))}>
            全选筛选结果
          </button>
          <button className="cs-text sm" onClick={() => setSel(new Set())}>清除选择</button>
        </div>
      )}

      {histError && <div className="cs-hist-err">{histError}</div>}

      {history.length === 0 && (
        <div className="hist-empty">
          <div className="hist-empty-art"><History size={34} /></div>
          <b>还没有合成记录</b>
          <span>在声音广场选一个音色，输入一句话，合成的结果会出现在这里。</span>
          <button className="cs-primary" onClick={() => setView('square')}>去合成</button>
        </div>
      )}

      {history.length > 0 && filtered.length === 0 && (
        <div className="empty-tip">
          {q ? `没有匹配「${q}」的记录` : '当前筛选条件下没有记录'}
          {(q || modelFilter !== 'all' || kindFilter !== 'all' || voiceFilter !== 'all' || chipFilter !== 'all' || dateFilter.length > 0) && (
            <button className="cs-text" style={{ marginLeft: 8 }} onClick={resetFilters}>重置筛选</button>
          )}
        </div>
      )}

      {groups.map((g) => (
        <section className="hist-group" key={g.key}>
          <div
            className="hist-group-head"
            role="button"
            tabIndex={0}
            aria-expanded={!folded.has(g.key)}
            onClick={() => toggleFold(g.key)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggleFold(g.key);
              }
            }}
          >
            <b>{g.title}</b>
            <span>{g.items.length} 条</span>
            <button
              className={`fold-btn ${folded.has(g.key) ? '' : 'open'}`}
              aria-label={folded.has(g.key) ? `展开 ${g.title}` : `折叠 ${g.title}`}
              onClick={(e) => { e.stopPropagation(); toggleFold(g.key); }}
            >
              <ChevronDown size={16} />
            </button>
          </div>
          <Collapse open={!folded.has(g.key)}>
            <div className="hist-list">
            {g.items.map((h) => {
              const active = histId === h.id;
              const playing = active && histPlaying;
              const pct = active ? Math.round(histProgress * 100) : 0;
              return (
                <div key={h.id} className={`hist-row ${active ? 'active' : ''}`}>
                  {selMode && (
                    <button
                      className="hist-check"
                      role="checkbox"
                      aria-checked={sel.has(h.id)}
                      aria-label={sel.has(h.id) ? '取消选择' : '选择此记录'}
                      onClick={() => toggleSel(h.id)}
                    >
                      {sel.has(h.id) ? <CheckSquare size={18} /> : <Square size={18} />}
                    </button>
                  )}
                  <button className="hist-cover" style={coverTint(h.hue)} aria-label={playing ? '暂停' : '播放'}
                    onClick={() => void toggleHistoryPlay(h.id)}>
                    <CoverArt name={h.voiceName} hue={h.hue} kind={h.art} />
                    <span className="hist-cover-btn">
                      {playing ? <Pause size={15} /> : <Play size={15} />}
                    </span>
                  </button>

                  <div className="hist-main">
                    <div className="hist-text" title={h.text}>{h.text}</div>
                    <div className="hist-meta">
                      {h.kind === 'vc' && <span className="hist-kind">语音转换</span>}
                      {h.kind !== 'vc' && (
                        <span className="hist-engine">
                          {h.engine === 'volc' || h.engine === 'ali' || h.engine === 'minimax'
                            ? cloudEngineShort(h.engine)
                            : LOCAL_ENGINE_LABELS[h.localEngine || 'cosyvoice']}
                        </span>
                      )}
                      <span className="hist-voice">{h.voiceName}</span>
                      {h.kind === 'vc' && h.sourceName && (
                        <span className="hist-source" title={h.sourceName}>{h.sourceName}</span>
                      )}
                      <span>{fmtDur(h.duration)}</span>
                      {h.kind === 'vc' && h.segments ? <span>{h.segments} 段</span> : null}
                      {h.chips.length > 0 && <span className="hist-chips">{h.chips.join(' · ')}</span>}
                      <span title={fmtDateTime(h.createdAt)}>{clock(h.createdAt)}</span>
                    </div>
                    {active && (
                      <div className="hist-player">
                        <div className="hist-bar"><i style={{ width: `${pct}%` }} /></div>
                        <span className="hist-time">
                          {fmtDur(histElapsed)} / {fmtDur(histDuration || h.duration)}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="hist-actions">
                    <button
                      className="cs-iconbtn"
                      aria-label={h.kind === 'vc' ? '回到语音转语音' : '用同样内容再合成一次'}
                      title={h.kind === 'vc' ? '回到语音转语音（源语音需重新添加）' : '用同样内容再合成'}
                      onClick={() => void reuse(h)}
                    ><Repeat size={15} /></button>
                    <button className="cs-iconbtn"
                      aria-label="导出文本" title="导出文本"
                      data-row-export={h.id}
                      aria-haspopup="menu" aria-expanded={rowMenu?.id === h.id}
                      onClick={(e) => openRowMenu(h.id, e.currentTarget)}><FileText size={15} /></button>
                    <button className="cs-iconbtn" aria-label="下载 WAV" title="下载 WAV"
                      onClick={() => void downloadHistory(h.id)}><Download size={15} /></button>
                    <button className="cs-iconbtn" aria-label="删除" title="删除"
                      onClick={() => removeHistory(h.id)}><Trash2 size={15} /></button>
                  </div>
                  {rowMenu?.id === h.id && createPortal(
                    <div
                      ref={rowMenuRef}
                      className="hist-menu hist-row-menu"
                      role="menu"
                      aria-label="选择导出文本格式"
                      style={{ position: 'fixed', left: rowMenu.left, top: rowMenu.top }}
                    >
                      <button role="menuitem" onClick={() => void exportRowText(h, 'csv')}>CSV · 表格（Excel 可直接打开）</button>
                      <button role="menuitem" onClick={() => void exportRowText(h, 'json')}>JSON · 含音色/指令/时长</button>
                    </div>,
                    document.getElementById('app') ?? document.body,
                  )}
                </div>
              );
            })}
            </div>
          </Collapse>
        </section>
      ))}

      {histId && (
        <button className="hist-stop" onClick={stopHistory}>停止播放</button>
      )}

      {clearOpen && <ClearHistoryDialog onClose={() => setClearOpen(false)} />}

      {exportOpen && (
        <ModalMask
          className="ovl-mask dialog-ovl"
          role="dialog"
          aria-modal="true"
          aria-label="导出合成历史"
          onClose={() => { if (!exporting) setExportOpen(false); }}
          onClick={() => { if (!exporting) setExportOpen(false); }}
        >
          <div className="ovl-card dialog-card hist-export-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-mark info" aria-hidden="true"><FolderDown size={24} /></div>
            <b className="dialog-title">导出合成历史</b>
            <p className="dialog-msg">{`将导出 ${scopeItems.length} 条记录，请选择导出内容。`}</p>
            <div className="hist-format-row">
              <span>文本格式</span>
              <div className="hist-format-btns" role="radiogroup" aria-label="文本格式">
                {(['csv', 'json'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    role="radio"
                    aria-checked={textFormat === f}
                    className={textFormat === f ? 'on' : ''}
                    onClick={() => setTextFormat(f)}
                  >{f.toUpperCase()}</button>
                ))}
              </div>
            </div>
            <div className="close-prompt-opts hist-export-opts">
              <button type="button" className="close-prompt-opt" autoFocus onClick={() => void runExport('audio')}>
                <span className="set-mode-icon"><Download size={20} /></span>
                <span className="set-mode-txt">
                  <b>导出语音</b>
                  <span>{`仅导出 ${scopeItems.length} 条 WAV 音频`}</span>
                </span>
              </button>
              <button type="button" className="close-prompt-opt" onClick={() => void runExport('text')}>
                <span className="set-mode-icon"><FileText size={20} /></span>
                <span className="set-mode-txt">
                  <b>导出文本</b>
                  <span>{`仅导出 ${scopeItems.length} 条文字记录（${textFormat.toUpperCase()}）`}</span>
                </span>
              </button>
              <button type="button" className="close-prompt-opt" onClick={() => void runExport('all')}>
                <span className="set-mode-icon"><FolderDown size={20} /></span>
                <span className="set-mode-txt">
                  <b>全部导出</b>
                  <span>{`同时导出 ${scopeItems.length} 条 WAV 音频和 ${textFormat.toUpperCase()} 文本`}</span>
                </span>
              </button>
            </div>
            <div className="dialog-actions">
              <button type="button" className="cs-text" disabled={exporting} onClick={() => setExportOpen(false)}>取消</button>
            </div>
          </div>
        </ModalMask>
      )}
    </div>
  );
}
