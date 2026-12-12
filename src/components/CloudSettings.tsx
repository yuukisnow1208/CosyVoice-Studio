import { useEffect, useState } from 'react';
import { Cloud, Loader2 } from 'lucide-react';
import { useStudio } from '../store';
import { Dropdown } from './Dropdown';
import { HelpTip } from './HelpTip';
import { CLOUD_PREFS_DEFAULT } from '../../electron/cloud/contract';
import type {
  AliRegion, AsrKeyMode, CloudProvider, CloudTestRequest, DeepseekModel, MinimaxRegion,
} from '../types';

interface TestState {
  busy: boolean;
  /** undefined = nothing shown yet; true/false colour the result line */
  ok?: boolean;
  message: string;
  detail?: string;
}

const EMPTY_TEST: TestState = { busy: false, message: '' };

const PROVIDERS: { id: CloudProvider; title: string; sub: string; url: string }[] = [
  {
    id: 'deepseek',
    title: 'DeepSeek（AI 润色）',
    sub: '用于 AI 润色：改写措辞并插入当前引擎能识别的语气标签。',
    url: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'volc',
    title: '火山引擎 豆包语音（Seed-TTS 3.0）',
    sub: '在豆包语音控制台「API Key 管理」创建；Seed-TTS 3.0 只需要 API Key，不需要 App ID 或 Access Token',
    url: 'https://console.volcengine.com/speech/new/setting/apikeys',
  },
  {
    id: 'ali',
    title: '阿里云百炼（Qwen-Audio-TTS）',
    sub: '在所选地域的百炼控制台创建 API Key，复刻音色需要与模型匹配。',
    url: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
  },
  {
    id: 'minimax',
    title: 'MiniMax 语音（Speech 02 / 2.8）',
    sub: '在 MiniMax 开放平台创建 API Key；GroupId 可选，填写后按分组计费与统计',
    url: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
  },
];

const DEEPSEEK_MODELS: { value: DeepseekModel; label: string }[] = [
  { value: 'deepseek-flash', label: '快速（推荐）' },
  { value: 'deepseek-v4-pro', label: '高质量' },
];

const ALI_REGIONS: { value: AliRegion; label: string }[] = [
  { value: 'cn-beijing', label: '北京' },
  { value: 'ap-southeast-1', label: '新加坡' },
  { value: 'eu-central-1', label: '法兰克福' },
];

const MINIMAX_REGIONS: { value: MinimaxRegion; label: string }[] = [
  { value: 'cn', label: '国内（minimax.chat）' },
  { value: 'intl', label: '海外（minimaxi.chat）' },
];

const ASR_KEY_MODES: { value: AsrKeyMode; label: string }[] = [
  { value: 'reuse', label: '复用百炼 Key（推荐）' },
  { value: 'custom', label: '单独填写 Key' },
];

const ASR_KEY_URL = 'https://bailian.console.aliyun.com/?tab=model#/api-key';

/** Same rule as electron/cloud/secrets.ts; empty means the default space. */
const WORKSPACE_RE = /^[A-Za-z0-9-]{1,64}$/;
const WORKSPACE_BAD = '业务空间 ID 只能包含字母、数字和连字符';

const GROUP_ID_RE = /^\d{1,32}$/;
const GROUP_ID_BAD = 'GroupId 只能包含数字';

function groupIdProblem(value: string): string {
  const v = value.trim();
  return v === '' || GROUP_ID_RE.test(v) ? '' : GROUP_ID_BAD;
}

function workspaceProblem(value: string): string {
  const v = value.trim();
  return v === '' || WORKSPACE_RE.test(v) ? '' : WORKSPACE_BAD;
}

/**
 * 设置 · 云端服务 — the key store, endpoint preferences and connection test
 * for the three cloud providers. Keys only ever travel into the main process
 * through setCloudSecret; this page never reads or renders the value back.
 */
export function CloudSettings() {
  const {
    cloud, refreshCloud, setCloudSecret, setCloudPrefs, testCloud,
    testAsr: runAsrTest, volcParams, aliParams, minimaxParams,
  } = useStudio();
  const [drafts, setDrafts] = useState<Record<CloudProvider, string>>({
    deepseek: '', volc: '', ali: '', minimax: '',
  });
  const [tests, setTests] = useState<Record<CloudProvider, TestState>>({
    deepseek: { ...EMPTY_TEST }, volc: { ...EMPTY_TEST }, ali: { ...EMPTY_TEST }, minimax: { ...EMPTY_TEST },
  });
  const prefs = cloud?.prefs ?? CLOUD_PREFS_DEFAULT;
  const [workspace, setWorkspace] = useState(prefs.aliWorkspace);
  const [wsError, setWsError] = useState('');
  const [groupId, setGroupId] = useState(prefs.minimaxGroupId);
  const [groupIdError, setGroupIdError] = useState('');
  const [asrDraft, setAsrDraft] = useState('');
  const [asrTest, setAsrTest] = useState<TestState>({ ...EMPTY_TEST });
  const [asrPrefsError, setAsrPrefsError] = useState('');

  // the first visit may land before bootstrap finished its cloud:config call
  useEffect(() => {
    if (!cloud) void refreshCloud();
  }, [cloud, refreshCloud]);

  // a config refresh (save / clear) is authoritative for the business space
  useEffect(() => { setWorkspace(prefs.aliWorkspace); }, [prefs.aliWorkspace]);
  useEffect(() => { setGroupId(prefs.minimaxGroupId); }, [prefs.minimaxGroupId]);

  // typing pauses also persist: a user may never blur the field before closing
  // the window, and the workspace id is part of the endpoint resolution.
  // Invalid ids are not sent at all — the inline error already explains why.
  useEffect(() => {
    const value = workspace.trim();
    if (workspaceProblem(value) || value === prefs.aliWorkspace) return;
    const t = setTimeout(() => {
      void setCloudPrefs({ aliWorkspace: value }).then((r) => {
        if (!r.ok) setWsError(r.message || '业务空间 ID 保存失败');
        else setWsError('');
      });
    }, 500);
    return () => clearTimeout(t);
  }, [workspace, prefs.aliWorkspace, setCloudPrefs]);

  useEffect(() => {
    const value = groupId.trim();
    if (groupIdProblem(value) || value === prefs.minimaxGroupId) return;
    const t = setTimeout(() => {
      void setCloudPrefs({ minimaxGroupId: value }).then((r) => {
        if (!r.ok) setGroupIdError(r.message || 'GroupId 保存失败');
        else setGroupIdError('');
      });
    }, 500);
    return () => clearTimeout(t);
  }, [groupId, prefs.minimaxGroupId, setCloudPrefs]);

  const patchTest = (id: CloudProvider, patch: Partial<TestState>) => {
    setTests((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  };

  const save = async (id: CloudProvider) => {
    const value = drafts[id].trim();
    if (!value) return;
    patchTest(id, { busy: true, message: '', ok: undefined, detail: undefined });
    const r = await setCloudSecret(id, value);
    if (!r.ok) {
      // keep the draft: the key was not stored, so re-typing it would be lost
      patchTest(id, { busy: false, ok: false, message: r.message });
      return;
    }
    setDrafts((prev) => ({ ...prev, [id]: '' }));
    const encryption = useStudio.getState().cloud?.encryption;
    patchTest(id, {
      busy: false,
      ok: true,
      message: encryption ? '已保存，已加密存放在本机' : '已保存，仅本次运行有效',
    });
  };

  const clear = async (id: CloudProvider) => {
    patchTest(id, { busy: true, message: '', ok: undefined, detail: undefined });
    const r = await setCloudSecret(id, null);
    if (!r.ok) {
      patchTest(id, { busy: false, ok: false, message: r.message });
      return;
    }
    setDrafts((prev) => ({ ...prev, [id]: '' }));
    patchTest(id, { busy: false, ok: true, message: '已清除本机保存的 Key' });
  };

  const testReq = (id: CloudProvider): CloudTestRequest => {
    if (id === 'deepseek') return { provider: 'deepseek' };
    if (id === 'volc') return { provider: 'volc', voiceId: volcParams.voiceId };
    if (id === 'minimax') {
      return { provider: 'minimax', voiceId: minimaxParams.voiceId, model: minimaxParams.model };
    }
    return { provider: 'ali', model: aliParams.model, voice: aliParams.voice };
  };

  const test = async (id: CloudProvider) => {
    patchTest(id, { busy: true, message: '', ok: undefined, detail: undefined });
    const r = await testCloud(testReq(id));
    patchTest(id, { busy: false, ok: r.ok, message: r.message, detail: r.detail });
  };

  const commitWorkspace = async () => {
    const value = workspace.trim();
    const problem = workspaceProblem(value);
    if (problem) {
      setWsError(problem);
      return;
    }
    setWsError('');
    if (value === prefs.aliWorkspace) return;
    const r = await setCloudPrefs({ aliWorkspace: value });
    if (!r.ok) setWsError(r.message || '业务空间 ID 保存失败');
  };

  const asrSecret = cloud?.secrets.asr;
  const aliSecret = cloud?.secrets.ali;
  const asrCustom = prefs.asrKeyMode === 'custom';
  const asrRegion = ALI_REGIONS.find((r) => r.value === prefs.aliRegion)?.label ?? prefs.aliRegion;
  const asrRegionOk = prefs.aliRegion !== 'eu-central-1';

  const patchAsrTest = (patch: Partial<TestState>) => {
    setAsrTest((prev) => ({ ...prev, ...patch }));
  };

  const changeAsrMode = async (mode: AsrKeyMode) => {
    setAsrPrefsError('');
    patchAsrTest({ busy: false, message: '', ok: undefined, detail: undefined });
    const r = await setCloudPrefs({ asrKeyMode: mode });
    if (!r.ok) setAsrPrefsError(r.message || '语音识别设置保存失败');
  };

  const saveAsr = async () => {
    const value = asrDraft.trim();
    if (!value) return;
    patchAsrTest({ busy: true, message: '', ok: undefined, detail: undefined });
    const r = await setCloudSecret('asr', value);
    if (!r.ok) {
      patchAsrTest({ busy: false, ok: false, message: r.message });
      return;
    }
    setAsrDraft('');
    const encryption = useStudio.getState().cloud?.encryption;
    patchAsrTest({
      busy: false,
      ok: true,
      message: encryption ? '已保存，已加密存放在本机' : '已保存，仅本次运行有效',
    });
  };

  const clearAsr = async () => {
    patchAsrTest({ busy: true, message: '', ok: undefined, detail: undefined });
    const r = await setCloudSecret('asr', null);
    if (!r.ok) {
      patchAsrTest({ busy: false, ok: false, message: r.message });
      return;
    }
    setAsrDraft('');
    patchAsrTest({ busy: false, ok: true, message: '已清除本机保存的语音识别 Key' });
  };

  const testAsrConnection = async () => {
    patchAsrTest({ busy: true, message: '', ok: undefined, detail: undefined });
    if (!asrRegionOk) {
      patchAsrTest({
        busy: false,
        ok: false,
        message: '法兰克福地域暂不支持语音识别，请把百炼地域切换到北京或新加坡',
      });
      return;
    }
    const r = await runAsrTest();
    patchAsrTest({ busy: false, ok: r.ok, message: r.message, detail: r.detail });
  };

  return (
    <div className="set-block" id="cloud-settings">
      <div className="set-block-head">
        <span className="set-block-icon"><Cloud size={20} /></span>
        <div>
          <div className="set-block-title">
            <b>云端服务</b>
            <HelpTip
              label="云端服务：查看说明"
              text="填写 Key 后可在合成页把引擎切换到火山、百炼或 MiniMax。Key 只保存在本机，不会随音频或历史记录上传；费用由对应的云账号按量结算。"
            />
          </div>
          <span>可选 · 配置后可在合成页使用云端引擎与 AI 润色</span>
        </div>
      </div>

      <div className="cloud-cards">
        {PROVIDERS.map((p) => {
          const secret = cloud?.secrets[p.id];
          const st = tests[p.id];
          return (
            <div className="set-card cloud-card" key={p.id}>
              <div className="set-row">
                <div className="set-row-txt">
                  <b>{p.title}</b>
                  <span>{p.sub}</span>
                </div>
                <div className="set-row-ctl">
                  <button
                    className="cs-text sm cloud-link"
                    onClick={() => { void window.studio?.app.openExternal(p.url); }}
                  >
                    获取 API Key
                  </button>
                </div>
              </div>

              <div className="set-row cloud-key-row">
                <input
                  className="synth-input cloud-key-input"
                  type="password"
                  value={drafts[p.id]}
                  placeholder={secret?.set ? `已保存 ${secret.hint}` : '粘贴 API Key'}
                  aria-label={`${p.title} API Key`}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter') void save(p.id); }}
                />
                <div className="set-row-ctl">
                  <button
                    className="cs-tonal sm"
                    disabled={st.busy || !drafts[p.id].trim()}
                    onClick={() => void save(p.id)}
                  >
                    保存
                  </button>
                  {secret?.set && (
                    <button className="cs-text sm" disabled={st.busy} onClick={() => void clear(p.id)}>
                      清除
                    </button>
                  )}
                  <button className="cs-ghost sm" disabled={st.busy} onClick={() => void test(p.id)}>
                    {st.busy ? <><Loader2 size={16} className="spin" />测试中…</> : '测试连接'}
                  </button>
                </div>
              </div>

              {st.message && (
                <div className={`cloud-test ${st.ok === true ? 'ok' : st.ok === false ? 'bad' : ''}`}>
                  <span>{st.message}</span>
                  {st.detail && <em>{st.detail}</em>}
                </div>
              )}

              {p.id === 'deepseek' && (
                <div className="set-row">
                  <div className="set-row-txt">
                    <b>润色模型</b>
                    <span>快速模型响应更快，高质量模型改写更自然</span>
                  </div>
                  <div className="set-row-ctl">
                    <Dropdown
                      value={prefs.deepseekModel}
                      ariaLabel="DeepSeek 润色模型"
                      options={DEEPSEEK_MODELS}
                      onChange={(v) => void setCloudPrefs({ deepseekModel: v as DeepseekModel })}
                    />
                  </div>
                </div>
              )}

              {p.id === 'ali' && (
                <>
                  <div className="set-row">
                    <div className="set-row-txt">
                      <b>地域</b>
                      <span>北京与新加坡的 Key 不通用；法兰克福需要填写业务空间 ID</span>
                    </div>
                    <div className="set-row-ctl">
                      <Dropdown
                        value={prefs.aliRegion}
                        ariaLabel="百炼地域"
                        options={ALI_REGIONS}
                        onChange={(v) => void setCloudPrefs({ aliRegion: v as AliRegion })}
                      />
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="set-row-txt">
                      <b>业务空间 ID</b>
                      <span>可选；法兰克福必填。北京与新加坡的 Key 不通用</span>
                    </div>
                    <div className="set-row-ctl">
                      <input
                        className="synth-input cloud-ws-input"
                        value={workspace}
                        placeholder="留空则使用默认空间"
                        aria-label="业务空间 ID"
                        spellCheck={false}
                        onChange={(e) => {
                          setWorkspace(e.target.value);
                          setWsError(workspaceProblem(e.target.value));
                        }}
                        onBlur={() => void commitWorkspace()}
                        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                      />
                    </div>
                  </div>
                  {wsError && <p className="cloud-hint bad cloud-ws-error">{wsError}</p>}
                </>
              )}

              {p.id === 'minimax' && (
                <>
                  <div className="set-row">
                    <div className="set-row-txt">
                      <b>地域</b>
                      <span>国内与海外的 Key 不通用，按账号所在区域选择</span>
                    </div>
                    <div className="set-row-ctl">
                      <Dropdown
                        value={prefs.minimaxRegion}
                        ariaLabel="MiniMax 地域"
                        options={MINIMAX_REGIONS}
                        onChange={(v) => void setCloudPrefs({ minimaxRegion: v as MinimaxRegion })}
                      />
                    </div>
                  </div>
                  <div className="set-row">
                    <div className="set-row-txt">
                      <b>GroupId</b>
                      <span>可选；只包含数字，留空则使用默认分组</span>
                    </div>
                    <div className="set-row-ctl">
                      <input
                        className="synth-input cloud-ws-input"
                        value={groupId}
                        placeholder="留空则使用默认分组"
                        aria-label="MiniMax GroupId"
                        inputMode="numeric"
                        spellCheck={false}
                        onChange={(e) => {
                          setGroupId(e.target.value);
                          setGroupIdError(groupIdProblem(e.target.value));
                        }}
                        onBlur={() => {
                          const value = groupId.trim();
                          if (groupIdProblem(value)) return;
                          setGroupIdError('');
                          if (value !== prefs.minimaxGroupId) {
                            void setCloudPrefs({ minimaxGroupId: value }).then((r) => {
                              if (!r.ok) setGroupIdError(r.message || 'GroupId 保存失败');
                            });
                          }
                        }}
                        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                      />
                    </div>
                  </div>
                  {groupIdError && <p className="cloud-hint bad cloud-ws-error">{groupIdError}</p>}
                </>
              )}
            </div>
          );
        })}

        <div className="set-card cloud-card" key="asr">
          <div className="set-row">
            <div className="set-row-txt">
              <b>语音识别（克隆文本稿）</b>
              <span>在克隆工作台自动识别样本语音的文字，使用阿里云百炼 Qwen3-ASR-Flash。</span>
            </div>
            <div className="set-row-ctl">
              <button
                className="cs-text sm cloud-link"
                onClick={() => { void window.studio?.app.openExternal(ASR_KEY_URL); }}
              >
                获取 API Key
              </button>
            </div>
          </div>

          <div className="set-row">
            <div className="set-row-txt">
              <b>Key 来源</b>
              <span>复用已保存的百炼 Key，或单独填写一个只用于识别的 Key</span>
            </div>
            <div className="set-row-ctl">
              <Dropdown
                value={prefs.asrKeyMode}
                ariaLabel="语音识别 Key 来源"
                options={ASR_KEY_MODES}
                onChange={(v) => void changeAsrMode(v as AsrKeyMode)}
              />
            </div>
          </div>

          {asrCustom ? (
            <div className="set-row cloud-key-row">
              <input
                className="synth-input cloud-key-input"
                type="password"
                value={asrDraft}
                placeholder={asrSecret?.set ? `已保存 ${asrSecret.hint}` : '粘贴只用于语音识别的 API Key'}
                aria-label="语音识别 API Key"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setAsrDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void saveAsr(); }}
              />
              <div className="set-row-ctl">
                <button
                  className="cs-tonal sm"
                  disabled={asrTest.busy || !asrDraft.trim()}
                  onClick={() => void saveAsr()}
                >
                  保存
                </button>
                {asrSecret?.set && (
                  <button className="cs-text sm" disabled={asrTest.busy} onClick={() => void clearAsr()}>
                    清除
                  </button>
                )}
                <button className="cs-ghost sm" disabled={asrTest.busy} onClick={() => void testAsrConnection()}>
                  {asrTest.busy ? <><Loader2 size={16} className="spin" />测试中…</> : '测试连接'}
                </button>
              </div>
            </div>
          ) : (
            <div className="set-row">
              <div className="set-row-txt">
                <b>百炼 Key</b>
                <span>{aliSecret?.set ? `已保存 ${aliSecret.hint}` : '尚未保存百炼 Key，请先在上方卡片填写'}</span>
              </div>
              <div className="set-row-ctl">
                <button className="cs-ghost sm" disabled={asrTest.busy} onClick={() => void testAsrConnection()}>
                  {asrTest.busy ? <><Loader2 size={16} className="spin" />测试中…</> : '测试连接'}
                </button>
              </div>
            </div>
          )}

          <div className="set-row">
            <div className="set-row-txt">
              <b>地域</b>
              <span>跟随百炼地域：{asrRegion}{prefs.aliWorkspace ? ` · 业务空间 ${prefs.aliWorkspace}` : ''}</span>
            </div>
          </div>

          {!asrRegionOk && (
            <p className="cloud-hint bad cloud-ws-error">
              法兰克福地域暂不支持 Qwen3-ASR-Flash，请在上方百炼卡片切换到北京或新加坡。
            </p>
          )}
          {asrPrefsError && <p className="cloud-hint bad cloud-ws-error">{asrPrefsError}</p>}

          {asrTest.message && (
            <div className={`cloud-test ${asrTest.ok === true ? 'ok' : asrTest.ok === false ? 'bad' : ''}`}>
              <span>{asrTest.message}</span>
              {asrTest.detail && <em>{asrTest.detail}</em>}
            </div>
          )}
        </div>
      </div>

      <div className="cloud-foot">
        <p>费用由你的云账号按量计费。Key 用 Windows 加密保存在本机，只在调用对应服务时发送。</p>
        <p>语音识别只在克隆工作台点击「自动识别文字」时上传音频，不会在后台自动识别。</p>
        {cloud && !cloud.encryption && (
          <p className="cloud-warn">本机不支持加密存储，Key 只在本次运行有效</p>
        )}
      </div>
    </div>
  );
}