import { useEffect, useState } from 'react';
import { History, Trash2, TriangleAlert } from 'lucide-react';
import { useStudio } from '../store';

/**
 * Clear-history flow: choose whether to keep the cached audio files; deleting
 * them requires one extra confirmation because it cannot be undone.
 */
export function ClearHistoryDialog({ onClose }: { onClose: () => void }) {
  const count = useStudio((s) => s.history.length);
  const clearHistory = useStudio((s) => s.clearHistory);
  const [confirmFiles, setConfirmFiles] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const finish = (clearFiles: boolean) => {
    clearHistory(clearFiles);
    onClose();
  };

  if (!confirmFiles) {
    return (
      <div className="ovl-mask dialog-ovl" role="dialog" aria-modal="true" aria-labelledby="clear-history-title" onClick={onClose}>
        <div className="ovl-card dialog-card clear-history-dialog" onClick={(e) => e.stopPropagation()}>
          <div className="dialog-mark warn" aria-hidden="true"><Trash2 size={24} /></div>
          <b className="dialog-title" id="clear-history-title">清空合成历史</b>
          <p className="dialog-msg">{`将清空全部 ${count} 条合成记录。是否同时清除本机的音频文件？`}</p>
          <div className="close-prompt-opts">
            <button type="button" className="close-prompt-opt" autoFocus onClick={() => finish(false)}>
              <span className="set-mode-icon"><History size={20} /></span>
              <span className="set-mode-txt">
                <b>仅清空记录</b>
                <span>保留本机音频文件，可在设置页的音频缓存中查看或稍后清理</span>
              </span>
            </button>
            <button type="button" className="close-prompt-opt danger" onClick={() => setConfirmFiles(true)}>
              <span className="set-mode-icon"><Trash2 size={20} /></span>
              <span className="set-mode-txt">
                <b>同时清除文件</b>
                <span>同时删除本机保存的音频文件（还会再确认一次）</span>
              </span>
            </button>
          </div>
          <div className="dialog-actions">
            <button type="button" className="cs-text" onClick={onClose}>取消</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="ovl-mask dialog-ovl" role="dialog" aria-modal="true" aria-labelledby="clear-history-title" onClick={onClose}>
      <div className="ovl-card dialog-card clear-history-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-mark error" aria-hidden="true"><TriangleAlert size={24} /></div>
        <b className="dialog-title" id="clear-history-title">确认同时清除文件？</b>
        <p className="dialog-msg">{`将清空全部 ${count} 条合成记录，并永久删除本机保存的音频文件。\n此操作无法撤销。`}</p>
        <div className="dialog-actions">
          <button type="button" className="cs-text" autoFocus onClick={onClose}>取消</button>
          <button type="button" className="cs-primary danger" onClick={() => finish(true)}>确认清除</button>
        </div>
      </div>
    </div>
  );
}
