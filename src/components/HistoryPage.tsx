import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, Play, Pause, Download, Trash2, Repeat, History, X, FolderDown, FileText,
  CheckSquare, Square, ListChecks, ChevronDown,
} from 'lucide-react';
import { useStudio } from '../store';
import { CoverArt, coverTint } from '../art';
import { fmtDur, ago, clock, dayBucket, type DayBucket } from '../historyFormat';
import type { HistoryItem } from '../types';
import { HelpTip } from './HelpTip';
import { Collapse } from './Collapse';
import { Dropdown } from './Dropdown';

const GROUP_ORDER: DayBucket[] = ['今天', '昨天', '更早'];

type RangeKey = 'all' | 'today' | '7d' | '30d';
const RANGE_LABEL: Record<RangeKey, string> = {
  all: '全部时间',
  today: '今天',
  '7d': '近 7 天',
  '30d': '近 30 天',
};

function rangeStart(key: RangeKey): number {
  if (key === 'all') return 0;
  if (key === 'today') {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  return Date.now() - (key === '7d' ? 7 : 30) * 86_400_000;
}

type ExpKey = 'all' | 'pending' | 'done';
const EXP_LABEL: Record<ExpKey, string> = {
  all: '全部导出状态',
  pending: '未导出',
  done: '已导出',
};

export function HistoryPage() {
  const {
    history, removeHistory, clearHistory, setView, voices, selectVoice, setText,
    setEngine, setVolcParams, setAliParams, setMinimaxParams, setSynthMode, showDialog,
    histId, histPlaying, histProgress, histElapsed, histDuration, histError,
    toggleHistoryPlay, stopHistory, downloadHistory, exportHistory, exportFile, markExported,
  } = useStudio();
  const [q, setQ] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [voiceFilter, setVoiceFilter] = useState('all');
  const [chipFilter, setChipFilter] = useState('all');
  const [range, setRange] = useState<RangeKey>('all');
  const [expFilter, setExpFilter] = useState<ExpKey>('all');
  const [exporting, setExporting] = useState(false);
  // day buckets fold like the service-page panes; the set is remembered locally
  const [folded, setFolded] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem('cosy-hist-folded') || '[]')); }
    catch { return new Set(); }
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
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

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
  const exportIds = (): string[] =>
    selMode && sel.size > 0 ? [...sel] : filtered.map((h) => h.id);

  // Close the transcript menu on any click outside it (or on Escape).
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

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
    const since = rangeStart(range);
    return history.filter((h) => {
      if (since && h.createdAt < since) return false;
      if (voiceFilter !== 'all' && h.voiceId !== voiceFilter) return false;
      if (chipFilter !== 'all' && !h.chips.includes(chipFilter)) return false;
      if (expFilter === 'pending' && h.exportedAt) return false;
      if (expFilter === 'done' && !h.exportedAt) return false;
      if (!needle) return true;
      return (
        h.text.toLowerCase().includes(needle) ||
        h.voiceName.toLowerCase().includes(needle) ||
        h.chips.join(' ').toLowerCase().includes(needle)
      );
    });
  }, [history, q, voiceFilter, chipFilter, range, expFilter]);

  const exportedCount = useMemo(() => history.filter((h) => h.exportedAt).length, [history]);

  const groups = useMemo(() => {
    const map = new Map<DayBucket, HistoryItem[]>();
    filtered.forEach((h) => {
      const k = dayBucket(h.createdAt);
      const arr = map.get(k) || [];
      arr.push(h);
      map.set(k, arr);
    });
    return GROUP_ORDER.filter((k) => map.has(k)).map((k) => ({ key: k, items: map.get(k)! }));
  }, [filtered]);

  const totalSec = history.reduce((a, h) => a + (h.duration || 0), 0);

  const reuse = (h: HistoryItem) => {
    // VC sources are temporary uploads; only the converted result is stored.
    if (h.kind === 'vc') {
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
    if (voices.some((v) => v.id === h.voiceId)) selectVoice(h.voiceId);
    setSynthMode('tts');
    setText(h.text);
    setView('square');
  };

  const resetFilters = () => {
    setQ('');
    setVoiceFilter('all');
    setChipFilter('all');
    setRange('all');
    setExpFilter('all');
  };

  // Transcript side-car: CSV for spreadsheets (BOM so Excel detects UTF-8),
  // JSON for scripts that want the full record.
  const exportText = async (kind: 'csv' | 'json') => {
    setMenuOpen(false);
    const list = selMode && sel.size > 0
      ? history.filter((h) => sel.has(h.id))
      : filtered;
    if (list.length === 0) return;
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
        })),
      }, null, 2);
    }
    const ok = await exportFile(name, text, kind === 'csv' ? 'text/csv;charset=utf-8' : 'application/json');
    if (ok) markExported(list.map((h) => h.id));
    setNote(ok ? `已导出 ${list.length} 条为 ${kind.toUpperCase()}` : '已取消导出');
  };

  return (
    <div className="hist-wrap">
      <div className="hist-head">
        <div>
          <h1 className="cs-h1">
            合成历史
            <HelpTip
              label="合成历史：查看说明"
              text="音频保存在本机用户目录，可随时重播或导出（TXT / JSON / CSV）。上方筛选可按音色、指令、时间和导出状态（用来找出还没备份的记录）组合使用。"
            />
          </h1>
          <p className="hist-sub">
            共 {history.length} 条 · 累计 {fmtDur(totalSec)}
            {history.length > exportedCount && <> · <b className="hist-sub-filter">未导出 {history.length - exportedCount} 条</b></>}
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

          <Dropdown
            value={range}
            ariaLabel="按时间筛选"
            onChange={(v) => setRange(v as RangeKey)}
            options={(Object.keys(RANGE_LABEL) as RangeKey[]).map((k) => ({ value: k, label: RANGE_LABEL[k] }))}
          />

          {history.length > 0 && (
            <Dropdown
              value={expFilter}
              ariaLabel="按导出状态筛选"
              onChange={(v) => setExpFilter(v as ExpKey)}
              options={(Object.keys(EXP_LABEL) as ExpKey[]).map((k) => ({
                value: k,
                label: k === 'pending' ? `未导出（${history.length - exportedCount}）` : k === 'done' ? `已导出（${exportedCount}）` : EXP_LABEL[k],
              }))}
            />
          )}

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
              disabled={exporting || (selMode ? sel.size === 0 : filtered.length === 0)}
              onClick={async () => {
                setExporting(true);
                setNote('');
                const r = await exportHistory(exportIds());
                setExporting(false);
                if (r.canceled) { setNote('已取消导出'); return; }
                setNote(r.failed
                  ? `已导出 ${r.ok} 条，${r.failed} 条音频缺失`
                  : `已导出 ${r.ok} 条 WAV`);
              }}>
              <FolderDown size={14} />
              {exporting ? '导出中…' : `导出 ${selMode ? sel.size : filtered.length} 条`}
            </button>
          )}

          {history.length > 0 && (
            <div className="hist-export-wrap" ref={menuRef}>
              <button className="cs-ghost sm" disabled={filtered.length === 0}
                aria-haspopup="menu" aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}>
                <FileText size={14} />
                导出文本
              </button>
              {menuOpen && (
                <div className="hist-menu" role="menu">
                  <button role="menuitem" onClick={() => void exportText('csv')}>CSV · 表格（Excel 可直接打开）</button>
                  <button role="menuitem" onClick={() => void exportText('json')}>JSON · 含音色/指令/时长</button>
                </div>
              )}
            </div>
          )}

          {history.length > 0 && (
            confirmClear ? (
              <div className="hist-confirm">
                <span>清空全部 {history.length} 条？</span>
                <button className="hist-confirm-yes" onClick={() => { clearHistory(); setConfirmClear(false); setNote(''); }}>清空</button>
                <button className="hist-confirm-no" onClick={() => setConfirmClear(false)}>取消</button>
              </div>
            ) : (
              <button className="cs-text" onClick={() => setConfirmClear(true)}>清空历史</button>
            )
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
          {(q || voiceFilter !== 'all' || chipFilter !== 'all' || range !== 'all' || expFilter !== 'all') && (
            <button className="cs-text" style={{ marginLeft: 8 }} onClick={resetFilters}>重置筛选</button>
          )}
        </div>
      )}

      {groups.map((g) => (
        <section className="hist-group" key={g.key}>
          <div
            className="hist-group-head"
            role="button"
            aria-expanded={!folded.has(g.key)}
            onClick={() => toggleFold(g.key)}
          >
            <b>{g.key}</b>
            <span>{g.items.length} 条</span>
            <button
              className={`fold-btn ${folded.has(g.key) ? '' : 'open'}`}
              aria-label={folded.has(g.key) ? `展开 ${g.key}` : `折叠 ${g.key}`}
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

                  <div className="hist-main" onClick={() => void toggleHistoryPlay(h.id)}>
                    <div className="hist-text" title={h.text}>{h.text}</div>
                    <div className="hist-meta">
                      {h.kind === 'vc' && <span className="hist-kind">语音转换</span>}
                      <span className="hist-voice">{h.voiceName}</span>
                      {h.kind === 'vc' && h.sourceName && (
                        <span className="hist-source" title={h.sourceName}>{h.sourceName}</span>
                      )}
                      <span>{fmtDur(h.duration)}</span>
                      {h.kind === 'vc' && h.segments ? <span>{h.segments} 段</span> : null}
                      {h.chips.length > 0 && <span className="hist-chips">{h.chips.join(' · ')}</span>}
                      {h.exportedAt && (
                        <span className="hist-exported" title={`已导出 · ${clock(h.exportedAt)}`}>已导出</span>
                      )}
                      <span>{clock(h.createdAt)} · {ago(h.createdAt)}</span>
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
                      onClick={() => reuse(h)}
                    ><Repeat size={15} /></button>
                    <button className="cs-iconbtn" aria-label="下载 WAV" title="下载 WAV"
                      onClick={() => void downloadHistory(h.id)}><Download size={15} /></button>
                    <button className="cs-iconbtn" aria-label="删除" title="删除"
                      onClick={() => removeHistory(h.id)}><Trash2 size={15} /></button>
                  </div>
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
    </div>
  );
}
