import { useEffect, useState } from 'react';
import { Type, X } from 'lucide-react';
import {
  cmuToCosyVoice, normalizePronunciationText, pinyinToCosyVoice,
} from '../pronunciation';

type PronKind = 'cosyvoice' | 'index25';
type Tab = 'pinyin' | 'cmu';

export function PronunciationModal({
  kind, initialWord = '', hasSelection, onApply, onClose,
}: {
  kind: PronKind;
  initialWord?: string;
  hasSelection: boolean;
  onApply(annotation: string): void;
  onClose(): void;
}) {
  const [tab, setTab] = useState<Tab>('pinyin');
  const [word, setWord] = useState(initialWord);
  const [raw, setRaw] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const preview = kind === 'cosyvoice'
    ? (tab === 'pinyin' ? pinyinToCosyVoice(raw) : cmuToCosyVoice(raw))
    : (() => {
      const w = word.trim();
      const p = normalizePronunciationText(raw, tab);
      return w && p ? `<${w}|${p}>` : '';
    })();

  const apply = () => {
    if (!preview) return;
    onApply(preview);
    onClose();
  };

  return (
    <div className="ovl-mask dialog-ovl no-chain" onClick={onClose}>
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
            <button
              role="tab"
              aria-selected={tab === 'pinyin'}
              className={`synth-tab${tab === 'pinyin' ? ' on' : ''}`}
              onClick={() => setTab('pinyin')}
            >
              中文拼音
            </button>
            <button
              role="tab"
              aria-selected={tab === 'cmu'}
              className={`synth-tab${tab === 'cmu' ? ' on' : ''}`}
              onClick={() => setTab('cmu')}
            >
              英文 CMU
            </button>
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
              <span>{tab === 'pinyin' ? '拼音' : 'CMU 音素'}</span>
              <b>{preview || '待输入'}</b>
            </div>
            <input
              className="synth-input"
              value={raw}
              maxLength={120}
              placeholder={kind === 'cosyvoice'
                ? (tab === 'pinyin' ? '例如 hao4 或 hào' : '例如 M AY0 N UW1 T')
                : (tab === 'pinyin' ? '例如 xing2' : '例如 G OW1 . IH0 NG')}
              aria-label={tab === 'pinyin' ? '拼音输入' : 'CMU 音素输入'}
              spellCheck={false}
              autoFocus
              onChange={(e) => setRaw(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') apply(); }}
            />
          </div>

          <code className="pron-preview">{preview || '—'}</code>

          <div className="pron-foot">
            <button className="cs-ghost sm" onClick={onClose}>取消</button>
            <button className="cs-tonal sm" disabled={!preview} onClick={apply}>
              {hasSelection ? '替换所选' : '插入到光标'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
