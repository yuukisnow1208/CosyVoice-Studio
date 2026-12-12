// Encrypted secret store for the cloud features (0.4.0).
//
// The store is deliberately Electron-free: it takes a `Cipher` so the tests can
// use a reversible fake. `electronCipher()` wraps safeStorage and is imported
// lazily, because in a plain Node test require('electron') returns a path string
// and must never be touched at import time.
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  AliRegion,
  AsrKeyMode,
  AsrProvider,
  CloudConfig,
  CloudPrefs,
  CloudProvider,
  DeepseekModel,
  MinimaxRegion,
  SecretId,
  SecretState,
} from './contract';
import { CLOUD_PREFS_DEFAULT } from './contract';
import { CloudError, maskSecret } from './core';

export interface Cipher {
  available(): boolean;
  encrypt(s: string): string;
  decrypt(b64: string): string;
}

export interface SecretStore {
  config(): CloudConfig;
  get(id: SecretId): string | null;
  set(id: SecretId, value: string | null): CloudConfig;
  setPrefs(patch: Partial<CloudPrefs>): CloudConfig;
  prefs(): CloudPrefs;
}

const PROVIDERS: readonly CloudProvider[] = ['deepseek', 'volc', 'ali', 'minimax'];
const SECRET_IDS: readonly SecretId[] = [...PROVIDERS, 'asr'];
const ASR_PROVIDERS: readonly AsrProvider[] = ['ali'];
const ASR_KEY_MODES: readonly AsrKeyMode[] = ['reuse', 'custom'];

const DEEPSEEK_MODELS: readonly DeepseekModel[] = ['deepseek-flash', 'deepseek-v4-pro'];
const ALI_REGIONS: readonly AliRegion[] = ['cn-beijing', 'ap-southeast-1', 'eu-central-1'];
const MINIMAX_REGIONS: readonly MinimaxRegion[] = ['cn', 'intl'];
const WORKSPACE_RE = /^[A-Za-z0-9-]{1,64}$/;
const GROUP_ID_RE = /^\d{1,32}$/;

const MAX_KEY_LENGTH = 512;
const BAD_KEY = 'Key 格式不对';

/** The on-disk shape. `v` exists so a future change can migrate deliberately. */
interface StoredFile {
  v: 1;
  secrets: Partial<Record<SecretId, string>>;
  prefs: CloudPrefs;
}

function copyPrefs(prefs: CloudPrefs): CloudPrefs {
  return { ...prefs };
}

function isPrefs(value: unknown): value is Partial<CloudPrefs> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validate and merge a partial prefs patch. Throws CloudError(bad_request) for
 * any invalid field; callers can pass one field at a time.
 */
function mergePrefs(current: CloudPrefs, patch: Partial<CloudPrefs>): CloudPrefs {
  if (!isPrefs(patch)) throw new CloudError('bad_request', '设置格式不对');
  const next = copyPrefs(current);

  if (patch.deepseekModel !== undefined) {
    if (!DEEPSEEK_MODELS.includes(patch.deepseekModel)) {
      throw new CloudError('bad_request', '模型选择不对');
    }
    next.deepseekModel = patch.deepseekModel;
  }

  if (patch.aliRegion !== undefined) {
    if (!ALI_REGIONS.includes(patch.aliRegion)) {
      throw new CloudError('bad_request', '地域选择不对');
    }
    next.aliRegion = patch.aliRegion;
  }

  if (patch.aliWorkspace !== undefined) {
    const workspace = patch.aliWorkspace;
    if (typeof workspace !== 'string' || (workspace !== '' && !WORKSPACE_RE.test(workspace))) {
      throw new CloudError('bad_request', '业务空间 ID 格式不对');
    }
    next.aliWorkspace = workspace;
  }

  if (patch.asrProvider !== undefined) {
    if (!ASR_PROVIDERS.includes(patch.asrProvider)) {
      throw new CloudError('bad_request', '语音识别服务选择不对');
    }
    next.asrProvider = patch.asrProvider;
  }

  if (patch.asrKeyMode !== undefined) {
    if (!ASR_KEY_MODES.includes(patch.asrKeyMode)) {
      throw new CloudError('bad_request', '语音识别 Key 方式不对');
    }
    next.asrKeyMode = patch.asrKeyMode;
  }

  if (patch.minimaxRegion !== undefined) {
    if (!MINIMAX_REGIONS.includes(patch.minimaxRegion)) {
      throw new CloudError('bad_request', 'MiniMax 地域选择不对');
    }
    next.minimaxRegion = patch.minimaxRegion;
  }

  if (patch.minimaxGroupId !== undefined) {
    const groupId = patch.minimaxGroupId;
    if (typeof groupId !== 'string' || (groupId !== '' && !GROUP_ID_RE.test(groupId))) {
      throw new CloudError('bad_request', 'GroupId 只能包含数字');
    }
    next.minimaxGroupId = groupId;
  }

  return next;
}

/** Field-by-field recovery of a stored prefs object; bad fields keep the default. */
function recoverPrefs(value: unknown): CloudPrefs {
  const prefs = copyPrefs(CLOUD_PREFS_DEFAULT);
  if (!isPrefs(value)) return prefs;
  if (DEEPSEEK_MODELS.includes(value.deepseekModel as DeepseekModel)) {
    prefs.deepseekModel = value.deepseekModel as DeepseekModel;
  }
  if (ALI_REGIONS.includes(value.aliRegion as AliRegion)) {
    prefs.aliRegion = value.aliRegion as AliRegion;
  }
  if (
    typeof value.aliWorkspace === 'string' &&
    (value.aliWorkspace === '' || WORKSPACE_RE.test(value.aliWorkspace))
  ) {
    prefs.aliWorkspace = value.aliWorkspace;
  }
  if (ASR_PROVIDERS.includes(value.asrProvider as AsrProvider)) {
    prefs.asrProvider = value.asrProvider as AsrProvider;
  }
  if (ASR_KEY_MODES.includes(value.asrKeyMode as AsrKeyMode)) {
    prefs.asrKeyMode = value.asrKeyMode as AsrKeyMode;
  }
  if (MINIMAX_REGIONS.includes(value.minimaxRegion as MinimaxRegion)) {
    prefs.minimaxRegion = value.minimaxRegion as MinimaxRegion;
  }
  if (
    typeof value.minimaxGroupId === 'string' &&
    (value.minimaxGroupId === '' || GROUP_ID_RE.test(value.minimaxGroupId))
  ) {
    prefs.minimaxGroupId = value.minimaxGroupId;
  }
  return prefs;
}

export function createSecretStore(o: { file: string; cipher: Cipher }): SecretStore {
  const file = o.file;
  const cipher = o.cipher;

  /** Plaintext secrets for this process. Never leaves the main process. */
  const values: Partial<Record<SecretId, string>> = {};
  /** Raw ciphertexts read from disk, preserved untouched when encryption is unavailable. */
  const storedSecrets: Partial<Record<SecretId, string>> = {};
  let prefs: CloudPrefs = copyPrefs(CLOUD_PREFS_DEFAULT);

  const canEncrypt = (): boolean => {
    try {
      return cipher.available() === true;
    } catch {
      return false;
    }
  };

  // ---------------------------------------------------------------- load

  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredFile> | null;
    if (parsed && typeof parsed === 'object' && parsed.v === 1) {
      prefs = recoverPrefs(parsed.prefs);
      const stored = parsed.secrets;
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        for (const id of SECRET_IDS) {
          const ciphertext = stored[id];
          if (typeof ciphertext === 'string' && ciphertext !== '') {
            storedSecrets[id] = ciphertext;
          }
        }
        if (canEncrypt()) {
          for (const id of SECRET_IDS) {
            const ciphertext = storedSecrets[id];
            if (typeof ciphertext !== 'string' || ciphertext === '') continue;
            try {
              const value = cipher.decrypt(ciphertext).trim();
              if (value) values[id] = value;
            } catch {
              // A single corrupt entry must not take the whole store down.
            }
          }
        }
      }
    }
  } catch {
    // Missing, unreadable or corrupt file: keep the defaults.
  }

  // ---------------------------------------------------------------- write

  const persist = (): void => {
    // With encryption, re-encrypt the live values. Without it, still persist
    // prefs so model/region/workspace survive a restart, but carry the raw
    // ciphertext found on disk through untouched: a plaintext secret must never
    // be written, and secrets set this run stay memory-only.
    const secrets: Partial<Record<SecretId, string>> = {};
    if (canEncrypt()) {
      for (const id of SECRET_IDS) {
        const value = values[id];
        if (value) secrets[id] = cipher.encrypt(value);
      }
    } else {
      for (const id of SECRET_IDS) {
        const ciphertext = storedSecrets[id];
        if (typeof ciphertext === 'string' && ciphertext !== '') secrets[id] = ciphertext;
      }
    }

    const data: StoredFile = { v: 1, secrets, prefs: copyPrefs(prefs) };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
    } catch {
      // writeFileSync below reports the real error
    }
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, file);
  };

  // ---------------------------------------------------------------- public

  const secretState = (id: SecretId): SecretState => {
    const value = values[id];
    return value ? { set: true, hint: maskSecret(value) } : { set: false, hint: '' };
  };

  const config = (): CloudConfig => ({
    encryption: canEncrypt(),
    secrets: {
      deepseek: secretState('deepseek'),
      volc: secretState('volc'),
      ali: secretState('ali'),
      minimax: secretState('minimax'),
      asr: secretState('asr'),
    },
    prefs: copyPrefs(prefs),
  });

  const get = (id: SecretId): string | null => {
    const value = values[id];
    return value ? value : null;
  };

  const set = (id: SecretId, value: string | null): CloudConfig => {
    if (!SECRET_IDS.includes(id)) throw new CloudError('bad_request', '提供方不对');

    if (value === null || value === undefined || value === '') {
      delete values[id];
      persist();
      return config();
    }
    if (typeof value !== 'string') throw new CloudError('bad_request', BAD_KEY);

    const trimmed = value.trim();
    if (!trimmed) {
      delete values[id];
      persist();
      return config();
    }
    // Internal whitespace (including a trimmed edge) or an over-long value is
    // always a copy/paste mistake, never a usable key.
    if (trimmed.length > MAX_KEY_LENGTH || /\s/.test(trimmed)) {
      throw new CloudError('bad_request', BAD_KEY);
    }

    values[id] = trimmed;
    persist();
    return config();
  };

  const setPrefs = (patch: Partial<CloudPrefs>): CloudConfig => {
    const next = mergePrefs(prefs, patch);
    prefs = next;
    persist();
    return config();
  };

  return {
    config,
    get,
    set,
    setPrefs,
    prefs: () => copyPrefs(prefs),
  };
}

interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(s: string): Buffer;
  decryptString(b: Buffer): string;
}

/**
 * safeStorage-backed cipher. The require() lives inside the methods so that
 * importing electron/cloud/secrets.ts in a plain Node test never loads Electron.
 */
export function electronCipher(): Cipher {
  const storage = (): SafeStorageLike => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron') as { safeStorage?: SafeStorageLike } | string;
    if (!electron || typeof electron === 'string' || !electron.safeStorage) {
      throw new Error('safeStorage unavailable');
    }
    return electron.safeStorage;
  };

  return {
    available: () => {
      try {
        return storage().isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    encrypt: (value) => storage().encryptString(value).toString('base64'),
    decrypt: (b64) => storage().decryptString(Buffer.from(b64, 'base64')),
  };
}