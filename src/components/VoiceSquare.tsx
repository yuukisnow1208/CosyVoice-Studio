import { useState } from 'react';
import { AudioWaveform, Mic, Search, X, Sparkles, Undo2, Upload } from 'lucide-react';
import { useStudio } from '../store';
import { CAT_LABELS, type Voice } from '../types';
import { VoiceCard } from './VoiceCard';
import { VoiceImportDialog } from './VoiceImportDialog';
import { HelpTip } from './HelpTip';
import { useShallow } from 'zustand/react/shallow';

/**
 * 声音广场 — the browse surface.
 *
 * Two things moved here from chrome that used to hide them:
 *  - the search field (it only ever filtered this page, so it now sits here)
 *  - "我的音色" (the old sidebar list) — clones and favourites belong next to
 *    the rest of the voices, not in a 248px rail nobody scrolls.
 */
export function VoiceSquare() {
  const { voices, hiddenVoices, restorePresets, search, setSearch, setView, showDialog } = useStudio(useShallow((s) => ({ voices: s.voices, hiddenVoices: s.hiddenVoices, restorePresets: s.restorePresets, search: s.search, setSearch: s.setSearch, setView: s.setView, showDialog: s.showDialog })));
  const [importOpen, setImportOpen] = useState(false);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const q = search.trim().toLowerCase();
  const filtered = q
    ? voices.filter((v) => v.name.toLowerCase().includes(q) || v.tags.join(' ').toLowerCase().includes(q))
    : voices;

  const mine = filtered.filter((v) => v.source === 'user' || v.favorite);
  const cats = ['hot', 'dialect', 'lang', 'emo'].filter((c) => filtered.some((v) => v.cat === c));
  const searching = q.length > 0;

  const exportVoice = async (v: Voice): Promise<void> => {
    if (exportingId === v.id) return;
    const bridge = window.studio?.voiceSharing;
    if (!bridge) {
      showDialog({ tone: 'warn', title: '仅桌面版可用', message: '音色分享需要在桌面应用中使用。' });
      return;
    }
    setExportingId(v.id);
    try {
      const r = await bridge.exportVoice(v.id);
      if (r.canceled) return;
      if (r.ok) {
        showDialog({ tone: 'ok', title: '分享包已导出', message: `已保存到：\n${r.path}` });
      } else {
        showDialog({ tone: 'error', title: '导出失败', message: r.message || '未知错误' });
      }
    } finally {
      setExportingId(null);
    }
  };

  return (
    <div className="cs-page">
      <div className="cs-page-head cs-square-head">
        <h1 className="cs-h1">
          让文字栩栩如「声」
          <HelpTip
            label="声音广场：查看说明"
            text="挑一个音色，在下方输入一句话就能合成。标有「我的音色」的是你收藏或自己克隆的。克隆新音色只要一段 3 秒以上的样本；自己克隆的音色可以用卡片上的分享按钮导出，也可以在这里导入别人分享的音色包。"
          />
        </h1>
        <div className="cs-square-tools">
          <div className="cs-searchbar">
            <Search size={20} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索音色名称或标签（方言、情绪、语种…）"
              aria-label="搜索音色"
            />
            {searching && (
              <button className="cs-iconbtn" onClick={() => setSearch('')} aria-label="清除搜索"><X size={18} /></button>
            )}
          </div>
          <button className="cs-tonal voice-share-open" onClick={() => setImportOpen(true)}>
            <Upload size={16} />导入音色
          </button>
        </div>
      </div>

      <div className="cs-banners">
        <button className="cs-banner cs-bn1" onClick={() => setView('synth')}>
          <span className="cs-bn-icon"><AudioWaveform size={26} /></span>
          <span className="cs-bn-txt"><b>开始合成</b><span>挑好音色，写下文字就能出声</span></span>
          <span className="cs-bn-art" aria-hidden="true"><i /><i /></span>
        </button>
        <button className="cs-banner cs-bn2" onClick={() => setView('clone')}>
          <span className="cs-bn-icon"><Mic size={26} /></span>
          <span className="cs-bn-txt"><b>声音克隆</b><span>3 秒样本，你的声音随身携带</span></span>
          <span className="cs-bn-art" aria-hidden="true"><i /><i /></span>
        </button>
      </div>

      <div className="cs-square-meta">
        <span>{filtered.length} 个音色</span>
        {hiddenVoices.length > 0 && (
          <button
            className="cs-more"
            onClick={() => void restorePresets()}
            title="移除的预设音色文件还在，点一下就能全部放回列表"
          >
            <Undo2 size={16} />恢复已移除的预设 · {hiddenVoices.length}
          </button>
        )}
      </div>

      {filtered.length === 0 && (
        <div className="empty-tip">
          没有匹配「{search}」的音色
          <button className="cs-text" style={{ marginLeft: 8 }} onClick={() => setSearch('')}>清除搜索</button>
        </div>
      )}

      {mine.length > 0 && (
        <section className="cs-sec">
          <div className="cs-sec-head">
            <h2>我的音色</h2>
            <span>克隆与收藏 · {mine.length} 个</span>
          </div>
          <div className="cs-grid">
            {mine.map((v) => <VoiceCard key={`mine-${v.id}`} voice={v} onExport={(x) => void exportVoice(x)} />)}
          </div>
        </section>
      )}

      {cats.map((cat) => (
        <section className="cs-sec" key={cat}>
          <div className="cs-sec-head">
            <h2>{CAT_LABELS[cat] || cat}</h2>
            <span>{filtered.filter((v) => v.cat === cat).length} 个</span>
          </div>
          <div className="cs-grid">
            {filtered.filter((v) => v.cat === cat).map((v) => <VoiceCard key={v.id} voice={v} />)}
          </div>
        </section>
      ))}

      {!searching && mine.length === 0 && (
        <div className="hist-empty" style={{ marginTop: 8 }}>
          <div className="hist-empty-art"><Sparkles size={32} /></div>
          <b>还没有自己的音色</b>
          <span>克隆一段 3 秒的人声，或者在卡片上点收藏，它就会出现在这里。</span>
          <button className="cs-primary" onClick={() => setView('clone')}>去克隆</button>
        </div>
      )}

      {importOpen && <VoiceImportDialog onClose={() => setImportOpen(false)} />}
    </div>
  );
}
