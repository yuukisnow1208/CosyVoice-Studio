import { useState } from 'react';
import { AudioWaveform, FolderPlus, Mic, Search, X, Sparkles, Undo2, Upload } from 'lucide-react';
import { useStudio } from '../store';
import { CAT_LABELS, type Voice } from '../types';
import { VoiceCard } from './VoiceCard';
import { VoiceImportDialog } from './VoiceImportDialog';
import { HelpTip } from './HelpTip';
import {
  VoiceCollectionModal, loadCollections, saveCollections, type VoiceCollection,
} from './VoiceCollectionModal';
import { useShallow } from 'zustand/react/shallow';

const TAG_LIMIT = 18;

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
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [showAllTags, setShowAllTags] = useState(false);
  const [collections, setCollections] = useState<VoiceCollection[]>(() => loadCollections());
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(null);
  const [collectionsOpen, setCollectionsOpen] = useState(false);

  const updateCollections = (next: VoiceCollection[]): void => {
    setCollections(next);
    saveCollections(next);
    setActiveCollectionId((cur) => (cur && !next.some((c) => c.id === cur) ? null : cur));
  };

  const q = search.trim().toLowerCase();
  const searchMatched = q
    ? voices.filter((v) => v.name.toLowerCase().includes(q) || v.tags.join(' ').toLowerCase().includes(q))
    : voices;
  const activeCollection = activeCollectionId
    ? collections.find((c) => c.id === activeCollectionId) ?? null
    : null;
  const collectionIds = activeCollection ? new Set(activeCollection.voiceIds) : null;
  const inCollection = collectionIds
    ? searchMatched.filter((v) => collectionIds.has(v.id))
    : searchMatched;
  const filtered = selectedTags.length > 0
    ? inCollection.filter((v) => selectedTags.every((tag) => v.tags.includes(tag)))
    : inCollection;

  const mine = filtered.filter((v) => v.source === 'user' || v.favorite);
  const cats = ['hot', 'dialect', 'lang', 'emo'].filter((c) => filtered.some((v) => v.cat === c));
  const searching = q.length > 0;
  const filtersActive = selectedTags.length > 0 || activeCollectionId !== null;

  const tagCounts = new Map<string, number>();
  for (const v of voices) {
    for (const tag of v.tags) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
  }
  const sortedTags = [...tagCounts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'),
  );
  const visibleTags = showAllTags
    ? sortedTags
    : [
      ...sortedTags.filter(([tag]) => selectedTags.includes(tag)),
      ...sortedTags.filter(([tag]) => !selectedTags.includes(tag)).slice(0, TAG_LIMIT),
    ];
  const voiceIdSet = new Set(voices.map((v) => v.id));
  const collectionCount = (collection: VoiceCollection): number => (
    collection.voiceIds.reduce((n, id) => n + (voiceIdSet.has(id) ? 1 : 0), 0)
  );

  const toggleTag = (tag: string): void => {
    setSelectedTags((prev) => (
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    ));
  };
  const clearFilters = (): void => {
    setSelectedTags([]);
    setActiveCollectionId(null);
  };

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

      <div className="vs-filters">
        <div className="vs-filter-row">
          <span className="vs-filter-label">合集</span>
          <div className="vs-chips">
            <button
              type="button"
              className={`chip ${activeCollectionId ? '' : 'on'}`}
              aria-pressed={!activeCollectionId}
              onClick={() => setActiveCollectionId(null)}
            >
              全部<span className="vs-chip-count">{voices.length}</span>
            </button>
            {collections.map((c) => {
              const on = activeCollectionId === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`chip ${on ? 'on' : ''}`}
                  aria-pressed={on}
                  onClick={() => setActiveCollectionId(on ? null : c.id)}
                >
                  {c.name}<span className="vs-chip-count">{collectionCount(c)}</span>
                </button>
              );
            })}
            <button type="button" className="cs-more" onClick={() => setCollectionsOpen(true)}>
              <FolderPlus size={16} />管理合集
            </button>
          </div>
        </div>

        {sortedTags.length > 0 && (
          <div className="vs-filter-row">
            <span className="vs-filter-label">标签</span>
            <div className="vs-chips">
              {visibleTags.map(([tag, count]) => {
                const on = selectedTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    className={`chip ${on ? 'on' : ''}`}
                    aria-pressed={on}
                    onClick={() => toggleTag(tag)}
                  >
                    {tag}<span className="vs-chip-count">{count}</span>
                  </button>
                );
              })}
              {sortedTags.length > TAG_LIMIT && (
                <button
                  type="button"
                  className="cs-more"
                  onClick={() => setShowAllTags((prev) => !prev)}
                >
                  {showAllTags ? '收起' : `全部标签 · ${sortedTags.length}`}
                </button>
              )}
              {filtersActive && (
                <button type="button" className="chip vs-chip-clear" onClick={clearFilters}>
                  清除筛选
                </button>
              )}
            </div>
          </div>
        )}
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
          {searching ? `没有匹配「${search}」的音色` : '没有符合条件的音色'}
          {searching && (
            <button className="cs-text" style={{ marginLeft: 8 }} onClick={() => setSearch('')}>清除搜索</button>
          )}
          {filtersActive && (
            <button className="cs-text" style={{ marginLeft: 8 }} onClick={clearFilters}>清除筛选</button>
          )}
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

      {!searching && !filtersActive && mine.length === 0 && (
        <div className="hist-empty" style={{ marginTop: 8 }}>
          <div className="hist-empty-art"><Sparkles size={32} /></div>
          <b>还没有自己的音色</b>
          <span>克隆一段 3 秒的人声，或者在卡片上点收藏，它就会出现在这里。</span>
          <button className="cs-primary" onClick={() => setView('clone')}>去克隆</button>
        </div>
      )}

      {importOpen && <VoiceImportDialog onClose={() => setImportOpen(false)} />}
      {collectionsOpen && (
        <VoiceCollectionModal
          voices={voices}
          collections={collections}
          activeId={activeCollectionId}
          onChange={updateCollections}
          onClose={() => setCollectionsOpen(false)}
        />
      )}
    </div>
  );
}
