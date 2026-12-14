// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RustBlockEditor, RustSnapshot } from '../ipc/client';

const loadFixture = (name: string) =>
  JSON.parse(
    readFileSync(resolve(process.cwd(), `../../../fixtures/snapshots/${name}`), 'utf8'),
  ) as { snapshot: RustSnapshot; editors: Record<string, RustBlockEditor> };

const fixture = loadFixture('simulator-2.4.4.json');

const info = {
  address: 'tcp:127.0.0.1:45678',
  transport: 'network 127.0.0.1:45678',
  device_name: 'StompStation PRO',
  firmware: '2.4.4',
  node_count: 132,
  auth: { required: false, authenticated: true },
};

const client = {
  connect: vi.fn(async () => info),
  reconnect: vi.fn(async () => info),
  disconnect: vi.fn(async () => undefined),
  getSnapshot: vi.fn(async () => fixture.snapshot),
  refresh: vi.fn(async () => fixture.snapshot),
  selectBlock: vi.fn(async (path: string) => fixture.editors[path]),
  setControl: vi.fn(async () => fixture.snapshot),
  setMaster: vi.fn(async () => fixture.snapshot),
  setEqBand: vi.fn(async () => fixture.snapshot),
  setEqEnabled: vi.fn(async () => fixture.snapshot),
};

vi.mock('../ipc/client', () => ({
  tauriClient: client,
  isTauriRuntime: () => true,
  ipcErrorMessage: (error: unknown) =>
    typeof error === 'object' && error && 'message' in error
      ? String((error as { message: unknown }).message)
      : String(error),
  ipcErrorCode: (error: unknown) =>
    String((error as { code?: unknown })?.code ?? '') || null,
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('refreshDevice block editor fetches', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const { connection } = useAppStore.getState();
    useAppStore.setState({
      connection: {
        ...connection,
        mode: 'device',
        connected: true,
        connecting: false,
        address: 'tcp:127.0.0.1:45678',
        transport: 'network 127.0.0.1:45678',
      },
    });
  });

  it('starts every block editor fetch before awaiting any of them', async () => {
    const paths = fixture.snapshot.chain.blocks.map((block) => block.path);
    const gates = new Map(paths.map((path) => [path, deferred<RustBlockEditor>()]));
    client.selectBlock.mockImplementation((path: string) => gates.get(path)!.promise);

    const refresh = useAppStore.getState().refreshDevice();

    // Every block request must be in flight before any editor resolves. The
    // previous sequential loop would have started only the first one.
    await vi.waitFor(() => expect(client.selectBlock).toHaveBeenCalledTimes(paths.length));
    expect(new Set(client.selectBlock.mock.calls.map(([path]) => path))).toEqual(
      new Set(paths),
    );

    for (const [path, gate] of gates) {
      gate.resolve(fixture.editors[path]);
    }
    await refresh;

    const state = useAppStore.getState();
    expect(state.blocks.map((block) => block.id)).toEqual(paths);
    for (const block of state.blocks) {
      expect(block.controls.length).toBeGreaterThan(0);
    }
  });

  it('keeps a live session when a manual connect fails', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.connect.mockRejectedValueOnce({
      code: 'device_unreachable',
      message: 'the second device did not answer',
    });

    await useAppStore.getState().connectReal('tcp:127.0.0.1:45999');

    const state = useAppStore.getState();
    expect(state.connection.connected).toBe(true);
    expect(state.connection.address).toBe('tcp:127.0.0.1:45678');
    expect(state.connection.error).toContain('did not answer');
    expect(client.reconnect).toHaveBeenCalled();
  });

  it('does not restore the old device after a post-connect read fails', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.connect.mockResolvedValueOnce({
      ...info,
      address: 'tcp:127.0.0.1:45999',
      transport: 'network 127.0.0.1:45999',
    });
    client.selectBlock.mockRejectedValueOnce(new Error('editor read failed'));

    await useAppStore.getState().connectReal('tcp:127.0.0.1:45999');

    const state = useAppStore.getState();
    expect(state.connection.connected).toBe(false);
    expect(client.reconnect).not.toHaveBeenCalled();
  });

  it('overlays pending control, master, and EQ values onto the refresh', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const controlWrite = deferred<RustSnapshot>();
    const masterWrite = deferred<RustSnapshot>();
    const eqWrite = deferred<RustSnapshot>();
    client.setControl.mockImplementationOnce(() => controlWrite.promise);
    client.setMaster.mockImplementationOnce(() => masterWrite.promise);
    client.setEqBand.mockImplementationOnce(() => eqWrite.promise);

    const gain = useAppStore
      .getState()
      .blocks.find((block) => block.id === 'root\\app\\drive')
      ?.controls.find((control) => control.id === 'root\\app\\drive\\gain');
    expect(gain).toBeDefined();
    const nextGain = Number(gain!.value) - 1.2;
    const band = useAppStore.getState().eq.find((item) => item.index === 2);
    expect(band).toBeDefined();
    const nextEqGain = band!.gain + 1.5;

    useAppStore.getState().setControl('root\\app\\drive\\gain', nextGain);
    useAppStore.getState().setMaster('volume', 55);
    useAppStore.getState().setEqBand(2, { gain: nextEqGain });

    await useAppStore.getState().refreshDevice();

    const state = useAppStore.getState();
    const refreshed = state.blocks
      .find((block) => block.id === 'root\\app\\drive')
      ?.controls.find((control) => control.id === 'root\\app\\drive\\gain');
    expect(refreshed?.value).toBe(nextGain);
    expect(state.master.volume).toBe(55);
    expect(state.eq.find((item) => item.index === 2)?.gain).toBe(nextEqGain);

    // Settle the writes so their pending entries do not leak into later tests.
    controlWrite.resolve(fixture.snapshot);
    masterWrite.resolve(fixture.snapshot);
    eqWrite.resolve(fixture.snapshot);
    await vi.waitFor(() => expect(useAppStore.getState().pending).toHaveLength(0));
  });

  it('keeps a master conflict after a refresh older than the 250 ms write window', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.setMaster.mockImplementationOnce(() => new Promise(() => undefined));
    useAppStore.getState().setMaster('volume', 66);
    await new Promise((resolve) => setTimeout(resolve, 280));

    const event = structuredClone(fixture.snapshot);
    event.revision = useAppStore.getState().save.revision + 1;
    event.preset.current = useAppStore.getState().preset.current;
    event.master.volume = { ...event.master.volume!, value: 55 };
    useAppStore.getState().applyDeviceSnapshot(event);
    expect(
      useAppStore.getState().conflicts.find((item) => item.id === 'master.volume'),
    ).toMatchObject({ localValue: 66, deviceValue: 55 });

    client.getSnapshot.mockResolvedValueOnce(event);
    await useAppStore.getState().refreshDevice();

    const state = useAppStore.getState();
    expect(
      state.conflicts.find((item) => item.id === 'master.volume'),
    ).toMatchObject({ localValue: 66, deviceValue: 55 });
    expect(state.master.volume).toBe(66);
  });

  it('keeps a younger local write over an older pending conflict', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.setMaster.mockImplementationOnce(() => new Promise(() => undefined));
    useAppStore.getState().setMaster('volume', 66);
    await new Promise((resolve) => setTimeout(resolve, 280));

    const event = structuredClone(fixture.snapshot);
    event.revision = useAppStore.getState().save.revision + 1;
    event.preset.current = useAppStore.getState().preset.current;
    event.master.volume = { ...event.master.volume!, value: 55 };
    useAppStore.getState().applyDeviceSnapshot(event);
    expect(useAppStore.getState().conflicts).toHaveLength(1);

    client.setMaster.mockImplementationOnce(() => new Promise(() => undefined));
    useAppStore.getState().setMaster('volume', 70);
    client.getSnapshot.mockResolvedValueOnce(event);
    await useAppStore.getState().refreshDevice();

    const state = useAppStore.getState();
    expect(state.master.volume).toBe(70);
    expect(state.conflicts.find((item) => item.id === 'master.volume')).toBeUndefined();
  });

  it('keeps a retained eq.enabled conflict local value across a refresh', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const next = !useAppStore.getState().eqEnabled;
    client.setEqEnabled.mockImplementationOnce(() => new Promise(() => undefined));
    useAppStore.getState().setEqEnabled(next);
    await new Promise((resolve) => setTimeout(resolve, 280));

    const event = structuredClone(fixture.snapshot);
    event.revision = useAppStore.getState().save.revision + 1;
    event.preset.current = useAppStore.getState().preset.current;
    event.eq!.enabled = !next;
    useAppStore.getState().applyDeviceSnapshot(event);
    expect(
      useAppStore.getState().conflicts.find((item) => item.id === 'eq.enabled'),
    ).toMatchObject({ localValue: next, deviceValue: !next });

    client.getSnapshot.mockResolvedValueOnce(event);
    await useAppStore.getState().refreshDevice();

    const state = useAppStore.getState();
    expect(state.eqEnabled).toBe(next);
    expect(state.conflicts.find((item) => item.id === 'eq.enabled')).toMatchObject({
      localValue: next,
      deviceValue: !next,
    });
  });

  it('runs a full refresh after the normal refresh already in flight', async () => {
    const snapshotGate = deferred<RustSnapshot>();
    client.getSnapshot.mockReturnValueOnce(snapshotGate.promise);

    const normal = useAppStore.getState().refreshDevice();
    const full = useAppStore.getState().refreshDevice(true);
    const secondFull = useAppStore.getState().refreshDevice(true);

    // A full request never joins a normal refresh: it needs a fresh browse.
    expect(client.getSnapshot).toHaveBeenCalledTimes(1);
    expect(client.refresh).not.toHaveBeenCalled();

    snapshotGate.resolve(fixture.snapshot);
    await Promise.all([normal, full, secondFull]);

    // Both queued full requests collapse into the single full refresh.
    expect(client.refresh).toHaveBeenCalledTimes(1);
  });

  it('does not share a refresh started before the connection changed', async () => {
    const snapshotGate = deferred<RustSnapshot>();
    client.getSnapshot.mockReturnValueOnce(snapshotGate.promise);
    const stale = useAppStore.getState().refreshDevice();
    expect(client.getSnapshot).toHaveBeenCalledTimes(1);

    useAppStore.getState().disconnect();
    const fresh = useAppStore.getState().refreshDevice();
    await vi.waitFor(() => expect(client.getSnapshot).toHaveBeenCalledTimes(2));

    snapshotGate.resolve(fixture.snapshot);
    await Promise.all([stale, fresh]);
  });
});
