// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tauriClient } from './client';
import { startForegroundTracking } from './foreground';
import { useAppStore } from '../stores/useAppStore';

const setVisibility = (state: 'visible' | 'hidden'): void => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
};

describe('webview foreground tracking', () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    setVisibility('visible');
    vi.spyOn(tauriClient, 'setForeground').mockResolvedValue(undefined);
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('sends the initial state and visibility transitions', () => {
    stop = startForegroundTracking();

    expect(vi.mocked(tauriClient.setForeground)).toHaveBeenLastCalledWith(true);

    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(vi.mocked(tauriClient.setForeground)).toHaveBeenLastCalledWith(false);

    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(vi.mocked(tauriClient.setForeground)).toHaveBeenLastCalledWith(true);
    expect(vi.mocked(tauriClient.setForeground)).toHaveBeenCalledTimes(3);
  });

  it('ignores a duplicate transition', () => {
    stop = startForegroundTracking();

    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('visibilitychange'));

    expect(vi.mocked(tauriClient.setForeground)).toHaveBeenCalledTimes(2);
  });

  it('stops listening after cleanup', () => {
    const cleanup = startForegroundTracking();
    cleanup();

    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));

    expect(vi.mocked(tauriClient.setForeground)).toHaveBeenCalledTimes(1);
  });

  it('does not change connection state', () => {
    const before = useAppStore.getState().connection;

    stop = startForegroundTracking();
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));

    expect(useAppStore.getState().connection).toBe(before);
  });
});
