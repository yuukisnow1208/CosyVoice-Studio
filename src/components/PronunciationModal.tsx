import { useMemo, useState } from 'react';
import { Type, X } from 'lucide-react';
import {
  buildIndexAnnotation, cmuToCosyVoice, pinyinToCosyVoice, pronTabsFor,
} from '../pronunciation';
import type { PronTab } from '../pronunciation';
import { ModalMask } from './ModalMask';

type PronKind = 'cosyvoice' | 'index25';

const TAB_LABEL: Record<PronTab, string> = {
  pinyin: '中文拼音',
  cmu: '英文 CMU',
  kana: '日语假名',
};

const FIELD_LABEL: Record<PronTab, string> = {
  pinyin: '拼音',
  cmu: 'CMU 音素',
  kana: '假名',
};

function placeholderFor(kind: PronKind, tab: PronTab): string {
  if (tab === 'pinyin') return kind === 'cosyvoice' ? '例如 hao4 或 hào' : '例如 xing2';
  if (tab === 'cmu') return kind === 'cosyvoice' ? '例如 M AY0 N UW1 T' : '例如 G OW1 . IH0 NG';
  return '例如 かんじ';
}

export function PronunciationModal({
  kind, initialWord = '', hasSelection, onApply, onClose,
}: {
  kind: PronKind;
  initialWord?: string;
  hasSelection: boolean;
  onApply(annotation: string): void;
  onClose(): void;
}) {
  const tabs = useMemo(() => pronTabsFor(kind), [kind]);
  const [tab, setTab] = useState<PronTab>(() => tabs[0] || 'pinyin');
  const activeTab = tabs.includes(tab) ? tab : (tabs[0] || 'pinyin');
  const [word, setWord] = useState(initialWord);
  const [raw, setRaw] = useState('');

  const annotation = kind === 'index25' ? buildIndexAnnotation(word, raw, activeTab) : null;
  const preview = kind === 'cosyvoice'
    ? (activeTab === 'pinyin' ? pinyinToCosyVoice(raw) : activeTab === 'cmu' ? cmuToCosyVoice(raw) : '')
    : (annotation?.annotation || '');
  const error = annotation && !annotation.ok && raw.trim() ? annotation.message : '';

  const apply = () => {
    if (!preview) return;
    onApply(preview);
    onClose();
  };

  return (
    <ModalMask className="ovl-mask dialog-ovl no-chain" onClose={onClose} onClick={onClose}>
      <div
        className="params-modal pron-modal"
        role="dialog"
        aria-modal="true"
        aria-label="发音修正"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><Type size={18} /></span>
          <b>发音修正</b>
          <button className="cs-iconbtn" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="params-modal-body no-chain">
          <div className="synth-tabs pron-tabs" role="tablist" aria-label="发音类型">
            {tabs.map((id) => (
              <button
                key={id}
                role="tab"
                aria-selected={activeTab === id}
                className={`synth-tab${activeTab === id ? ' on' : ''}`}
                onClick={() => setTab(id)}
              >
                {TAB_LABEL[id]}
              </button>
            ))}
          </div>

          {kind === 'index25' && (
            <div className="synth-param">
              <div className="synth-param-head">
                <span>文字</span>
                <b>{word.trim() || '未填写'}</b>
              </div>
              <input
                className="synth-input"
                value={word}
                maxLength={40}
                placeholder="例如 行 或 going"
                aria-label="要修正的文字"
                spellCheck={false}
                onChange={(e) => setWord(e.target.value)}
              />
            </div>
          )}

          <div className="synth-param">
            <div className="synth-param-head">
              <span>{FIELD_LABEL[activeTab]}</span>
              <b>{preview || '待输入'}</b>
            </div>
            <input
              className="synth-input"
              value={raw}
              maxLength={120}
              placeholder={placeholderFor(kind, activeTab)}
              aria-label={`${FIELD_LABEL[activeTab]}输入`}
              spellCheck={false}
              autoFocus
              onChange={(e) => setRaw(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') apply(); }}
            />
          </div>

          <code className="pron-preview">{preview || '—'}</code>

          <div className="pron-foot">
            {error && <span className="pron-error" role="alert">{error}</span>}
            <button className="cs-ghost sm" onClick={onClose}>取消</button>
            <button className="cs-tonal sm" disabled={!preview} onClick={apply}>
              {hasSelection ? '替换所选' : '插入到光标'}
            </button>
          </div>
        </div>
      </div>
    </ModalMask>
  );
}
