// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: { payload: unknown }) => void;

const handlers = new Map<string, Handler>();
const unlisten = vi.fn();

vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: Handler) => {
    handlers.set(name, handler);
    return unlisten;
  },
}));

const { startDeviceEvents } = await import('./events');
const { useAppStore } = await import('../stores/useAppStore');

describe('device events', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    useAppStore.setState({
      connection: {
        ...useAppStore.getState().connection,
        connected: true,
        connecting: false,
      },
      activity: [],
      toast: null,
    });
  });

  it('warns without marking the link offline', async () => {
    const stop = await startDeviceEvents();
    const warn = handlers.get('device://warning');
    expect(warn).toBeDefined();

    warn!({ payload: 'the device still reports the tuner as ON' });

    const state = useAppStore.getState();
    expect(state.connection.connected).toBe(true);
    expect(state.connection.connecting).toBe(false);
    expect(state.toast?.tone).toBe('warn');
    expect(state.toast?.message).toContain('tuner');
    expect(state.activity[0]?.tone).toBe('warn');

    stop();
    expect(unlisten).toHaveBeenCalledTimes(7);
  });

  it('still marks the link lost on device://error', async () => {
    const stop = await startDeviceEvents();
    handlers.get('device://error')!({ payload: 'socket closed' });

    expect(useAppStore.getState().connection.connected).toBe(false);
    stop();
  });
});
