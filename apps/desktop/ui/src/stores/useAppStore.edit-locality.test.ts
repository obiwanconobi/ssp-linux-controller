// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cloneBlocksSpy = vi.hoisted(() => vi.fn());

vi.mock('../ipc/client', () => ({
  tauriClient: {
    disconnect: vi.fn(async () => undefined),
  },
  isTauriRuntime: () => false,
  isMobileRuntime: () => false,
  ipcErrorMessage: (error: unknown) => String(error),
  coalesce: (_key: string, call: () => Promise<unknown>) => {
    void call();
  },
  flushCoalesced: async () => undefined,
  cancelCoalesced: () => undefined,
}));

vi.mock('../data/demoDevice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../data/demoDevice')>();
  cloneBlocksSpy.mockImplementation(actual.cloneBlocks);
  return { ...actual, cloneBlocks: cloneBlocksSpy };
});

const { useAppStore } = await import('./useAppStore');

describe('edit locality', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true);
    cloneBlocksSpy.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('leaves every non-target block reference unchanged', () => {
    const before = useAppStore.getState();
    const gate = before.blocks.find((block) => block.id === 'gate')!;
    const otherRefs = new Map(
      before.blocks
        .filter((block) => block.id !== 'gate')
        .map((block) => [block.id, block]),
    );

    useAppStore.getState().setControl('gate.thresh', -30);

    const after = useAppStore.getState();
    const updatedGate = after.blocks.find((block) => block.id === 'gate')!;
    expect(updatedGate).not.toBe(gate);
    expect(updatedGate.controls.find((control) => control.id === 'gate.thresh')?.value).toBe(-30);
    for (const block of after.blocks) {
      if (block.id === 'gate') continue;
      expect(block).toBe(otherRefs.get(block.id));
    }
  });

  it('does not clone blocks when an edit joins the current undo group', () => {
    useAppStore.getState().setControl('gate.thresh', -30);
    expect(cloneBlocksSpy).toHaveBeenCalledTimes(1);

    const undoStack = useAppStore.getState().undoStack;
    cloneBlocksSpy.mockClear();
    useAppStore.getState().setControl('gate.thresh', -32);

    expect(cloneBlocksSpy).not.toHaveBeenCalled();
    expect(useAppStore.getState().undoStack).toBe(undoStack);
  });

  it('does not notify when a pending cleanup timer finds its id absent', () => {
    vi.useFakeTimers();
    useAppStore.getState().setControl('gate.thresh', -30);

    useAppStore.setState({ pending: [] });
    const pending = useAppStore.getState().pending;
    const listener = vi.fn();
    const unsubscribe = useAppStore.subscribe(listener);

    vi.advanceTimersByTime(240);

    expect(listener).not.toHaveBeenCalled();
    expect(useAppStore.getState().pending).toBe(pending);
    unsubscribe();
  });
});
