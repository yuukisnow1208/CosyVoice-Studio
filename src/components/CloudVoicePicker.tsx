import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Loader2, Pause, Play, RefreshCw, Search, X } from 'lucide-react';
import { useStudio } from '../store';
import { CoverArt, coverTint } from '../art';
import { Dropdown } from './Dropdown';
import { ModalMask } from './ModalMask';
import {
  ALI_MODELS, MINIMAX_MODELS, MINIMAX_VOICES, VOLC_CATEGORIES, VOLC_VOICES,
  langLabel, voicesForAli,
} from '../cloud/catalog';
import type { CloudVoice } from '../cloud/catalog';
import { buildWavBlob } from '../cloud/engines';
import { hashHue, voiceTags } from '../cloud/voiceMeta';
import { cloudEngineShort } from '../cloud/engines';
import { voiceStatusKey } from '../cloud/service';
import type {
  AliModel, AliParams, CloudAuditionRequest, CloudCatalogVoice, CloudVoiceStatus,
  MinimaxModel, MinimaxParams, Voice, VolcParams,
} from '../types';
import { useShallow } from 'zustand/react/shallow';

type PickerVoice = CloudVoice & {
  source: 'official' | 'account' | 'local';
  status?: CloudVoiceStatus;
  probeDetail?: string;
  model?: AliModel;
  kind?: CloudCatalogVoice['kind'];
};

function CloudTile({ v, sub, on, status, audition, onSelect, onAudition, disabled, busy, badge: badgeText }: {
  v: CloudVoice;
  sub?: string;
  on: boolean;
  status?: CloudVoiceStatus;
  audition: 'idle' | 'busy' | 'playing';
  onSelect(): void;
  onAudition?(): void;
  disabled?: boolean;
  busy?: boolean;
  badge?: string;
}) {
  const hue = hashHue(v.id);
  const badge = badgeText ?? (status === 'denied' ? '无权限' : status === 'missing' ? '不存在' : '');
  return (
    <div className={`voice-pick-cell${on ? ' on' : ''}`}>
      <button
        role="option"
        aria-selected={on}
        className={`voice-pick-tile ${on ? 'on' : ''}`}
        title={v.desc || v.id}
        disabled={disabled}
        onClick={onSelect}
      >
        <span className="voice-pick-art" style={coverTint(hue)}>
          <CoverArt name={v.name} hue={hue} kind="rings" />
        </span>
        <span className="voice-pick-meta">
          <b>{v.name}{badge && <em className="voice-pick-badge">{badge}</em>}</b>
          <span>{sub ?? voiceTags(v)}</span>
        </span>
        {busy
          ? <span className="voice-pick-check"><Loader2 size={14} className="spin" /></span>
          : on && <span className="voice-pick-check"><Check size={14} strokeWidth={3} /></span>}
      </button>
      {onAudition && (
        <button
          type="button"
          className={`voice-pick-audition ${audition}`}
          onClick={(e) => { e.stopPropagation(); onAudition(); }}
          aria-label={audition === 'busy' ? `取消试听 ${v.name}` : audition === 'playing' ? `停止试听 ${v.name}` : `试听 ${v.name}`}
          title={audition === 'busy' ? '取消试听' : audition === 'playing' ? '停止试听' : '云端试听（会计费）'}
        >
          {audition === 'busy'
            ? <Loader2 size={14} className="spin" />
            : audition === 'playing' ? <Pause size={14} /> : <Play size={14} />}
        </button>
      )}
    </div>
  );
}

function toPcm16(bytes: Uint8Array): Int16Array {
  const count = Math.floor(bytes.byteLength / 2);
  const out = new Int16Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
  for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

/**
 * Cloud voice library. The account API is authoritative: only connected,
 * verified accounts reach this overlay. Official rows that the provider
 * cannot enumerate (Volc) stay visible but are marked unverified until a
 * real audition proves otherwise.
 */
export function CloudVoicePicker({ onClose }: { onClose(): void }) {
  const {
    engine, volcParams, aliParams, minimaxParams,
    cloudVoices, cloudCatalogs, cloudVoiceStatus,
    loadCloudCatalog, auditionCloudVoice, cancelCloudAudition,
    setVolcParams, setAliParams, setMinimaxParams,
    voices, bindVoiceToCloud, showDialog,
  } = useStudio(useShallow((s) => ({ engine: s.engine, volcParams: s.volcParams, aliParams: s.aliParams, minimaxParams: s.minimaxParams, cloudVoices: s.cloudVoices, cloudCatalogs: s.cloudCatalogs, cloudVoiceStatus: s.cloudVoiceStatus, loadCloudCatalog: s.loadCloudCatalog, auditionCloudVoice: s.auditionCloudVoice, cancelCloudAudition: s.cancelCloudAudition, setVolcParams: s.setVolcParams, setAliParams: s.setAliParams, setMinimaxParams: s.setMinimaxParams, voices: s.voices, bindVoiceToCloud: s.bindVoiceToCloud, showDialog: s.showDialog })));
  const isVolc = engine === 'volc';
  const isAli = engine === 'ali';
  const isMinimax = engine === 'minimax';
  const provider = isVolc ? 'volc' : isAli ? 'ali' : 'minimax';
  const catalog = cloudCatalogs[provider];
  const account = catalog?.voices ?? [];
  const [search, setSearch] = useState('');
  const [gender, setGender] = useState('');
  const [lang, setLang] = useState('');
  const [category, setCategory] = useState('');
  const [custom, setCustom] = useState('');
  const [auditionBusy, setAuditionBusy] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [auditionError, setAuditionError] = useState('');
  const [bindBusy, setBindBusy] = useState<string | null>(null);
  const [bindError, setBindError] = useState('');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const busyRef = useRef<{ id: string; reqId: string } | null>(null);
  const cacheRef = useRef(new Map<string, string>());

  const selectedId = isVolc
    ? volcParams.voiceId
    : isAli ? aliParams.voice : minimaxParams.voiceId;
  const modelHint = isAli
    ? ALI_MODELS.find((m) => m.id === aliParams.model)?.hint ?? ''
    : isMinimax ? MINIMAX_MODELS.find((m) => m.id === minimaxParams.model)?.hint ?? '' : '';

  const staticMeta = useCallback((id: string): CloudVoice | undefined => {
    const list = isVolc ? VOLC_VOICES : isAli ? voicesForAli(aliParams.model) : MINIMAX_VOICES;
    return list.find((v) => v.id === id);
  }, [isVolc, isAli, aliParams.model]);

  const statusFor = useCallback((voice: Pick<PickerVoice, 'id' | 'source' | 'status'>): CloudVoiceStatus | undefined => {
    const probed = cloudVoiceStatus[voiceStatusKey(provider, voice.id)];
    if (probed) return probed.status;
    if (voice.status) return voice.status;
    return isVolc ? 'unverified' : voice.source === 'account' ? 'available' : undefined;
  }, [cloudVoiceStatus, provider, isVolc]);

  const enrich = useCallback((row: CloudCatalogVoice, localName?: string): PickerVoice => {
    const meta = staticMeta(row.id);
    return {
      id: row.id,
      name: localName || row.name || meta?.name || row.id,
      gender: row.gender || meta?.gender || '',
      langs: row.langs.length ? row.langs : meta?.langs ?? [],
      category: row.category || meta?.category || '',
      desc: row.desc || meta?.desc || '',
      models: row.models ?? meta?.models,
      instruct: meta?.instruct,
      ssml: row.ssml ?? meta?.ssml,
      langHints: meta?.langHints,
      model: row.model,
      kind: row.kind,
      source: row.source === 'official' ? 'official' : 'account',
      status: row.status,
    };
  }, [staticMeta]);

  const accountRows = useMemo(
    () => account.map((row) => enrich(row)),
    [account, enrich],
  );

  const base: PickerVoice[] = useMemo(() => {
    if (isMinimax) {
      return accountRows.filter((v) => v.kind === 'system').map((v) => ({
        ...v,
        status: statusFor(v),
      }));
    }
    const official = isVolc ? VOLC_VOICES : voicesForAli(aliParams.model);
    return official.map((v) => ({
      ...v,
      source: 'official' as const,
      status: statusFor({ id: v.id, source: 'official' }),
    }));
  }, [isMinimax, accountRows, isVolc, aliParams.model, statusFor]);

  const sharedPicker = useCallback((voice: Voice, binding?: { id: string; model?: AliModel }): PickerVoice => ({
    id: binding?.id || `local:${voice.id}`,
    name: voice.name,
    gender: '',
    langs: [],
    category: '本地共用',
    desc: binding ? `${voice.name} · ${cloudEngineShort(provider)}` : voice.name,
    model: binding?.model,
    source: 'local',
    status: binding ? statusFor({ id: binding.id, source: 'local' }) : undefined,
  }), [provider, statusFor]);

  const sharedAll = useMemo(
    () => voices.filter((v) => v.source === 'user').sort((a, b) => a.name.localeCompare(b.name, 'zh')),
    [voices],
  );
  const sharedRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sharedAll
      .filter((voice) => !q
        || voice.name.toLowerCase().includes(q)
        || voice.id.toLowerCase().includes(q)
        || voice.tags.some((t) => t.toLowerCase().includes(q)))
      .map((voice) => ({ voice, binding: voice.bindings?.[provider] }));
  }, [sharedAll, provider, search]);
  const canonicalIds = useMemo(() => new Set(
    sharedAll.map((v) => v.bindings?.[provider]?.id).filter((id): id is string => !!id),
  ), [sharedAll, provider]);

  const mine: PickerVoice[] = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows: PickerVoice[] = [];
    const seen = new Set<string>();

    for (const rec of cloudVoices) {
      if (rec.engine !== provider) continue;
      if (canonicalIds.has(rec.id)) continue;
      const fromAccount = accountRows.find((v) => v.id === rec.id);
      const meta = staticMeta(rec.id);
      rows.push({
        id: rec.id,
        name: rec.name,
        gender: fromAccount?.gender || meta?.gender || '',
        langs: fromAccount?.langs || meta?.langs || [],
        category: '我的云端音色',
        desc: rec.model ? `绑定模型 ${rec.model}` : rec.id,
        models: fromAccount?.models ?? meta?.models,
        instruct: meta?.instruct,
        ssml: fromAccount?.ssml ?? meta?.ssml,
        langHints: meta?.langHints,
        model: rec.model ?? fromAccount?.model,
        kind: fromAccount?.kind ?? 'clone',
        source: 'local',
        status: statusFor({ id: rec.id, source: 'local', status: fromAccount?.status }),
      });
      seen.add(rec.id);
    }

    for (const id of canonicalIds) seen.add(id);
    for (const row of accountRows) {
      if (seen.has(row.id)) continue;
      if (isMinimax && row.kind === 'system') continue;
      if (!isMinimax && row.kind === 'system') continue;
      rows.push({ ...row, status: statusFor(row) });
      seen.add(row.id);
    }

    return rows
      .filter((v) => !q || v.name.toLowerCase().includes(q) || v.id.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  }, [cloudVoices, provider, accountRows, isMinimax, search, staticMeta, statusFor, canonicalIds]);

  const allRows = useMemo(() => [...base, ...mine], [base, mine]);
  const selectedShared = useMemo(() => {
    const voice = sharedAll.find((v) => v.bindings?.[provider]?.id === selectedId);
    return voice ? sharedPicker(voice, voice.bindings![provider]) : null;
  }, [sharedAll, provider, selectedId, sharedPicker]);
  const selectedRow = allRows.find((v) => v.id === selectedId) ?? selectedShared ?? undefined;
  const customRow: PickerVoice | null = selectedId && !selectedRow
    ? { id: selectedId, name: selectedId, gender: '', langs: [], category: '自定义', desc: '', source: 'official' }
    : null;

  const langs = useMemo(() => {
    const seen = new Set<string>();
    const out: { value: string; label: string }[] = [];
    for (const v of base) {
      for (const code of v.langs) {
        if (seen.has(code)) continue;
        seen.add(code);
        out.push({ value: code, label: langLabel(code) });
      }
    }
    return out;
  }, [base]);

  const activeLang = langs.some((l) => l.value === lang) ? lang : '';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const cat = isVolc ? category : '';
    const out = base.filter((v) => {
      if (q) {
        const hit = v.name.toLowerCase().includes(q)
          || v.id.toLowerCase().includes(q)
          || v.desc.toLowerCase().includes(q);
        if (!hit) return false;
      }
      if (gender && v.gender !== gender) return false;
      if (activeLang && !v.langs.includes(activeLang)) return false;
      if (cat && !v.category.split('/').map((s) => s.trim()).includes(cat)) return false;
      return true;
    });
    const sel = out.find((v) => v.id === selectedId);
    return sel && out[0]?.id !== selectedId
      ? [sel, ...out.filter((v) => v.id !== selectedId)]
      : out;
  }, [base, search, gender, activeLang, category, isVolc, selectedId]);

  useEffect(() => {
    if (!catalog) void loadCloudCatalog(provider);
  }, [catalog, provider, loadCloudCatalog]);

  const stopAudition = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audioRef.current = null;
    }
    setPlayingId(null);
    const busy = busyRef.current;
    busyRef.current = null;
    if (busy) {
      void cancelCloudAudition(busy.reqId);
      setAuditionBusy(null);
    }
  }, [cancelCloudAudition]);

  const close = useCallback(() => {
    stopAudition();
    onClose();
  }, [stopAudition, onClose]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      audioRef.current = null;
      const busy = busyRef.current;
      if (busy) void cancelCloudAudition(busy.reqId);
      for (const url of cacheRef.current.values()) URL.revokeObjectURL(url);
      cacheRef.current.clear();
    };
  }, [cancelCloudAudition]);

  const startPlayback = (url: string, id: string) => {
    audioRef.current?.pause();
    const audio = new Audio(url);
    audioRef.current = audio;
    setPlayingId(id);
    audio.onended = () => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setPlayingId(null);
      }
    };
    audio.onerror = () => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setPlayingId(null);
      }
      setAuditionError('试听音频无法播放');
    };
    void audio.play().catch(() => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setPlayingId(null);
      }
      setAuditionError('试听音频无法播放');
    });
  };

  const auditionParams = (v: PickerVoice): CloudAuditionRequest => {
    const reqId = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `au_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    if (isVolc) {
      const params: VolcParams = {
        ...volcParams,
        voiceId: v.id,
        speed: 1,
        volume: 1,
        pitch: 0,
        instructions: '',
        fidelityBoost: false,
        dialectBoost: false,
        similarityBoost: false,
        markdownFilter: false,
        inlineTags: false,
        silenceMs: 0,
        pronunciation: [],
        ssml: false,
        sessionId: '',
      };
      return { reqId, provider: 'volc', params };
    }
    if (isAli) {
      const model = v.model ?? aliParams.model;
      const params: AliParams = {
        ...aliParams,
        model,
        voice: v.id,
        rate: 1,
        pitch: 1,
        volume: 50,
        instruction: '',
        seed: null,
        languageHint: '',
        ssml: false,
        markdownFilter: false,
        pronunciation: [],
        replace: [],
      };
      return { reqId, provider: 'ali', params };
    }
    const params: MinimaxParams = {
      ...minimaxParams,
      voiceId: v.id,
      speed: 1,
      volume: 10,
      pitch: 0,
      emotion: '',
      languageBoost: 'auto',
    };
    return { reqId, provider: 'minimax', params };
  };

  const toggleAudition = async (v: PickerVoice) => {
    if (auditionBusy === v.id || playingId === v.id) {
      stopAudition();
      return;
    }
    stopAudition();
    setAuditionError('');
    const cacheKey = `${provider}:${v.id}:${isAli ? v.model ?? aliParams.model : minimaxParams.model}`;
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      startPlayback(cached, v.id);
      return;
    }

    const req = auditionParams(v);
    busyRef.current = { id: v.id, reqId: req.reqId };
    setAuditionBusy(v.id);
    const res = await auditionCloudVoice(req);
    const busy = busyRef.current;
    if (!busy || busy.reqId !== req.reqId) return;
    busyRef.current = null;
    setAuditionBusy(null);
    if (!res.ok) {
      if (res.code !== 'cancelled') setAuditionError(res.message);
      return;
    }
    const blob = buildWavBlob([toPcm16(res.pcm)], res.sampleRate);
    const url = URL.createObjectURL(blob);
    cacheRef.current.set(cacheKey, url);
    startPlayback(url, v.id);
  };

  const select = (v: PickerVoice) => {
    stopAudition();
    if (isVolc) setVolcParams({ voiceId: v.id });
    else if (isAli) setAliParams({ voice: v.id, model: v.model ?? aliParams.model });
    else setMinimaxParams({ voiceId: v.id });
    onClose();
  };

  const useCustom = () => {
    const id = custom.trim();
    if (!id) return;
    select({ id, name: id, gender: '', langs: [], category: '自定义', desc: '', source: 'official' });
  };

  const bindShared = async (voice: Voice) => {
    setBindError('');
    setBindBusy(voice.id);
    const res = await bindVoiceToCloud(voice.id, provider, isAli ? aliParams.model : undefined);
    setBindBusy(null);
    if (!res.ok) {
      setBindError(res.message);
      return;
    }
    stopAudition();
    if (!res.voiceId) return;
    if (isVolc) setVolcParams({ voiceId: res.voiceId });
    else if (isAli) setAliParams({ voice: res.voiceId, model: res.model ?? aliParams.model });
    else setMinimaxParams({ voiceId: res.voiceId });
    onClose();
  };

  const askBind = (voice: Voice) => {
    showDialog({
      tone: 'warn',
      title: `创建 ${cloudEngineShort(provider)} 云端副本`,
      message: `本地音色「${voice.name}」保留不变，另在 ${cloudEngineShort(provider)} 复刻一份云端音色，可能产生服务商费用。`,
      confirmLabel: '创建副本',
      cancelLabel: '取消',
      onConfirm: () => { void bindShared(voice); },
    });
  };

  const count = filtered.length + mine.length + sharedRows.length + (customRow ? 1 : 0);
  const selectedStatus = selectedRow ? statusFor(selectedRow) : undefined;
  const checking = catalog?.status === 'checking';

  return (
    <ModalMask className="ovl-mask voice-ovl no-chain" onClose={close} onClick={close}>
      <div
        className="voice-picker cloud-voice-picker"
        role="dialog"
        aria-modal="true"
        aria-label="选择音色"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="voice-pick-head">
          <b>选择音色</b>
          <span className="synth-count">{count} 个</span>
          <div className="voice-pick-search">
            <Search size={16} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索名称、ID 或描述"
              aria-label="搜索音色"
              spellCheck={false}
            />
            {search && (
              <button className="cs-iconbtn sm" aria-label="清除搜索" onClick={() => setSearch('')}>
                <X size={14} />
              </button>
            )}
          </div>
          <button
            className="cs-iconbtn"
            aria-label={isVolc ? '重新验证账号' : '刷新账号音色'}
            title={isVolc ? '重新验证当前音色' : '重新读取账号音色'}
            disabled={checking}
            onClick={() => void loadCloudCatalog(provider, true)}
          >
            <RefreshCw size={16} className={checking ? 'spin' : undefined} />
          </button>
          <button className="cs-iconbtn" aria-label="关闭" onClick={close}>
            <X size={18} />
          </button>
        </div>

        <div className="cloud-pick-toolbar">
          {!isVolc && (
            <div className="cloud-model">
              <Dropdown
                value={isAli ? aliParams.model : minimaxParams.model}
                ariaLabel="语音模型"
                options={isAli
                  ? ALI_MODELS.map((m) => ({ value: m.id, label: m.label }))
                  : MINIMAX_MODELS.map((m) => ({ value: m.id, label: m.label }))}
                onChange={(v) => {
                  if (isAli) setAliParams({ model: v as AliModel });
                  else setMinimaxParams({ model: v as MinimaxModel });
                }}
              />
              {modelHint && <p className="cloud-hint">{modelHint}</p>}
            </div>
          )}
          <div className="cloud-filters">
            <div className="cloud-filter">
              <span>性别</span>
              <Dropdown
                value={gender}
                ariaLabel="性别筛选"
                options={[
                  { value: '', label: '全部' },
                  { value: 'female', label: '女' },
                  { value: 'male', label: '男' },
                ]}
                onChange={setGender}
              />
            </div>
            <div className="cloud-filter">
              <span>语种</span>
              <Dropdown
                value={activeLang}
                ariaLabel="语种筛选"
                options={[{ value: '', label: '全部' }, ...langs]}
                onChange={setLang}
              />
            </div>
            {isVolc && (
              <div className="cloud-filter">
                <span>分类</span>
                <Dropdown
                  value={category}
                  ariaLabel="分类筛选"
                  options={[
                    { value: '', label: '全部' },
                    ...VOLC_CATEGORIES.map((c) => ({ value: c, label: c })),
                  ]}
                  onChange={setCategory}
                />
              </div>
            )}
          </div>
          {selectedStatus && selectedStatus !== 'available' && (
            <span className={`cloud-voice-state ${selectedStatus}`}>
              {selectedStatus === 'unverified'
                ? '当前音色未验证，点试听可确认权限'
                : selectedStatus === 'denied'
                  ? '当前音色无权限'
                  : selectedStatus === 'missing' ? '当前音色不存在' : '当前音色可能不可用'}
            </span>
          )}
        </div>

        {catalog?.message && (
          <p className={`cloud-catalog-note${selectedStatus === 'denied' ? ' bad' : ''}`}>{catalog.message}</p>
        )}
        {bindError && <p className="cloud-hint bad">{bindError}</p>}

        <div className="voice-pick-scroll no-chain" role="listbox" aria-label="云端音色">
          {sharedRows.length > 0 && (
            <section className="voice-pick-group">
              <h3>本地共用音色</h3>
              <div className="voice-pick-grid">
                {sharedRows.map(({ voice, binding }) => {
                  if (binding) {
                    const row = sharedPicker(voice, binding);
                    return (
                      <CloudTile
                        key={voice.id}
                        v={row}
                        sub={`已绑定 ${cloudEngineShort(provider)}${binding.model ? ` · ${binding.model}` : ''}`}
                        on={binding.id === selectedId}
                        status={statusFor({ id: row.id, source: row.source, status: row.status })}
                        audition={auditionBusy === row.id ? 'busy' : playingId === row.id ? 'playing' : 'idle'}
                        onSelect={() => select(row)}
                        onAudition={() => void toggleAudition(row)}
                      />
                    );
                  }
                  const row = sharedPicker(voice);
                  const busy = bindBusy === voice.id;
                  return (
                    <CloudTile
                      key={voice.id}
                      v={row}
                      sub="创建云端副本"
                      badge="未绑定"
                      on={false}
                      disabled={!!bindBusy}
                      busy={busy}
                      audition="idle"
                      onSelect={() => askBind(voice)}
                    />
                  );
                })}
              </div>
            </section>
          )}
          {customRow && (
            <section className="voice-pick-group">
              <h3>当前自定义音色</h3>
              <div className="voice-pick-grid">
                <CloudTile
                  v={customRow}
                  sub={`自定义音色 · ${cloudEngineShort(provider)}`}
                  on
                  audition={auditionBusy === customRow.id ? 'busy' : playingId === customRow.id ? 'playing' : 'idle'}
                  onSelect={() => select(customRow)}
                  onAudition={() => void toggleAudition(customRow)}
                />
              </div>
            </section>
          )}
          {mine.length > 0 && (
            <section className="voice-pick-group">
              <h3>{isVolc ? '我的云端音色（本机）' : '我的云端音色'}</h3>
              <div className="voice-pick-grid">
                {mine.map((v) => (
                  <CloudTile
                    key={v.id}
                    v={v}
                    sub={v.model ? `已绑定 ${v.model}` : `${v.category} · ${cloudEngineShort(provider)}`}
                    on={v.id === selectedId}
                    status={statusFor(v)}
                    audition={auditionBusy === v.id ? 'busy' : playingId === v.id ? 'playing' : 'idle'}
                    onSelect={() => select(v)}
                    onAudition={() => void toggleAudition(v)}
                  />
                ))}
              </div>
            </section>
          )}
          <section className="voice-pick-group">
            <h3>{isVolc ? '火山官方音色' : isAli ? '百炼官方音色' : 'MiniMax 账号音色'}</h3>
            <div className="voice-pick-grid">
              {filtered.map((v) => (
                <CloudTile
                  key={v.id}
                  v={v}
                  on={v.id === selectedId}
                  status={statusFor(v)}
                  audition={auditionBusy === v.id ? 'busy' : playingId === v.id ? 'playing' : 'idle'}
                  onSelect={() => select(v)}
                  onAudition={() => void toggleAudition(v)}
                />
              ))}
            </div>
            {filtered.length === 0 && (
              <p className="synth-empty">
                {base.length === 0
                  ? isVolc ? '账号音色无法枚举，可先在下方填写音色 ID。' : '账号里还没有可用的系统音色。'
                  : '没有匹配的音色，换个筛选条件试试。'}
              </p>
            )}
          </section>
        </div>

        <div className="cloud-pick-foot">
          <span className="cloud-pick-label">自定义音色</span>
          <input
            className="synth-input"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') useCustom(); }}
            placeholder="填写复刻或设计音色的 ID"
            aria-label="自定义音色 ID"
            spellCheck={false}
          />
          <button className="cs-tonal sm" disabled={!custom.trim()} onClick={useCustom}>
            使用
          </button>
          <p className={`cloud-hint${auditionError ? ' bad' : ''}`}>
            {auditionError || (isVolc
              ? '试听会真实调用一次云端合成；只有试听或合成成功的音色才代表当前账号有权限。'
              : isAli
                ? '复刻/设计音色必须与所选模型一致；试听会调用一次云端合成。'
                : '试听会调用一次云端合成，并按字符计费。')}
          </p>
        </div>
      </div>
    </ModalMask>
  );
}
