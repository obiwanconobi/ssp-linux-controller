import { tauriClient } from './client';

/**
 * Bridge the WebView's Page Visibility state to the Rust actor.
 *
 * GTK/tao's `is_visible`/`is_minimized` miss minimize/hide on some platforms
 * (notably Wayland), where the compositor keeps the surface mapped. The
 * WebView still reports `document.visibilityState`, so this is the
 * platform-independent path. Duplicate transitions are dropped here; the
 * actor also ignores them.
 */
export function startForegroundTracking(): () => void {
  if (typeof document === 'undefined') return () => undefined;
  let applied: boolean | null = null;
  const send = (): void => {
    const foreground = document.visibilityState === 'visible';
    if (foreground === applied) return;
    applied = foreground;
    void tauriClient.setForeground(foreground).catch(() => undefined);
  };
  // Cover a webview that loads while the window is already hidden.
  send();
  document.addEventListener('visibilitychange', send);
  return () => document.removeEventListener('visibilitychange', send);
}
