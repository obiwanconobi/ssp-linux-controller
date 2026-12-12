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
});
