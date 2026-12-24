import { Info, X } from 'lucide-react';
import type { Voice } from '../types';
import { LOCAL_ENGINE_LABELS, LOCAL_ENGINE_SHORT } from '../types';
import { LOCAL_PROVIDER_IDS, providerLanguageLabel } from '../providers';
import { voiceEngine, useStudio } from '../store';
import { voiceFit } from '../voiceFit';
import { cloudProviderName } from '../cloud/service';
import { ModalMask } from './ModalMask';
import { useShallow } from 'zustand/react/shallow';

function fmtRate(rate: number): string {
  const khz = rate / 1000;
  return `${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`;
}

function baseName(path: unknown): string {
  const s = typeof path === 'string' ? path.trim() : '';
  if (!s) return '';
  const parts = s.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || '';
}

function fmtTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function engineLabel(id: string): string {
  return LOCAL_ENGINE_LABELS[id] || id;
}

function engineShort(id: string): string {
  return LOCAL_ENGINE_SHORT[id] || engineLabel(id);
}

export function VoiceDetailModal({ voice, onClose }: { voice: Voice; onClose(): void }) {
  const { localEngine, localEngines, trainingAssetActive, localParams } = useStudio(useShallow((s) => ({
    localEngine: s.localEngine,
    localEngines: s.localEngines,
    trainingAssetActive: s.trainingAssetActive,
    localParams: s.localParams,
  })));

  const selectedEngine = localEngine || voiceEngine(voice);
  const voxMode = String(localParams.voxcpm?.mode || '');
  const fitEngine = voice.source === 'user' ? selectedEngine : voiceEngine(voice);
  const fit = voiceFit(voice, fitEngine, { voxMode });
  const fitParts = [...new Set([...fit.hints, ...fit.summaryParts])].filter(Boolean);
  const fitText = fit.status === 'blocked'
    ? (fit.reason || '不可用')
    : (fitParts.join(' · ') || '可用');

  // Preset voices belong to one engine; shared user voices are checked against
  // every local engine's reference constraints.
  const allEngineFits = LOCAL_PROVIDER_IDS.map((id) => ({
    id,
    fit: voiceFit(voice, id, { voxMode }),
  }));
  const applicableEngines = allEngineFits.filter((e) => e.fit.status !== 'blocked').map((e) => e.id);
  const blockedEngines = allEngineFits.filter((e) => e.fit.status === 'blocked').map((e) => e.id);
  const engineCompatibility = voice.source === 'preset'
    ? engineLabel(voiceEngine(voice))
    : [
      applicableEngines.length
        ? `适用 ${applicableEngines.map(engineLabel).join('、')}`
        : '无可用引擎',
      blockedEngines.length
        ? `受限 ${blockedEngines.map(engineLabel).join('、')}`
        : '',
    ].filter(Boolean).join(' · ');

  const weightEngine = voice.source === 'user' ? selectedEngine : voiceEngine(voice);
  const weightActive = trainingAssetActive[weightEngine];
  const weightInfo = localEngines.find((e) => e.id === weightEngine);
  let weightText = '原始 / 未训练';
  if (weightActive) {
    if (weightActive.kind === 'base') {
      weightText = '原始权重';
    } else if (weightActive.kind === 'custom') {
      weightText = weightActive.name ? `自定义权重 · ${weightActive.name}` : '自定义权重';
    } else {
      const name = weightActive.name || weightActive.asset_id || '';
      weightText = weightActive.kind === 'partial'
        ? `部分训练${name ? ` · ${name}` : ''}`
        : `已训练${name ? ` · ${name}` : ''}`;
    }
  } else {
    const paths = weightInfo?.weights || weightInfo?.active_weights;
    const files = [paths?.gpt, paths?.sovits, paths?.lora].map(baseName).filter(Boolean);
    if (files.length) weightText = `当前 · ${files.join(' / ')}`;
  }

  const promptText = (voice.prompt_text || '').trim();
  const promptTextDisplay = promptText || (voice.has_prompt_text ? '已填写' : '无参考文本');
  const rawLang = String(voice.prompt_lang || '').trim();
  const promptLang = rawLang ? providerLanguageLabel(fitEngine, rawLang.toLowerCase()) : '未设置';

  const duration = Number(voice.duration) || 0;
  const sourceDuration = Number(voice.source_duration) || 0;
  const storedRate = Number(voice.stored_rate) || 0;
  const sourceRate = Number(voice.source_sample_rate) || 0;
  const resampled = !!voice.resampled || (!!sourceRate && !!storedRate && sourceRate !== storedRate);
  const truncated = !!voice.truncated || (sourceDuration > 0 && duration > 0 && sourceDuration > duration + 0.05);
  const rateParts: string[] = [];
  if (storedRate) rateParts.push(`存储 ${fmtRate(storedRate)}`);
  if (sourceRate) rateParts.push(`原始 ${fmtRate(sourceRate)}`);
  const rateText = rateParts.join(' · ') || '未知';

  const origin = voice.origin || null;
  const author = origin?.author?.trim() || '';
  const originHash = origin?.audio_sha256?.trim() || '';
  const importedAt = fmtTime(origin?.imported_at);
  const designOrigin = origin?.source === 'design';
  const designEngine = designOrigin
    ? (origin?.engine === 'voxcpm'
      ? 'VoxCPM2'
      : origin?.engine === 'ali' || origin?.engine === 'minimax'
        ? cloudProviderName(origin.engine)
        : (origin?.engine || ''))
    : '';
  const designModel = designOrigin ? (origin?.model || '').trim() : '';
  const designPrompt = designOrigin ? (origin?.prompt || '').trim() : '';
  const designPreview = designOrigin ? (origin?.preview_text || '').trim() : '';

  const bindings = (['volc', 'ali', 'minimax'] as const).flatMap((id) => {
    const b = voice.bindings?.[id];
    if (!b || !b.id) return [];
    return [{
      id,
      label: cloudProviderName(id),
      text: `${b.id}${b.model ? ` · ${b.model}` : ''}`,
    }];
  });

  const sourceText = voice.source === 'user'
    ? (designOrigin
      ? `用户音色 · 声音设计 · ${designEngine}${designModel ? ` · ${designModel}` : ''}`
      : (origin ? '用户音色 · 导入包' : '用户音色'))
    : '预设音色';

  return (
    <ModalMask
      className="ovl-mask dialog-ovl no-chain"
      onClose={onClose}
      onClick={(e) => { e.stopPropagation(); onClose(); }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div
        className="tone-modal voice-share-modal vs-detail-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`音色详情：${voice.name}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><Info size={18} /></span>
          <b>{voice.name}</b>
          <button className="cs-iconbtn" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="voice-share-body">
          <div className="vs-detail">
            <div className="vs-detail-row">
              <span className="vs-detail-key">来源</span>
              <span className="vs-detail-val">{sourceText}</span>
            </div>
            {author && (
              <div className="vs-detail-row">
                <span className="vs-detail-key">作者</span>
                <span className="vs-detail-val">{author}</span>
              </div>
            )}
            {designPrompt && (
              <div className="vs-detail-row">
                <span className="vs-detail-key">设计描述</span>
                <span className="vs-detail-val vs-detail-text">{designPrompt}</span>
              </div>
            )}
            {designPreview && (
              <div className="vs-detail-row">
                <span className="vs-detail-key">试听文本</span>
                <span className="vs-detail-val vs-detail-text">{designPreview}</span>
              </div>
            )}
            {originHash && (
              <div className="vs-detail-row">
                <span className="vs-detail-key">音频 SHA-256</span>
                <span className="vs-detail-val" title={originHash}>
                  {originHash.length > 12 ? `${originHash.slice(0, 12)}…` : originHash}
                </span>
              </div>
            )}
            {importedAt && (
              <div className="vs-detail-row">
                <span className="vs-detail-key">导入时间</span>
                <span className="vs-detail-val">{importedAt}</span>
              </div>
            )}
            <div className="vs-detail-row">
              <span className="vs-detail-key">适用引擎</span>
              <span className="vs-detail-val">{engineCompatibility}</span>
            </div>
            <div className="vs-detail-row">
              <span className="vs-detail-key">适配 · {engineShort(fitEngine)}</span>
              <span className={`vs-detail-val ${fit.status === 'blocked' ? 'bad' : fit.status === 'warn' ? 'warn' : ''}`}>
                {fitText}
              </span>
            </div>
            <div className="vs-detail-row">
              <span className="vs-detail-key">训练权重 · {engineShort(weightEngine)}</span>
              <span className="vs-detail-val">{weightText}</span>
            </div>
            <div className="vs-detail-row">
              <span className="vs-detail-key">参考文本</span>
              <span className="vs-detail-val vs-detail-text">{promptTextDisplay}</span>
            </div>
            <div className="vs-detail-row">
              <span className="vs-detail-key">参考语种</span>
              <span className="vs-detail-val">{promptLang}</span>
            </div>
            <div className="vs-detail-row">
              <span className="vs-detail-key">时长</span>
              <span className="vs-detail-val">
                {duration > 0 ? `${duration.toFixed(1)} 秒` : '未知'}
                {truncated && (
                  <span
                    className="vs-flag warn"
                    title={sourceDuration > 0 ? `源音频 ${sourceDuration.toFixed(1)} 秒` : undefined}
                  >
                    已截断
                  </span>
                )}
              </span>
            </div>
            <div className="vs-detail-row">
              <span className="vs-detail-key">采样率</span>
              <span className="vs-detail-val">
                {rateText}
                {resampled && (
                  <span className="vs-flag warn" title={sourceRate && storedRate ? `${fmtRate(sourceRate)} → ${fmtRate(storedRate)}` : undefined}>
                    已重采样
                  </span>
                )}
              </span>
            </div>
            {bindings.length > 0 && (
              <div className="vs-detail-row">
                <span className="vs-detail-key">云端绑定</span>
                <span className="vs-detail-val vs-detail-stack">
                  {bindings.map((b) => (
                    <span key={b.id}>{b.label} · {b.text}</span>
                  ))}
                </span>
              </div>
            )}
            <div className="vs-detail-row">
              <span className="vs-detail-key">标签</span>
              <span className="vs-detail-val">
                {voice.tags.length > 0 ? (
                  <span className="cs-tags">
                    {voice.tags.map((t, i) => (
                      <span key={t} className={`cs-tag ${i === 0 ? 'hl' : ''}`}>{t}</span>
                    ))}
                  </span>
                ) : '无标签'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </ModalMask>
  );
}
