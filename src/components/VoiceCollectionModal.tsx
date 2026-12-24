import { useEffect, useMemo, useState } from 'react';
import { Check, FolderPlus, Plus, Search, Trash2, X } from 'lucide-react';
import type { Voice } from '../types';
import { ModalMask } from './ModalMask';

export interface VoiceCollection {
  id: string;
  name: string;
  voiceIds: string[];
}

export const COLLECTIONS_KEY = 'cosy-voice-collections';
const NAME_MAX = 24;

function sanitizeCollections(raw: unknown): VoiceCollection[] {
  if (!raw || typeof raw !== 'object') return [];
  const data = raw as { version?: unknown; collections?: unknown };
  if (data.version !== 1 || !Array.isArray(data.collections)) return [];
  const out: VoiceCollection[] = [];
  const seen = new Set<string>();
  for (const item of data.collections) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const id = typeof c.id === 'string' ? c.id.trim() : '';
    const name = typeof c.name === 'string' ? c.name.trim() : '';
    if (!id || !name || seen.has(id)) continue;
    const ids = Array.isArray(c.voiceIds) ? c.voiceIds : [];
    const voiceIds: string[] = [];
    const seenVoice = new Set<string>();
    for (const v of ids) {
      if (typeof v === 'string' && v && !seenVoice.has(v)) {
        seenVoice.add(v);
        voiceIds.push(v);
      }
    }
    seen.add(id);
    out.push({ id, name, voiceIds });
  }
  return out;
}

/** localStorage is hand-editable; never trust its shape. */
export function loadCollections(): VoiceCollection[] {
  try {
    const raw = localStorage.getItem(COLLECTIONS_KEY);
    if (!raw) return [];
    return sanitizeCollections(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

export function saveCollections(collections: VoiceCollection[]): void {
  try {
    localStorage.setItem(COLLECTIONS_KEY, JSON.stringify({ version: 1, collections }));
  } catch { /* storage blocked or full */ }
}

export function newCollectionId(): string {
  return `col-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

interface VoiceCollectionModalProps {
  voices: Voice[];
  collections: VoiceCollection[];
  activeId: string | null;
  onChange(next: VoiceCollection[]): void;
  onClose(): void;
}

export function VoiceCollectionModal({
  voices, collections, activeId, onChange, onClose,
}: VoiceCollectionModalProps) {
  const [selectedId, setSelectedId] = useState<string | null>(() => (
    activeId && collections.some((c) => c.id === activeId)
      ? activeId
      : collections[0]?.id ?? null
  ));
  const [draftName, setDraftName] = useState('');
  const [rename, setRename] = useState('');
  const [query, setQuery] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const selected = collections.find((c) => c.id === selectedId) ?? null;

  useEffect(() => {
    if (selectedId && collections.some((c) => c.id === selectedId)) return;
    setSelectedId(collections[0]?.id ?? null);
  }, [collections, selectedId]);

  useEffect(() => {
    setRename(selected?.name ?? '');
    setConfirmDelete(false);
  }, [selectedId]);

  const voiceIdSet = useMemo(() => new Set(voices.map((v) => v.id)), [voices]);
  const selectedVoiceCount = selected
    ? selected.voiceIds.filter((id) => voiceIdSet.has(id)).length
    : 0;

  const q = query.trim().toLowerCase();
  const visibleVoices = useMemo(() => {
    if (!q) return voices;
    return voices.filter((v) => (
      v.name.toLowerCase().includes(q) || v.tags.join(' ').toLowerCase().includes(q)
    ));
  }, [voices, q]);

  const createCollection = (): void => {
    const name = draftName.trim().slice(0, NAME_MAX);
    if (!name) return;
    let id = newCollectionId();
    while (collections.some((c) => c.id === id)) id = newCollectionId();
    onChange([...collections, { id, name, voiceIds: [] }]);
    setSelectedId(id);
    setDraftName('');
  };

  const applyRename = (): void => {
    if (!selected) return;
    const name = rename.trim().slice(0, NAME_MAX);
    if (!name || name === selected.name) return;
    onChange(collections.map((c) => (c.id === selected.id ? { ...c, name } : c)));
  };

  const deleteSelected = (): void => {
    if (!selected) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    const index = collections.findIndex((c) => c.id === selected.id);
    const rest = collections.filter((c) => c.id !== selected.id);
    onChange(rest);
    setSelectedId(rest[Math.min(index, rest.length - 1)]?.id ?? null);
    setConfirmDelete(false);
  };

  const toggleVoice = (voiceId: string): void => {
    if (!selected) return;
    const has = selected.voiceIds.includes(voiceId);
    const voiceIds = has
      ? selected.voiceIds.filter((id) => id !== voiceId)
      : [...selected.voiceIds, voiceId];
    onChange(collections.map((c) => (c.id === selected.id ? { ...c, voiceIds } : c)));
  };

  return (
    <ModalMask className="ovl-mask dialog-ovl no-chain" onClose={onClose} onClick={onClose}>
      <div
        className="tone-modal voice-share-modal vs-col-modal"
        role="dialog"
        aria-modal="true"
        aria-label="音色合集"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><FolderPlus size={18} /></span>
          <b>音色合集</b>
          <button className="cs-iconbtn" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="voice-share-body">
          <div className="vs-col-layout">
            <div className="vs-col-side">
              <div className="vs-col-list" role="listbox" aria-label="合集列表">
                {collections.map((c) => {
                  const on = c.id === selectedId;
                  const count = c.voiceIds.filter((id) => voiceIdSet.has(id)).length;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="option"
                      aria-selected={on}
                      className={`vs-col-item ${on ? 'on' : ''}`}
                      onClick={() => setSelectedId(c.id)}
                    >
                      <span className="vs-col-item-name">{c.name}</span>
                      <span className="vs-col-item-count">{count}</span>
                    </button>
                  );
                })}
                {collections.length === 0 && <span className="vs-col-empty">暂无合集</span>}
              </div>
              <div className="vs-col-create">
                <input
                  className="synth-input"
                  value={draftName}
                  maxLength={NAME_MAX}
                  placeholder="新合集名称"
                  aria-label="新合集名称"
                  onChange={(e) => setDraftName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      createCollection();
                    }
                  }}
                />
                <button
                  type="button"
                  className="cs-tonal sm"
                  disabled={!draftName.trim()}
                  onClick={createCollection}
                >
                  <Plus size={15} />新建
                </button>
              </div>
            </div>

            <div className="vs-col-main">
              {selected ? (
                <>
                  <div className="vs-col-edit">
                    <input
                      className="synth-input"
                      value={rename}
                      maxLength={NAME_MAX}
                      aria-label="合集名称"
                      onChange={(e) => setRename(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          applyRename();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="cs-tonal sm"
                      disabled={!rename.trim() || rename.trim() === selected.name}
                      onClick={applyRename}
                    >
                      重命名
                    </button>
                    <button
                      type="button"
                      className="cs-ghost sm vs-col-danger"
                      onClick={deleteSelected}
                    >
                      <Trash2 size={15} />{confirmDelete ? '确认删除' : '删除'}
                    </button>
                  </div>
                  <div className="vs-col-sub">
                    <span className="vs-col-count">已选 {selectedVoiceCount} / {voices.length}</span>
                    <div className="hist-search vs-col-search">
                      <Search size={16} />
                      <input
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="搜索音色"
                        aria-label="搜索音色"
                      />
                      {query && (
                        <button
                          type="button"
                          className="cs-iconbtn"
                          aria-label="清除搜索"
                          onClick={() => setQuery('')}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="vs-col-voices" role="group" aria-label="合集内音色">
                    {visibleVoices.map((v) => {
                      const on = selected.voiceIds.includes(v.id);
                      return (
                        <button
                          key={v.id}
                          type="button"
                          role="checkbox"
                          aria-checked={on}
                          className={`vs-col-voice ${on ? 'on' : ''}`}
                          onClick={() => toggleVoice(v.id)}
                        >
                          <span className="vs-col-check" aria-hidden="true">
                            {on && <Check size={14} strokeWidth={3} />}
                          </span>
                          <span className="vs-col-voice-meta">
                            <b>{v.name}</b>
                            <span>{v.tags.slice(0, 3).join(' · ') || (v.source === 'user' ? '用户音色' : '预设音色')}</span>
                          </span>
                        </button>
                      );
                    })}
                    {visibleVoices.length === 0 && (
                      <span className="vs-col-empty">没有匹配的音色</span>
                    )}
                  </div>
                </>
              ) : (
                <div className="vs-col-empty">还没有合集，先在左侧新建一个</div>
              )}
            </div>
          </div>
        </div>
      </div>
    </ModalMask>
  );
}
