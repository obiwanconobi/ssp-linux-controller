// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RustBlockEditor, RustSnapshot } from '../ipc/client';

const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../../../fixtures/snapshots/hardware-2.4.4.json'), 'utf8'),
) as { snapshot: RustSnapshot; editors: Record<string, RustBlockEditor> };

const client = {
  getSnapshot: vi.fn(async () => fixture.snapshot),
  refresh: vi.fn(async () => fixture.snapshot),
  selectBlock: vi.fn(async (path: string) => fixture.editors[path]),
};

vi.mock('../ipc/client', () => ({
  tauriClient: client,
  isTauriRuntime: () => true,
  ipcErrorMessage: (error: unknown) =>
    typeof error === 'object' && error && 'message' in error
      ? String((error as { message: unknown }).message)
      : String(error),
  ipcErrorCode: (error: unknown) => String((error as { code?: unknown })?.code ?? '') || null,
  isStaleWriteError: (error: unknown) =>
    String((error as { message?: unknown })?.message ?? error).includes(
      'connection changed before this write was sent',
    ),
  coalesce: (
    _key: string,
    call: () => Promise<unknown>,
    onError?: (message: string, error: unknown) => void,
    onDone?: (result: unknown, error?: unknown) => void,
  ) => {
    void call().then(
      (result) => onDone?.(result),
      (error) => {
        onError?.(String(error), error);
        onDone?.(undefined, error);
      },
    );
  },
  flushCoalesced: async () => undefined,
}));

const { useAppStore } = await import('./useAppStore');

describe('applyDeviceSnapshot characterisation', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true);
    vi.clearAllMocks();
  });

  it('maps the hardware fixture into the board state', async () => {
    const state = useAppStore.getState();
    useAppStore.setState({
      connection: {
        ...state.connection,
        mode: 'device',
        connected: true,
        connecting: false,
        address: 'tcp:127.0.0.1:45678',
      },
      save: { ...state.save, revision: 0 },
    });

    // Current behaviour: a snapshot whose chain or preset differs from the
    // board takes the "changed on device" branch, which reloads through
    // refreshDevice instead of mapping in place. The brief expected a direct
    // synchronous map; pin the actual branch and then the steady-state map.
    useAppStore.getState().applyDeviceSnapshot(fixture.snapshot);
    await vi.waitFor(() => expect(useAppStore.getState().blocks).toHaveLength(12));

    // With the same chain and preset already loaded, applyDeviceSnapshot maps
    // master, input, EQ, lists, preset, meters, and MIDI in place.
    client.getSnapshot.mockClear();
    useAppStore.getState().applyDeviceSnapshot(fixture.snapshot);
    expect(client.getSnapshot).not.toHaveBeenCalled();

    const mapped = useAppStore.getState();
    expect(mapped.blocks).toHaveLength(12);
    expect(mapped.preset.names).toHaveLength(60);
    expect(mapped.lists).toHaveLength(5);
    expect(mapped.master.volume).toBe(fixture.snapshot.master.volume?.value);
    expect(mapped.selectedBlockId).toBe(mapped.blocks[0].id);
  });
});
