import { X, Play, Pause, Download, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useStudio } from '../store';
import { CoverArt, coverTint } from '../art';
import { fmtDur, fmtDateTime } from '../historyFormat';
import { ClearHistoryDialog } from './ClearHistoryDialog';
import { useShallow } from 'zustand/react/shallow';

export function HistoryDrawer() {
  const {
    historyOpen, setHistoryOpen, history, removeHistory,
    histId, histPlaying, histProgress, histError,
    toggleHistoryPlay, downloadHistory, stopHistory,
  } = useStudio(useShallow((s) => ({ historyOpen: s.historyOpen, setHistoryOpen: s.setHistoryOpen, history: s.history, removeHistory: s.removeHistory, histId: s.histId, histPlaying: s.histPlaying, histProgress: s.histProgress, histError: s.histError, toggleHistoryPlay: s.toggleHistoryPlay, downloadHistory: s.downloadHistory, stopHistory: s.stopHistory })));
  const [clearOpen, setClearOpen] = useState(false);

  // leaving the drawer keeps playback going, but drop the error banner state
  useEffect(() => {
    if (!historyOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setHistoryOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [historyOpen, setHistoryOpen]);

  if (!historyOpen) return null;

  return (
    <>
      <div className="cs-scrim" onClick={() => setHistoryOpen(false)} />
      <aside className={`cs-drawer ${historyOpen ? 'open' : ''}`} aria-label="合成历史">
        <div className="cs-drawer-head">
          <b>合成历史</b>
          <button className="cs-iconbtn" onClick={() => setHistoryOpen(false)} aria-label="关闭"><X size={16} /></button>
        </div>
        <div className="cs-drawer-list">
          {history.length === 0 && <div className="empty-tip">还没有合成记录</div>}
          {history.map((h) => {
            const active = histId === h.id;
            const playing = active && histPlaying;
            return (
              <div key={h.id} className={`cs-hitem ${active ? 'active' : ''}`} role="button" tabIndex={0}
                onClick={() => void toggleHistoryPlay(h.id)}>
                <span className="cs-hcover" style={coverTint(h.hue)}>
                  <CoverArt name={h.voiceName} hue={h.hue} kind={h.art} />
                  {active && <i className="cs-hprog" style={{ height: `${Math.round(histProgress * 100)}%` }} />}
                </span>
                <span className="cs-hmeta">
                  <b>{h.text}</b>
                  <span>
                    {h.kind === 'vc' && <em className="hist-kind">语音转换</em>}
                    {h.voiceName} · {fmtDur(h.duration)} · {fmtDateTime(h.createdAt)}
                  </span>
                </span>
                <button className="cs-iconbtn" aria-label={playing ? '暂停' : '重播'}
                  onClick={(e) => { e.stopPropagation(); void toggleHistoryPlay(h.id); }}>
                  {playing ? <Pause size={13} /> : <Play size={13} />}
                </button>
                <button className="cs-iconbtn" aria-label="下载 WAV"
                  onClick={(e) => { e.stopPropagation(); void downloadHistory(h.id); }}><Download size={13} /></button>
                <button className="cs-iconbtn" aria-label="删除"
                  onClick={(e) => { e.stopPropagation(); removeHistory(h.id); }}><Trash2 size={13} /></button>
              </div>
            );
          })}
        </div>
        {histError && <div className="cs-hist-err">{histError}</div>}
        <div className="cs-drawer-foot">
          {histId && (
            <button className="cs-drawer-clear" onClick={stopHistory}>停止播放</button>
          )}
          {history.length > 0 && (
            <button className="cs-drawer-clear danger" aria-haspopup="dialog" onClick={() => setClearOpen(true)}>清空历史</button>
          )}
        </div>
      </aside>
      {clearOpen && <ClearHistoryDialog onClose={() => setClearOpen(false)} />}
    </>
  );
}
