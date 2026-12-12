import { lazy, Suspense, useEffect, useRef } from 'react';
import { DeviceConflictBar } from './components/app/DeviceConflictBar';
import { LazyBoundary } from './components/app/LazyBoundary';
import { NavTabs } from './components/app/NavTabs';
import { TitleBar } from './components/app/TitleBar';
import { Toasts } from './components/app/Toasts';
import { MasterStrip } from './components/kit/MasterStrip';
import { StatusBar } from './components/kit/StatusBar';
import { BoardView } from './features/board/BoardView';
import { TunerDeck } from './features/tuner/TunerDeck';
import { isTauriRuntime, tauriClient } from './ipc/client';
import { startDeviceEvents } from './ipc/events';
import { startForegroundTracking } from './ipc/foreground';
import { announceLaunchUpdate } from './lib/updates';
import { useAppStore } from './stores/useAppStore';
import type { ViewId } from './types';

const CommandPalette = lazy(() =>
  import('./components/app/CommandPalette').then((module) => ({
    default: module.CommandPalette,
  })),
);
const ConnectionSheet = lazy(() =>
  import('./components/app/ConnectionSheet').then((module) => ({
    default: module.ConnectionSheet,
  })),
);
const ActivityDrawer = lazy(() =>
  import('./components/app/ActivityDrawer').then((module) => ({
    default: module.ActivityDrawer,
  })),
);
const MidiControllersDrawer = lazy(() =>
  import('./components/app/MidiControllersDrawer').then((module) => ({
    default: module.MidiControllersDrawer,
  })),
);
const MidiPcDialog = lazy(() =>
  import('./components/app/MidiPcDialog').then((module) => ({
    default: module.MidiPcDialog,
  })),
);
const ShortcutsDialog = lazy(() =>
  import('./components/app/ShortcutsDialog').then((module) => ({
    default: module.ShortcutsDialog,
  })),
);
const PresetDrawer = lazy(() =>
  import('./components/app/PresetDrawer').then((module) => ({
    default: module.PresetDrawer,
  })),
);

const AmpRoomView = lazy(() =>
  import('./features/amp-room/AmpRoomView').then((module) => ({ default: module.AmpRoomView })),
);
const EqView = lazy(() =>
  import('./features/eq/EqView').then((module) => ({ default: module.EqView })),
);
const LibraryView = lazy(() =>
  import('./features/library/LibraryView').then((module) => ({ default: module.LibraryView })),
);
const Tone3000View = lazy(() =>
  import('./features/tone3000/Tone3000View').then((module) => ({ default: module.Tone3000View })),
);
const SettingsView = lazy(() =>
  import('./features/settings/SettingsView').then((module) => ({ default: module.SettingsView })),
);
const StageView = lazy(() =>
  import('./features/stage/StageView').then((module) => ({ default: module.StageView })),
);

const VIEW_KEYS: Record<string, ViewId> = {
  '1': 'board',
  '2': 'amp',
  '3': 'eq',
  '4': 'library',
  '5': 'settings',
  '6': 'stage',
  '7': 'tone3000',
};

const isTyping = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
  );
};

const stepPreset = (direction: 1 | -1) => {
  const state = useAppStore.getState();
  const { preset } = state;
  const total = preset.names.length;
  for (let offset = 1; offset <= total; offset += 1) {
    const index = (preset.index + direction * offset + total) % total;
    if (preset.names[index]?.trim()) {
      state.setPreset(index);
      return;
    }
  }
};

const stepBlock = (direction: 1 | -1) => {
  const state = useAppStore.getState();
  const index = state.blocks.findIndex((block) => block.id === state.selectedBlockId);
  if (index < 0) {
    state.selectBlock(state.blocks[0]?.id ?? '');
    return;
  }
  const next = Math.min(state.blocks.length - 1, Math.max(0, index + direction));
  state.selectBlock(state.blocks[next].id);
};

export const App = () => {
  const view = useAppStore((state) => state.view);
  const connected = useAppStore((state) => state.connection.connected);
  const autoSearch = useAppStore((state) => state.connection.autoSearch);
  const tunerOpen = useAppStore((state) => state.tunerOpen);
  const presetCurrent = useAppStore((state) => state.preset.current);
  const blockCount = useAppStore((state) => state.blocks.length);
  const hasUploads = useAppStore((state) => state.uploads.length > 0);
  const connectionOpen = useAppStore((state) => state.connectionOpen);
  const commandOpen = useAppStore((state) => state.commandOpen);
  const presetDrawerOpen = useAppStore((state) => state.presetDrawerOpen);
  const activityOpen = useAppStore((state) => state.activityOpen);
  const midiControllersOpen = useAppStore((state) => state.midiControllersOpen);
  const midiPcOpen = useAppStore((state) => state.midiPcOpen);
  const shortcutsOpen = useAppStore((state) => state.shortcutsOpen);

  useEffect(() => {
    document.title = `${presetCurrent || 'StompStation'} — StompStation`;
  }, [presetCurrent]);

  const bootStarted = useRef(false);
  useEffect(() => {
    if (bootStarted.current) return;
    bootStarted.current = true;
    if (!isTauriRuntime()) {
      useAppStore.getState().setDemoAllowed(true);
      return;
    }
    void (async () => {
      try {
        const bootstrap = await tauriClient.bootstrap();
        useAppStore.getState().setAppVersion(bootstrap.version);
        useAppStore.getState().setDemoAllowed(bootstrap.demo_allowed);
        const ready = (async () => {
          if (bootstrap.perf_connection) {
            // The Rust setup hook already connected to the perf target. Adopt
            // that actor session instead of starting a second auto-connect;
            // `restoreDevice` only replays get_snapshot into the store.
            if (bootstrap.connected && (await useAppStore.getState().restoreDevice())) {
              return;
            }
            // The hook reported a target but the session is gone. Fall back so
            // the run does not hang silently; the startup markers will show it.
            useAppStore.getState().setConnectionOpen(true);
            await useAppStore.getState().connectAuto();
            return;
          }
          if (bootstrap.demo_allowed) {
            useAppStore.getState().connectDemo();
            // connectDemo posts its toast after 450 ms; let it land first.
            await new Promise((resolve) => window.setTimeout(resolve, 700));
            return;
          }
          // A recreated WebView loses the React store but the Rust actor can
          // still own a live pedal session. Adopt it instead of rediscovering.
          if (bootstrap.connected && (await useAppStore.getState().restoreDevice())) {
            return;
          }
          useAppStore.getState().setConnectionOpen(true);
          await useAppStore.getState().connectAuto();
        })();
        void announceLaunchUpdate({
          appVersion: bootstrap.version,
          ready,
          notify: (message, tone) => useAppStore.getState().notify(message, tone),
          toastVisible: () => Boolean(useAppStore.getState().toast),
        });
        await ready;
      } catch {
        useAppStore.getState().setConnectionOpen(true);
        await useAppStore.getState().connectAuto();
      }
    })();
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void startDeviceEvents()
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error) => {
        console.error('Could not subscribe to device events', error);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Page Visibility is the platform-independent foreground signal. The
  // lib.rs window-event path covers platforms where GTK reports minimize, and
  // the actor ignores duplicate transitions from the two paths.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    return startForegroundTracking();
  }, []);

  useEffect(() => {
    if (!hasUploads) return;
    const uploadTimer = window.setInterval(() => useAppStore.getState().tickUploads(), 850);
    return () => window.clearInterval(uploadTimer);
  }, [hasUploads]);

  useEffect(() => {
    const tunerActive = tunerOpen || view === 'stage';
    if (!tunerActive) return;
    const tunerTimer = window.setInterval(() => useAppStore.getState().tickTuner(), 190);
    return () => window.clearInterval(tunerTimer);
  }, [tunerOpen, view]);

  // Android's hardware Back is handled by MainActivity, which calls this before
  // finishing the activity. Close the topmost web overlay first. Radix handles
  // Escape in the browser; this is the native-back equivalent.
  useEffect(() => {
    const handleBack = (): boolean => {
      const state = useAppStore.getState();
      if (state.tunerOpen) {
        state.setTunerOpen(false);
        return true;
      }
      if (state.commandOpen) {
        state.setCommandOpen(false);
        return true;
      }
      if (state.connectionOpen) {
        state.setConnectionOpen(false);
        return true;
      }
      if (state.presetDrawerOpen) {
        state.setPresetDrawerOpen(false);
        return true;
      }
      if (state.activityOpen) {
        state.setActivityOpen(false);
        return true;
      }
      if (state.shortcutsOpen) {
        state.setShortcutsOpen(false);
        return true;
      }
      if (state.view === 'board' && state.mobileBoardPane === 'edit') {
        state.setMobileBoardPane('chain');
        return true;
      }
      if (state.view !== 'board') {
        state.setView('board');
        return true;
      }
      return false;
    };

    const target = window as Window & { __stompHandleBack?: () => boolean };
    target.__stompHandleBack = handleBack;
    return () => {
      delete target.__stompHandleBack;
    };
  }, []);

  // Android lifecycle bridge: refresh/reconnect after background/resume and
  // retry discovery after the Android 17 local-network permission changes.
  useEffect(() => {
    type AndroidWindow = Window & {
      __stompOnResume?: () => boolean;
      __stompOnPause?: () => boolean;
      __stompLocalNetworkPermission?: (granted: boolean) => void;
    };
    const target = window as AndroidWindow;
    target.__stompOnPause = () => {
      // Chrome/Custom Tabs pauses the activity. Do not exchange a TONE3000
      // callback while Android can freeze the process or cut its network.
      void tauriClient.tone3000SetForeground(false).catch(() => undefined);
      // Stop device polling while the activity is backgrounded; the actor
      // refreshes immediately on resume.
      void tauriClient.setForeground(false).catch(() => undefined);
      void tauriClient.setPaused(true).catch(() => undefined);
      return true;
    };
    target.__stompOnResume = () => {
      // Complete a callback the browser delivered while the app was paused.
      void tauriClient.tone3000SetForeground(true).catch(() => undefined);
      void tauriClient.setForeground(true).catch(() => undefined);
      void tauriClient.setPaused(false).catch(() => undefined);
      const state = useAppStore.getState();
      state.beginResume();
      window.dispatchEvent(new Event('stomp:app-resume'));
      if (state.connection.mode !== 'device' || state.connection.connecting) {
        return false;
      }
      void state.resumeDevice();
      return true;
    };
    target.__stompLocalNetworkPermission = (granted) => {
      const state = useAppStore.getState();
      if (!granted) {
        state.notify(
          'Local network permission denied — allow it in Android Settings to reach the pedal over Wi-Fi',
          'warn',
        );
        return;
      }
      state.addActivity(
        'Local network access granted',
        'retrying Wi-Fi discovery',
        'good',
      );
      // The launch scan may still be finishing when the permission dialog is
      // accepted. Retry after it settles instead of losing the grant.
      let attempts = 0;
      const retryDiscovery = () => {
        const current = useAppStore.getState();
        if (current.connection.connected) return;
        if (current.connection.connecting) {
          attempts += 1;
          if (attempts < 12) window.setTimeout(retryDiscovery, 1_000);
          return;
        }
        void current.connectAuto();
      };
      retryDiscovery();
    };
    return () => {
      delete target.__stompOnResume;
      delete target.__stompOnPause;
      delete target.__stompLocalNetworkPermission;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTyping(event.target)) return;
      const state = useAppStore.getState();
      const meta = event.metaKey || event.ctrlKey;

      if (meta && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        state.setCommandOpen(!state.commandOpen);
        return;
      }
      if (meta && event.key.toLowerCase() === 's') {
        event.preventDefault();
        state.savePreset();
        return;
      }
      if (meta && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) state.redo();
        else state.undo();
        return;
      }
      if (event.key === 'Escape') {
        if (state.tunerOpen) {
          state.setTunerOpen(false);
          return;
        }
        if (state.commandOpen || state.connectionOpen || state.activityOpen || state.shortcutsOpen) {
          return;
        }
        if (state.view === 'stage' || state.view !== 'board') {
          state.setView('board');
          requestAnimationFrame(() => document.getElementById('view-panel')?.focus());
        }
        return;
      }
      if (meta || event.altKey) return;

      if (VIEW_KEYS[event.key]) {
        event.preventDefault();
        state.setView(VIEW_KEYS[event.key]);
        return;
      }
      if (event.key === '[') {
        event.preventDefault();
        stepPreset(-1);
        return;
      }
      if (event.key === ']') {
        event.preventDefault();
        stepPreset(1);
        return;
      }
      if (event.key === 't' || event.key === 'T') {
        event.preventDefault();
        state.setTunerOpen(!state.tunerOpen);
        return;
      }
      if (event.key === '?') {
        event.preventDefault();
        state.setShortcutsOpen(true);
        return;
      }
      if (event.key === ' ' && state.view !== 'stage') {
        event.preventDefault();
        if (state.selectedBlockId) state.toggleBlock(state.selectedBlockId);
        return;
      }
      if (event.key === 'ArrowLeft' && state.view !== 'stage') {
        event.preventDefault();
        stepBlock(-1);
        return;
      }
      if (event.key === 'ArrowRight' && state.view !== 'stage') {
        event.preventDefault();
        stepBlock(1);
        return;
      }
      if (event.key === 'Enter' && state.view === 'board') {
        const block = state.blocks.find((item) => item.id === state.selectedBlockId);
        if (block?.family === 'amp') {
          event.preventDefault();
          state.setView('amp');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className={`app-shell${view === 'stage' ? ' app-shell--stage' : ''}`}>
      <a className="skip-link" href="#view-panel">
        Skip to main content
      </a>
      {view !== 'stage' && <TitleBar />}
      {view !== 'stage' && <NavTabs />}
      {!connected && autoSearch !== 'searching' && view !== 'stage' && (
        <div className="offline-banner" role="status">
          <span className="led led--amber" aria-hidden="true" />
          {blockCount === 0
            ? 'No device connected — use Reconnect to load the board.'
            : 'Offline — showing the last known board. Controls are read-only until you reconnect.'}
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => {
              const state = useAppStore.getState();
              if (state.connection.mode === 'device' && state.connection.address) {
                void state.connectReal(state.connection.address);
              } else {
                state.connectDemo();
              }
            }}
          >
            Reconnect
          </button>
        </div>
      )}
      {view !== 'stage' && <DeviceConflictBar />}

      <main
        id="view-panel"
        role="tabpanel"
        aria-label="Current view"
        tabIndex={-1}
        className={`app-main app-main--${view}`}
      >
        <Suspense
          fallback={
            <div className="view-loading panel">
              <span className="led led--on" aria-hidden="true" />
              Loading view…
            </div>
          }
        >
          {view === 'board' && <BoardView />}
          {view === 'amp' && <AmpRoomView />}
          {view === 'eq' && <EqView />}
          {view === 'library' && <LibraryView />}
          {view === 'tone3000' && <Tone3000View />}
          {view === 'settings' && <SettingsView />}
          {view === 'stage' && <StageView />}
        </Suspense>
      </main>

      {view !== 'stage' && <MasterStrip />}
      {view !== 'stage' && <StatusBar />}

      <TunerDeck />
      <LazyBoundary>
        <Suspense fallback={null}>
          {presetDrawerOpen && <PresetDrawer />}
          {commandOpen && <CommandPalette />}
          {connectionOpen && <ConnectionSheet />}
          {activityOpen && <ActivityDrawer />}
          {midiControllersOpen && <MidiControllersDrawer />}
          {midiPcOpen && <MidiPcDialog />}
          {shortcutsOpen && <ShortcutsDialog />}
        </Suspense>
      </LazyBoundary>
      <Toasts />

      <div className="sr-only" aria-live="polite">
        {tunerOpen ? 'Tuner opened' : ''}
      </div>
    </div>
  );
};
