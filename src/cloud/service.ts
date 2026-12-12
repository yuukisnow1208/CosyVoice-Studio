import type {
  CloudCatalogVoice, CloudConfig, CloudEngineId, CloudErrorCode,
  CloudServiceStatus, CloudVoiceStatus,
} from '../types';

export interface CloudCatalogState {
  status: 'checking' | 'ready' | 'error';
  voices: CloudCatalogVoice[];
  fetchedAt: number;
  supported: boolean;
  message?: string;
  detail?: string;
  code?: CloudErrorCode;
  probe?: { id: string; status: CloudVoiceStatus; detail?: string };
}

export interface CloudVoiceProbe {
  status: CloudVoiceStatus;
  detail?: string;
}

export interface CloudServiceGate {
  state: CloudServiceStatus;
  provider: CloudEngineId;
  /** short reason from the provider, when there is one */
  message: string;
  detail?: string;
  code?: CloudErrorCode;
}

export function cloudProviderName(provider: CloudEngineId): string {
  if (provider === 'volc') return '火山引擎';
  if (provider === 'ali') return '百炼';
  return 'MiniMax';
}

/**
 * The API key is the service switch: without it the provider is not connected,
 * so the UI must not show a voice list or parameter entries. A saved key is
 * then verified by the account catalog request.
 */
export function cloudServiceGate(
  provider: CloudEngineId,
  cloud: CloudConfig | null,
  catalog: CloudCatalogState | undefined,
): CloudServiceGate {
  const name = cloudProviderName(provider);
  const bridge = typeof window !== 'undefined' ? window.studio?.cloud : undefined;
  if (!bridge) {
    return {
      state: 'no-key',
      provider,
      message: `需要在桌面版中接入 ${name} API`,
    };
  }
  if (!cloud?.secrets?.[provider]?.set) {
    return {
      state: 'no-key',
      provider,
      message: `还没有接入 ${name} API`,
    };
  }
  if (!catalog || catalog.status === 'checking') {
    return {
      state: 'checking',
      provider,
      message: `正在验证 ${name} API 并读取账号音色…`,
    };
  }
  if (catalog.status === 'error') {
    return {
      state: 'error',
      provider,
      message: catalog.message || `${name} 服务暂不可用`,
      detail: catalog.detail,
      code: catalog.code,
    };
  }
  return {
    state: 'ready',
    provider,
    message: catalog.message || `${name} 已接入`,
    detail: catalog.detail,
    code: catalog.code,
  };
}

export function voiceStatusKey(provider: CloudEngineId, voiceId: string): string {
  return `${provider}:${voiceId}`;
}
