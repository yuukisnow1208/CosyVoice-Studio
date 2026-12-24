import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Play, Square, Heart, Check, Trash2, Share2, Info } from 'lucide-react';
import { LOCAL_ENGINE_LABELS, LOCAL_ENGINE_SHORT } from '../types';
import type { Voice } from '../types';
import { CoverArt, coverTint } from '../art';
import { useStudio, voiceEngine } from '../store';
import { favoriteVoice } from '../api';
import { useAudition } from '../audition';
import { VoiceDetailModal } from './VoiceDetailModal';
import { useShallow } from 'zustand/react/shallow';

export function VoiceCard({ voice, onExport }: { voice: Voice; onExport?: (v: Voice) => void }) {
  const { currentVoiceId, selectVoice, refreshVoices, deleteVoice, showDialog } = useStudio(useShallow((s) => ({ currentVoiceId: s.currentVoiceId, selectVoice: s.selectVoice, refreshVoices: s.refreshVoices, deleteVoice: s.deleteVoice, showDialog: s.showDialog })));
  const [auditioning, toggleAudition] = useAudition(voice.id);
  const [detailOpen, setDetailOpen] = useState(false);
  const selected = voice.id === currentVoiceId;

  const toggleFav = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await favoriteVoice(voice.id, !voice.favorite);
      await refreshVoices();
    } catch { /* preset voices may reject server-side */ }
  };

  // Deletion is real for every voice now: clones lose their own samples,
  // presets lose the shipped directory (a later reinstall brings the shipped
  // files back). One button, one honest dialog per kind.
  const askDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    const preset = voice.source !== 'user';
    showDialog({
      tone: 'warn',
      title: preset ? `删除预设音色「${voice.name}」` : `删除音色「${voice.name}」`,
      message: preset
        ? '这会从磁盘上永久删除该预设音色的文件，应用内无法恢复。用它合成过的历史音频仍然保留；重装或升级本应用时，预设会随安装包重新出现。'
        : '这会永久删除克隆样本，删掉后无法恢复。用它合成过的历史音频仍然保留。',
      confirmLabel: preset ? '彻底删除' : '删除',
      cancelLabel: '取消',
      onConfirm: () => { void deleteVoice(voice.id, true); },
    });
  };

  return (
    <>
    <div
      role="button"
      tabIndex={0}
      className={`cs-card ${selected ? 'sel' : ''}`}
      onClick={() => selectVoice(voice.id)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectVoice(voice.id); } }}
      title={`使用音色「${voice.name}」`}
      aria-pressed={selected}
    >
      <span className={`cs-cover ${auditioning ? 'auditioning' : ''}`} style={coverTint(voice.hue)}>
        <CoverArt name={voice.name} hue={voice.hue} kind={voice.art} />
        {selected
          ? <span className="cv-badge cv-badge-on"><Check size={12} />使用中</span>
          : (
            <span
              className="cv-badge"
              title={voice.source === 'user' ? '本地模型共用音色' : `${LOCAL_ENGINE_LABELS[voiceEngine(voice)]} 音色`}
            >
              {voice.source === 'user' ? '通用' : LOCAL_ENGINE_SHORT[voiceEngine(voice)]}
            </span>
          )}
        <span className="cv-play" aria-hidden="true">
          <span
            role="button" aria-label={auditioning ? '停止试听' : '播放试听'} tabIndex={0}
            className={auditioning ? 'playing' : ''}
            onClick={(e) => { e.stopPropagation(); toggleAudition(); }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); toggleAudition(); } }}
          >
            {auditioning ? <Square size={16} /> : <Play size={20} />}
          </span>
        </span>
        {onExport && voice.source === 'user' && (
          <button
            type="button"
            className="cv-share"
            aria-label={`导出音色 ${voice.name}`}
            title="导出为音色分享包"
            onClick={(e) => { e.stopPropagation(); onExport(voice); }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <Share2 size={15} />
          </button>
        )}
        <button
          type="button"
          className="cv-del"
          aria-label={`删除音色 ${voice.name}`}
          title={voice.source === 'user' ? '删除这个克隆音色' : '删除这个预设音色'}
          onClick={askDelete}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Trash2 size={15} />
        </button>
        <span
          className={`cs-heart ${voice.favorite ? 'on' : ''}`}
          role="button" aria-label={voice.favorite ? '取消收藏' : '收藏'} tabIndex={0}
          onClick={toggleFav}
          onKeyDown={(e) => { if (e.key === 'Enter') toggleFav(e as unknown as React.MouseEvent); }}
        >
          <Heart size={16} />
        </span>
      </span>
      <span className="cs-card-meta">
        <span className="vs-card-name">
          <b>{voice.name}</b>
          <button
            type="button"
            className="vs-info"
            aria-label={`查看音色详情 ${voice.name}`}
            title="音色详情"
            onClick={(e) => { e.stopPropagation(); setDetailOpen(true); }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <Info size={16} />
          </button>
        </span>
        <span className="cs-tags">
          {voice.tags.map((t, i) => <span key={t} className={`cs-tag ${i === 0 ? 'hl' : ''}`}>{t}</span>)}
        </span>
      </span>
    </div>
    {detailOpen && createPortal(
      <VoiceDetailModal voice={voice} onClose={() => setDetailOpen(false)} />,
      document.body,
    )}
    </>
  );
}
