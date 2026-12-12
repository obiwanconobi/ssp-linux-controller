// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RustBlockEditor, RustSnapshot } from '../ipc/client';

const readFixture = <T>(name: string): T =>
  JSON.parse(
    readFileSync(resolve(process.cwd(), `../../../fixtures/snapshots/${name}`), 'utf8'),
  ) as T;

const hardware = readFixture<{
  snapshot: RustSnapshot;
  editors: Record<string, RustBlockEditor>;
}>('hardware-2.4.4.json');
const simulator = readFixture<{ snapshot: RustSnapshot }>('simulator-2.4.4.json');

// The hardware capture predates the `input`, `midi`, and `auth` snapshot
// sections, so merge those from the committed simulator capture. This keeps
// the Plan 2 slices represented without changing the hardware fixture or any
// production behaviour.
const snapshot: RustSnapshot = {
  ...hardware.snapshot,
  input: simulator.snapshot.input,
  midi: simulator.snapshot.midi,
  auth: simulator.snapshot.auth,
};

const client = {
  getSnapshot: vi.fn(async () => snapshot),
  refresh: vi.fn(async () => snapshot),
  selectBlock: vi.fn(async (path: string) => hardware.editors[path]),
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
  cancelCoalesced: () => undefined,
}));

const { useAppStore } = await import('./useAppStore');

type StoreState = ReturnType<typeof useAppStore.getState>;

/** The slices Plan 2 is allowed to touch, captured as plain data. */
const slices = (state: StoreState) => ({
  blocks: state.blocks,
  master: state.master,
  input: state.input,
  eq: state.eq,
  lists: state.lists,
  preset: state.preset,
  midi: state.midi,
  availableBlocks: state.availableBlocks,
  emptySlots: state.emptySlots,
  connection: state.connection,
  saveRevision: state.save.revision,
});

const bootConnectedStore = () => {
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
};

const loadInitialSnapshot = async () => {
  useAppStore.getState().applyDeviceSnapshot(snapshot);
  // The fixture's chain/preset differ from the freshly booted store, so the
  // first apply takes the "changed on device" branch and reloads through
  // refreshDevice. Wait for that path to finish.
  await vi.waitFor(() =>
    expect(useAppStore.getState().save.revision).toBe(snapshot.revision),
  );
  await vi.waitFor(() => expect(useAppStore.getState().blocks).toHaveLength(12));
};

describe('applyDeviceSnapshot characterisation', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true);
    vi.clearAllMocks();
  });

  it('maps the hardware fixture through the initial refresh branch', async () => {
    bootConnectedStore();
    await loadInitialSnapshot();

    expect(client.getSnapshot).toHaveBeenCalled();
    const mapped = useAppStore.getState();
    expect(mapped.blocks).toHaveLength(12);
    expect(mapped.preset.names).toHaveLength(60);
    expect(mapped.lists).toHaveLength(5);
    expect(mapped.master.volume).toBe(snapshot.master.volume?.value);
    expect(mapped.selectedBlockId).toBe(mapped.blocks[0].id);
    expect(mapped.input.gain1?.id).toBe(snapshot.input?.gain1?.id);
    expect(mapped.midi.controllers.length).toBe(snapshot.midi?.controllers.length ?? 0);
    expect(slices(mapped)).toMatchSnapshot();
  });

  it('maps metadata changes in place and leaves the chain/preset slices alone', async () => {
    bootConnectedStore();
    await loadInitialSnapshot();
    const afterInitial = slices(useAppStore.getState());
    client.getSnapshot.mockClear();

    // Same chain and preset: the store takes its steady-state in-place branch.
    useAppStore.getState().applyDeviceSnapshot(snapshot);
    expect(client.getSnapshot).not.toHaveBeenCalled();
    expect(slices(useAppStore.getState())).toEqual(afterInitial);

    // A changed master value with an identical chain/preset must still map
    // without a reload.
    const nextRevision = snapshot.revision + 1;
    const nextVolume = (snapshot.master.volume?.value ?? 0) + 1;
    const changed: RustSnapshot = {
      ...snapshot,
      revision: nextRevision,
      master: {
        ...snapshot.master,
        volume: snapshot.master.volume
          ? { ...snapshot.master.volume, value: nextVolume }
          : snapshot.master.volume,
      },
    };
    useAppStore.getState().applyDeviceSnapshot(changed);
    expect(client.getSnapshot).not.toHaveBeenCalled();

    const mapped = useAppStore.getState();
    expect(mapped.master.volume).toBe(nextVolume);
    expect(mapped.save.revision).toBe(nextRevision);
    // Everything except the changed master slice and the revision is stable.
    expect({
      ...slices(mapped),
      master: afterInitial.master,
      saveRevision: afterInitial.saveRevision,
    }).toEqual(afterInitial);
  });
});
