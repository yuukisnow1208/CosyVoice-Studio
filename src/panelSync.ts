import { useStudio } from './store';
import type { SynthParams, TonePreset } from './types';
import type { GenMetrics } from './api';

export interface ToneState {
  chips: string[];
  customInstruct: string;
  synthParams: SynthParams;
  synthDirty: boolean;
  tonePresets: TonePreset[];
}

type PanelMsg =
  | { t: 'tone:hello' }
  | { t: 'tone:state'; state: ToneState }
  | { t: 'stream:changed' }
  | { t: 'metrics:req' }
  | { t: 'metrics:state'; metrics: GenMetrics | null }
  | { t: 'theme:req' }
  | { t: 'theme'; theme: 'light' | 'dark' }
  | { t: 'lang:req' }
  | { t: 'lang'; lang: 'zh' | 'en' };

type Role = 'main' | 'panel';
type PanelKind = 'tone' | 'stream';

let muted = false;

function snapshotTone(): ToneState {
  const s = useStudio.getState();
  return {
    chips: s.chips,
    customInstruct: s.customInstruct,
    synthParams: s.synthParams,
    synthDirty: s.synthDirty,
    tonePresets: s.tonePresets,
  };
}

function applyTone(state: ToneState): void {
  muted = true;
  useStudio.setState({
    chips: state.chips,
    customInstruct: state.customInstruct,
    synthParams: state.synthParams,
    synthDirty: state.synthDirty,
    tonePresets: state.tonePresets,
  });
  muted = false;
}

function syncApiKey(): void {
  let key = '';
  try { key = localStorage.getItem('cosy-api-key') || ''; } catch { /* storage blocked */ }
  if (key !== useStudio.getState().localApiKey) useStudio.getState().setLocalApiKey(key);
}

/**
 * Keeps the main window and the small panel windows in sync.
 *
 * Electron windows do not share React state, only localStorage and the main
 * process. The tone editor writes into its own store; the relay copies the
 * tone fields to the main window (and back, so a preset applied there shows up
 * in an already-open panel). `muted` stops the copy from echoing back.
 * Stream panels refresh by re-running bootstrap on the receiving side.
 */
export function initPanelBridge(role: Role, kind?: PanelKind): () => void {
  const bridge = typeof window !== 'undefined' ? window.studio?.panel : undefined;
  if (!bridge) return () => {};

  const send = (msg: PanelMsg) => { void bridge.send(msg); };

  const off = bridge.onMessage((raw) => {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as PanelMsg;
    switch (msg.t) {
      case 'tone:hello':
        if (role === 'main') send({ t: 'tone:state', state: snapshotTone() });
        break;
      case 'tone:state':
        // both directions: the tone panel edits its own store, the main window
        // must adopt the result (and vice versa for presets applied there)
        if (msg.state) applyTone(msg.state);
        break;
      case 'stream:changed':
        if (role === 'main') {
          syncApiKey();
          void useStudio.getState().bootstrap();
        } else if (kind === 'stream') {
          void useStudio.getState().bootstrap();
        }
        break;
      case 'metrics:req':
        if (role === 'main') send({ t: 'metrics:state', metrics: useStudio.getState().lastMetrics });
        break;
      case 'metrics:state':
        if (role === 'panel' && kind === 'stream') {
          useStudio.setState({ lastMetrics: msg.metrics });
        }
        break;
      case 'theme:req':
        if (role === 'main') {
          send({ t: 'theme', theme: useStudio.getState().theme });
        }
        break;
      case 'theme':
        // panels follow the main window live; the native window background was
        // only set once at creation
        if (role === 'panel' && (msg.theme === 'light' || msg.theme === 'dark')) {
          useStudio.setState({ theme: msg.theme });
        }
        break;
      case 'lang:req':
        if (role === 'main') send({ t: 'lang', lang: useStudio.getState().lang });
        break;
      case 'lang':
        if (role === 'panel' && (msg.lang === 'zh' || msg.lang === 'en')) {
          useStudio.setState({ lang: msg.lang });
        }
        break;
      default:
        break;
    }
  });

  if (role === 'panel' && kind === 'tone') send({ t: 'tone:hello' });
  if (role === 'panel' && kind === 'stream') send({ t: 'metrics:req' });
  if (role === 'panel') send({ t: 'theme:req' });
  if (role === 'panel') send({ t: 'lang:req' });

  const unsub = useStudio.subscribe((s, prev) => {
    if (muted) return;
    if (
      s.chips !== prev.chips || s.customInstruct !== prev.customInstruct
      || s.synthParams !== prev.synthParams || s.synthDirty !== prev.synthDirty
      || s.tonePresets !== prev.tonePresets
    ) {
      send({ t: 'tone:state', state: snapshotTone() });
    }
    if (role === 'main' && s.lastMetrics !== prev.lastMetrics) {
      send({ t: 'metrics:state', metrics: s.lastMetrics });
    }
    if (role === 'main' && s.theme !== prev.theme) {
      send({ t: 'theme', theme: s.theme });
    }
    if (role === 'main' && s.lang !== prev.lang) {
      send({ t: 'lang', lang: s.lang });
    }
  });

  return () => { off(); unsub(); };
}
