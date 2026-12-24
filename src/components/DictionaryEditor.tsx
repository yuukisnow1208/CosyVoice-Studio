import { useState } from 'react';
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react';
import {
  DICTIONARY_ENGINE_IDS, DICTIONARY_ENGINE_LABEL,
  dictionaryDefaultScript, dictionaryDefaultMode, dictionaryModes, dictionaryScripts,
  dictionaryModeLabel, dictionaryScriptLabel, emptyDictionaryEntry,
  sanitizeDictionaryEntries, validateDictionaryOverride,
} from '../dictionary';
import type {
  DictionaryEngineId, DictionaryEntry, DictionaryMode, DictionaryOverride, DictionaryScript,
} from '../dictionary';

interface Props {
  entries: DictionaryEntry[];
  onChange(entries: DictionaryEntry[]): void;
}

const ENGINES = DICTIONARY_ENGINE_IDS;

function readingPlaceholder(script: DictionaryScript): string {
  if (script === 'pinyin') return '例如 chong2 qing4';
  if (script === 'cmu') return '例如 G OW1 . IH0 NG';
  if (script === 'kana') return '例如 かんじ';
  return '读法或替换文本';
}

function cloneEntry(entry: DictionaryEntry): DictionaryEntry {
  const overrides: Partial<Record<DictionaryEngineId, DictionaryOverride>> = {};
  for (const engine of ENGINES) {
    const ov = entry.overrides?.[engine];
    if (ov) overrides[engine] = { ...ov };
  }
  return { ...entry, overrides };
}

function initialRows(entries: DictionaryEntry[]): DictionaryEntry[] {
  try {
    return sanitizeDictionaryEntries(entries).map(cloneEntry);
  } catch {
    return [];
  }
}

export function DictionaryEditor({ entries, onChange }: Props) {
  const [rows, setRows] = useState<DictionaryEntry[]>(() => initialRows(entries));
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const commit = (next: DictionaryEntry[]) => {
    setRows(next);
    try { onChange(sanitizeDictionaryEntries(next)); } catch { /* keep local rows editable */ }
  };

  const patchRow = (id: string, patch: (row: DictionaryEntry) => DictionaryEntry) => {
    commit(rows.map((row) => (row.id === id ? patch(row) : row)));
  };

  const patchOverride = (id: string, engine: DictionaryEngineId, patch: Partial<DictionaryOverride> | null) => {
    patchRow(id, (row) => {
      const overrides = { ...row.overrides };
      if (patch === null) {
        delete overrides[engine];
        return { ...row, overrides };
      }
      const current = overrides[engine] || {
        reading: '',
        mode: dictionaryDefaultMode(engine),
        script: dictionaryDefaultScript(engine, dictionaryDefaultMode(engine)),
      };
      const next: DictionaryOverride = { ...current, ...patch };
      if (patch.mode && patch.mode !== current.mode) {
        const scripts = dictionaryScripts(engine, patch.mode);
        if (!scripts.includes(next.script)) next.script = dictionaryDefaultScript(engine, patch.mode);
      }
      if (!dictionaryScripts(engine, next.mode).includes(next.script)) {
        next.script = dictionaryDefaultScript(engine, next.mode);
      }
      overrides[engine] = next;
      return { ...row, overrides };
    });
  };

  const addRow = () => {
    const entry = emptyDictionaryEntry('cosyvoice');
    entry.overrides = {};
    entry.id = `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const next = [...rows, entry];
    setRows(next);
    setExpanded((prev) => new Set(prev).add(entry.id));
  };

  const removeRow = (id: string) => {
    commit(rows.filter((row) => row.id !== id));
    setExpanded((prev) => {
      const copy = new Set(prev);
      copy.delete(id);
      return copy;
    });
  };

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const copy = new Set(prev);
      if (copy.has(id)) copy.delete(id); else copy.add(id);
      return copy;
    });
  };

  return (
    <div className="dict-editor">
      <div className="dict-toolbar">
        <button type="button" className="cs-tonal sm" onClick={addRow}>
          <Plus size={16} />添加词条
        </button>
        <span className="dict-count">{rows.filter((r) => r.term.trim()).length} 条</span>
      </div>
      {rows.length === 0 ? (
        <div className="set-empty">还没有词条</div>
      ) : (
        <div className="dict-list">
          {rows.map((row) => {
            const open = expanded.has(row.id);
            const overrideCount = ENGINES.filter((e) => !!row.overrides?.[e]).length;
            return (
              <div className={`dict-item ${open ? 'open' : ''}`} key={row.id}>
                <div className="dict-row">
                  <button
                    type="button"
                    className="cs-iconbtn sm"
                    aria-label={open ? '收起词条' : '展开词条'}
                    aria-expanded={open}
                    onClick={() => toggleExpanded(row.id)}
                  >
                    {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  <input
                    className="synth-input dict-term"
                    value={row.term}
                    maxLength={40}
                    placeholder="词条文字"
                    aria-label="词条文字"
                    spellCheck={false}
                    onChange={(e) => patchRow(row.id, (r) => ({ ...r, term: e.target.value }))}
                  />
                  <label className="dict-case">
                    <input
                      type="checkbox"
                      checked={row.caseSensitive}
                      onChange={(e) => patchRow(row.id, (r) => ({ ...r, caseSensitive: e.target.checked }))}
                    />
                    区分大小写
                  </label>
                  <input
                    className="synth-input dict-priority"
                    type="number"
                    min={-999}
                    max={999}
                    step={1}
                    value={row.priority}
                    aria-label="优先级"
                    title="优先级"
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      const priority = Number.isFinite(n) ? Math.min(999, Math.max(-999, Math.round(n))) : 0;
                      patchRow(row.id, (r) => ({ ...r, priority }));
                    }}
                  />
                  <span className="dict-sum">{overrideCount ? `${overrideCount} 个引擎` : '未配置引擎'}</span>
                  <button
                    type="button"
                    className="cs-iconbtn sm"
                    aria-label="删除词条"
                    title="删除词条"
                    onClick={() => removeRow(row.id)}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
                {open && (
                  <div className="dict-overrides">
                    {ENGINES.map((engine) => {
                      const ov = row.overrides?.[engine];
                      const modes = dictionaryModes(engine);
                      const scripts = ov ? dictionaryScripts(engine, ov.mode) : [];
                      const check = ov && row.term.trim() && ov.reading.trim()
                        ? validateDictionaryOverride(engine, row.term, ov)
                        : null;
                      return (
                        <div className={`dict-engine ${ov ? 'on' : ''}`} key={engine}>
                          <label className="dict-engine-name">
                            <input
                              type="checkbox"
                              checked={!!ov}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  const mode = dictionaryDefaultMode(engine);
                                  patchOverride(row.id, engine, {
                                    reading: '',
                                    mode,
                                    script: dictionaryDefaultScript(engine, mode),
                                  });
                                } else {
                                  patchOverride(row.id, engine, null);
                                }
                              }}
                            />
                            {DICTIONARY_ENGINE_LABEL[engine]}
                          </label>
                          {ov ? (
                            <div className="dict-engine-fields">
                              <select
                                className="synth-input dict-select"
                                value={ov.mode}
                                aria-label={`${DICTIONARY_ENGINE_LABEL[engine]} 模式`}
                                onChange={(e) => patchOverride(row.id, engine, { mode: e.target.value as DictionaryMode })}
                              >
                                {modes.map((m) => (
                                  <option key={m} value={m}>{dictionaryModeLabel(m)}</option>
                                ))}
                              </select>
                              {scripts.length > 1 && (
                                <select
                                  className="synth-input dict-select"
                                  value={ov.script}
                                  aria-label={`${DICTIONARY_ENGINE_LABEL[engine]} 发音类型`}
                                  onChange={(e) => patchOverride(row.id, engine, { script: e.target.value as DictionaryScript })}
                                >
                                  {scripts.map((s) => (
                                    <option key={s} value={s}>{dictionaryScriptLabel(s)}</option>
                                  ))}
                                </select>
                              )}
                              <input
                                className="synth-input dict-reading"
                                value={ov.reading}
                                maxLength={200}
                                placeholder={readingPlaceholder(ov.script)}
                                aria-label={`${DICTIONARY_ENGINE_LABEL[engine]} 读法`}
                                spellCheck={false}
                                onChange={(e) => patchOverride(row.id, engine, { reading: e.target.value })}
                              />
                              {check && !check.ok && <span className="dict-err">{check.message}</span>}
                              {check?.ok && <span className="dict-ok">{check.output}</span>}
                            </div>
                          ) : (
                            <span className="dict-engine-off">—</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
