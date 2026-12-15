import { useEffect, useRef, useState } from 'react';
import { Power, X } from 'lucide-react';
import { useStudio } from './store';
import { themeStyle } from './theme';
import { initPanelBridge } from './panelSync';
import { useDomI18n } from './i18n';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { VoiceSquare } from './components/VoiceSquare';
import { SynthPage } from './components/SynthPage';
import { BottomBar } from './components/BottomBar';
import { HistoryDrawer } from './components/HistoryDrawer';
import { ClonePage } from './components/ClonePage';
import { HistoryPage } from './components/HistoryPage';
import { DownloadsPage } from './components/DownloadsPage';
import { SettingsPage } from './components/SettingsPage';
import { AppDialogHost, InstallOverlay, ClosePrompt } from './components/InstallOverlay';
import { SetupWizard } from './components/SetupWizard';
import { BootCard } from './components/BootCard';
import { PanelApp } from './components/Panels';
import type { PanelKind } from './components/Panels';

/** Only these pages keep a page scrollbar at 1280×800; everything else is
 *  laid out to fit and opens its overflowing pieces in their own windows. */
const NO_SCROLL_VIEWS = new Set(['synth', 'clone', 'downloads']);

/** visual rail order, used to decide whether the next page enters from the right or left */
const VIEW_ORDER = ['square', 'synth', 'clone', 'history', 'downloads', 'settings'];

function panelRoute(): { kind: PanelKind; section?: string } | null {
  const raw = window.location.hash.replace(/^#/, '');
  if (!raw.startsWith('panel=')) return null;
  const params = new URLSearchParams(raw);
  const kind = params.get('panel');
  if (kind !== 'tone' && kind !== 'stream') return null;
  return { kind, section: params.get('section') || undefined };
}

export default function App() {
  const route = panelRoute();
  return route ? <PanelApp kind={route.kind} section={route.section} /> : <MainApp />;
}

function MainApp() {
  const { view, theme, lang, bootstrap, serverOnline, serverPhase, serverAttempt, restartHint, clearRestartHint } = useStudio();
  useDomI18n(lang);
  const [closeAsk, setCloseAsk] = useState(false);
  const prevView = useRef(view);
  const pageDir = useRef<'fwd' | 'back'>('fwd');
  if (prevView.current !== view) {
    const a = VIEW_ORDER.indexOf(prevView.current);
    const b = VIEW_ORDER.indexOf(view);
    pageDir.current = b >= a ? 'fwd' : 'back';
    prevView.current = view;
  }

  useEffect(() => {
    void bootstrap();
    const bridge = window.studio;
    if (!bridge) return;
    // Main owns the boot state machine; pull once at mount (the window may have
    // been created before the renderer subscribed) and then follow the stream.
    void bridge.server.state().then((s) => useStudio.getState().applyServerState(s));
    bridge.server.onState((s) => {
      const st = useStudio.getState();
      st.applyServerState(s);
      if (s.running) void st.bootstrap();
    });
  }, [bootstrap]);

  // Self-heal. The backend is started from main on launch; if that attempt died
  // (crash, port taken, process killed) the window would sit offline forever
  // until someone hit "重启后端". Ask main to boot it again — up to 3 times.
  // `stopped` is deliberately ignored: that state only comes from an explicit
  // stop (tray menu / quit), so re-starting it would fight the user.
  const tries = useRef(0);
  useEffect(() => {
    if (serverOnline) { tries.current = 0; return; }
    if (!window.studio?.server) return;
    if (serverPhase !== 'error') return;
    if (tries.current >= 3) return;
    const t = setTimeout(() => {
      tries.current += 1;
      void useStudio.getState().ensureBackend();
    }, 1500);
    return () => clearTimeout(t);
  }, [serverOnline, serverPhase, serverAttempt]);

  // While the model is warming up, refresh health so the card can flip to
  // "已就绪" instead of leaving the ring spinning.
  const warmup = useStudio((s) => s.health?.warmup);
  useEffect(() => {
    if (!serverOnline || warmup !== 'loading') return;
    const t = setInterval(() => { void useStudio.getState().refreshHealth(); }, 2500);
    return () => clearInterval(t);
  }, [serverOnline, warmup]);

  // Package installs report progress from the main process (7za -bsp1), so the
  // overlay lives at app level instead of inside the settings page — switching
  // pages mid-install must not lose the indicator.
  useEffect(() => {
    window.studio?.backend.onInstallProgress((p) => {
      const st = useStudio.getState();
      if (!st.installJob || st.installJob.kind !== p.kind) return;
      st.patchInstall({
        percent: p.percent,
        phase: p.phase,
        stage: p.phase === 'finalize' ? '正在校验并写入…' : `正在解压… ${p.percent}%`,
      });
    });
  }, []);

  // Relay tone / stream / metrics changes between this window and the small
  // panel windows opened from 合成 and 对外服务.
  useEffect(() => initPanelBridge('main'), []);

  // Main asks before the first window close; the answer is persisted there.
  useEffect(() => window.studio?.win?.onCloseAsk(() => setCloseAsk(true)), []);
  const answerClose = (action: 'minimize' | 'quit' | 'cancel') => {
    setCloseAsk(false);
    void window.studio?.win?.answerCloseAsk(action);
  };

  // Wheel chaining: when the inner scroller under the cursor is already at its
  // end, keep scrolling the page instead of swallowing the wheel. Areas marked
  // `.no-chain` (the blurred pickers) deliberately keep the event to themselves.
  useEffect(() => {
    const root = document.querySelector<HTMLElement>('.cs-main');
    if (!root) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.defaultPrevented) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      let node = e.target instanceof Element ? (e.target as HTMLElement) : null;
      while (node && node !== root) {
        if (node.classList.contains('no-chain')) return;
        if (node.scrollHeight > node.clientHeight + 2) {
          const atTop = node.scrollTop <= 0;
          const atBottom = node.scrollTop + node.clientHeight >= node.scrollHeight - 2;
          if (!(e.deltaY < 0 ? atTop : atBottom)) return;
          break;
        }
        node = node.parentElement;
      }
      if (root.scrollHeight <= root.clientHeight + 2) return;
      e.preventDefault();
      root.scrollTop += e.deltaY;
    };
    root.addEventListener('wheel', onWheel, { passive: false, capture: true });
    return () => root.removeEventListener('wheel', onWheel, true);
  }, []);

  return (
    <div id="app" data-theme={theme} style={themeStyle(theme) as React.CSSProperties}>
      <TitleBar />
      <div className="cs-body">
        <Sidebar />
        <main className={`cs-main ${NO_SCROLL_VIEWS.has(view) ? 'no-scroll' : ''}`}>
          {restartHint && (
            <div className="restart-banner" role="status">
              <span className="restart-banner-txt">{restartHint}</span>
              <button
                className="cs-tonal sm"
                onClick={() => void window.studio?.app.relaunch()}
              >
                <Power size={16} />立即重启
              </button>
              <button className="cs-iconbtn" aria-label="暂不重启" onClick={clearRestartHint}>
                <X size={16} />
              </button>
            </div>
          )}
          {/* key={view} replays the page-in transition on every switch; the
              pages already remount per view, so no state survives anyway */}
          <div className={`cs-page-anim page-${pageDir.current}`} key={view}>
            {view === 'square' && <VoiceSquare />}
            {view === 'synth' && <SynthPage />}
            {view === 'clone' && <ClonePage />}
            {view === 'settings' && <SettingsPage />}
          {view === 'history' && <HistoryPage />}
          {view === 'downloads' && <DownloadsPage />}
        </div>
        </main>
        <HistoryDrawer />
      </div>
      <BottomBar />
      <BootCard />
      <SetupWizard />
      <InstallOverlay />
      <AppDialogHost />
      {closeAsk && <ClosePrompt onChoose={answerClose} />}
    </div>
  );
}
