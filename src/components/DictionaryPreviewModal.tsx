import { useMemo } from 'react';
import { BookOpen, Settings2, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useStudio, voiceMatchesEngine } from '../store';
import {
  dictionaryModeLabel,
  type DictionaryScope,
} from '../dictionary';
import { dictionaryTargetFor, resolveDictionaryForRun } from '../dictionaryRun';
import { ModalMask } from './ModalMask';
import { LOCAL_ENGINE_LABELS } from '../types';
import { cloudEngineName } from '../cloud/engines';
import type { CloudEngineId } from '../types';

const SCOPE_LABEL: Record<DictionaryScope, string> = {
  project: '项目',
  global: '全局',
  voice: '声音',
};

const FIELD_LABEL: Record<string, string> = {
  annotation: '发音标注',
  pronunciation: '热词',
  replace: '替换',
  instruction: '指令',
};

export function DictionaryPreviewModal({ onClose }: { onClose(): void }) {
  const {
    text, engine, localEngine, dictionary, voices, currentVoiceId,
    volcParams, aliParams, minimaxParams, openSettings,
  } = useStudio(useShallow((s) => ({
    text: s.text,
    engine: s.engine,
    localEngine: s.localEngine,
    dictionary: s.dictionary,
    voices: s.voices,
    currentVoiceId: s.currentVoiceId,
    volcParams: s.volcParams,
    aliParams: s.aliParams,
    minimaxParams: s.minimaxParams,
    openSettings: s.openSettings,
  })));

  const target = dictionaryTargetFor(engine, localEngine);
  const voice = useMemo(() => {
    if (engine === 'local') {
      return voices.find((v) => v.id === currentVoiceId && voiceMatchesEngine(v, localEngine))
        || voices.find((v) => voiceMatchesEngine(v, localEngine))
        || null;
    }
    return voices.find((v) => v.id === currentVoiceId) || voices[0] || null;
  }, [engine, localEngine, voices, currentVoiceId]);

  const cloudParams = engine === 'volc'
    ? volcParams
    : engine === 'ali'
      ? aliParams
      : engine === 'minimax'
        ? minimaxParams
        : null;

  const resolved = useMemo(
    () => (target
      ? resolveDictionaryForRun(text, engine, localEngine, {
        global: dictionary,
        voice,
        cloudParams: cloudParams as Record<string, unknown> | null,
      })
      : null),
    [target, text, engine, localEngine, dictionary, voice, cloudParams],
  );

  const engineLabel = engine === 'local'
    ? LOCAL_ENGINE_LABELS[localEngine]
    : cloudEngineName(engine as CloudEngineId);

  const manage = () => {
    onClose();
    openSettings('dictionary');
  };

  return (
    <ModalMask className="ovl-mask dialog-ovl no-chain" onClose={onClose} onClick={onClose}>
      <div
        className="params-modal dict-preview-modal"
        role="dialog"
        aria-modal="true"
        aria-label="词典预览"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><BookOpen size={18} /></span>
          <b>词典预览</b>
          <span className="synth-flag">{engineLabel}</span>
          <button className="cs-ghost sm" onClick={manage}>
            <Settings2 size={16} />管理词典
          </button>
          <button className="cs-iconbtn" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="params-modal-body dict-preview-body">
          {!resolved ? (
            <div className="set-empty">当前引擎不支持朗读词典</div>
          ) : (
            <>
              <section className="dict-preview-section">
                <div className="dict-preview-label">原文</div>
                <pre className="dict-preview-text">{text || '（空）'}</pre>
              </section>
              <section className="dict-preview-section">
                <div className="dict-preview-label">最终生效文本</div>
                <pre className="dict-preview-text final">{resolved.finalText || '（空）'}</pre>
              </section>

              <section className="dict-preview-section">
                <div className="dict-preview-label">
                  生效词条
                  <span className="dict-preview-count">{resolved.applied.length}</span>
                </div>
                {resolved.applied.length === 0 ? (
                  <div className="dict-preview-empty">没有匹配到词条，文本保持不变</div>
                ) : (
                  <div className="dict-preview-list">
                    {resolved.applied.map((item) => (
                      <div className="dict-preview-item" key={`${item.entryId}:${item.field}`}>
                        <div className="dict-preview-row">
                          <b className="dict-preview-term">{item.term}</b>
                          <span className="dict-preview-badge">{SCOPE_LABEL[item.scope]}</span>
                          <span className="dict-preview-badge">{dictionaryModeLabel(item.mode)}</span>
                          <span className="dict-preview-field">{FIELD_LABEL[item.field] || item.field}</span>
                          <span className="dict-preview-hits">{item.count} 次</span>
                        </div>
                        <pre className="dict-preview-out">{item.output}</pre>
                        <div className="dict-preview-meta">
                          {item.matches.map((m) => `${m.start + 1}–${m.end}`).join('、')}
                          {item.textChanged ? ' · 替换原文' : ' · 参数生效'}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {resolved.overridden.length > 0 && (
                <section className="dict-preview-section">
                  <div className="dict-preview-label">
                    被覆盖词条
                    <span className="dict-preview-count">{resolved.overridden.length}</span>
                  </div>
                  <div className="dict-preview-list">
                    {resolved.overridden.map((item, idx) => (
                      <div className="dict-preview-item muted" key={`${item.entry.id}:${idx}`}>
                        <div className="dict-preview-row">
                          <b className="dict-preview-term">{item.entry.term}</b>
                          <span className="dict-preview-badge">{SCOPE_LABEL[item.scope]}</span>
                          <span className="dict-preview-field">被「{item.byTerm}」覆盖</span>
                        </div>
                        <div className="dict-preview-meta">
                          {SCOPE_LABEL[item.byScope]}词条 · {item.byId} · {item.reason}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {resolved.errors.length > 0 && (
                <section className="dict-preview-section">
                  <div className="dict-preview-label">
                    词条错误
                    <span className="dict-preview-count err">{resolved.errors.length}</span>
                  </div>
                  <div className="dict-preview-list">
                    {resolved.errors.map((err, idx) => (
                      <div className="dict-preview-item error" key={`${err.entryId}:${idx}`}>
                        <div className="dict-preview-row">
                          <b className="dict-preview-term">{err.term || err.entryId}</b>
                        </div>
                        <div className="dict-preview-meta">{err.message}</div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </ModalMask>
  );
}
