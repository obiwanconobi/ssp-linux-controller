// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapSnapshot } from '../ipc/mapSnapshot';
import { tauriClient } from '../ipc/client';
import { useAppStore } from './useAppStore';

const fixture = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../../../fixtures/snapshots/simulator-2.4.4.json'),
    'utf8',
  ),
) as { snapshot: any; editors: Record<string, any> };

const info = {
  address: 'test:fixture',
  transport: 'TEST · fixture replay',
  device_name: fixture.snapshot.device_name,
  firmware: fixture.snapshot.firmware,
  node_count: 0,
};

/**
 * The fixture at a new revision with one block's control revision changed.
 * Revisions are masked to 53 bits so they stay exact in a JS number; a small
 * distinct value keeps the intent of the change obvious.
 */
const withChangedBlock = (revision: number, blockIndex: number): any => ({
  ...fixture.snapshot,
  revision,
  chain: {
    ...fixture.snapshot.chain,
    blocks: fixture.snapshot.chain.blocks.map((block: any, index: number) =>
      index === blockIndex ? { ...block, control_revision: 1 } : block,
    ),
  },
});

/** The fixture at a new revision with one block set to an explicit revision. */
const withBlockRevision = (
  revision: number,
  blockIndex: number,
  controlRevision: number,
): any => ({
  ...fixture.snapshot,
  revision,
  chain: {
    ...fixture.snapshot.chain,
    blocks: fixture.snapshot.chain.blocks.map((block: any, index: number) =>
      index === blockIndex ? { ...block, control_revision: controlRevision } : block,
    ),
  },
});

/** A fixture editor for `path` with the gate threshold changed. */
const editorWithThreshold = (path: string, value: number): any => {
  const editor = structuredClone(fixture.editors[path]);
  const thresh = editor.parameters.find((node: any) => node.name === 'thresh');
  if (!thresh) throw new Error(`fixture editor ${path} has no threshold`);
  thresh.value = value;
  return editor;
};

const controlValue = (block: any, name: string): unknown =>
  block.controls.find((control: any) => control.name === name)?.value;

const deferred = <T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true);
  const state = useAppStore.getState();
  const mapped = mapSnapshot(fixture.snapshot, fixture.editors, info, {
    preset: state.preset,
    connection: state.connection,
    eq: state.eq,
  });
  useAppStore.setState({
    ...mapped,
    connection: { ...mapped.connection, mode: 'device', connected: true, connecting: false },
    save: { ...state.save, revision: 0 },
  });
  // A changed block schedules an editor refresh; this test only asserts the
  // synchronous slice identities, so keep the refresh from writing back.
  vi.spyOn(tauriClient, 'selectBlock').mockRejectedValue(
    new Error('block refresh is not under test'),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('unchanged snapshot slices keep their references', () => {
  it('reuses every unchanged slice when one block control revision changes', () => {
    const base = 5000;
    useAppStore.getState().applyDeviceSnapshot({ ...fixture.snapshot, revision: base });
    const before = useAppStore.getState();

    useAppStore.getState().applyDeviceSnapshot(withChangedBlock(base + 1, 0));
    const after = useAppStore.getState();

    expect(after.lists).toBe(before.lists);
    expect(after.availableBlocks).toBe(before.availableBlocks);
    expect(after.master).toBe(before.master);
    expect(after.input).toBe(before.input);
    expect(after.eq).toBe(before.eq);
    expect(after.midi).toBe(before.midi);
    expect(after.emptySlots).toBe(before.emptySlots);
    expect(after.meters).toBe(before.meters);
    expect(after.connection).toBe(before.connection);
    expect(after.conflicts).toBe(before.conflicts);
    expect(after.preset).toBe(before.preset);

    // A control revision change produces a new block array, but only the
    // affected block object is rebuilt.
    expect(after.blocks).not.toBe(before.blocks);
    expect(after.blocks[0]).not.toBe(before.blocks[0]);
    expect(after.blocks[0].controlRevision).toBe(1);
    for (let index = 1; index < before.blocks.length; index += 1) {
      expect(after.blocks[index]).toBe(before.blocks[index]);
    }

    expect(after.save).not.toBe(before.save);
    expect(after.save.revision).toBe(base + 1);
  });

  it('replaces only save on a changed revision with identical content', () => {
    const base = 6000;
    useAppStore.getState().applyDeviceSnapshot({ ...fixture.snapshot, revision: base });
    const before = useAppStore.getState();

    useAppStore.getState().applyDeviceSnapshot({ ...fixture.snapshot, revision: base + 1 });
    const after = useAppStore.getState();

    expect(after.blocks).toBe(before.blocks);
    expect(after.lists).toBe(before.lists);
    expect(after.availableBlocks).toBe(before.availableBlocks);
    expect(after.master).toBe(before.master);
    expect(after.input).toBe(before.input);
    expect(after.eq).toBe(before.eq);
    expect(after.midi).toBe(before.midi);
    expect(after.emptySlots).toBe(before.emptySlots);
    expect(after.meters).toBe(before.meters);
    expect(after.connection).toBe(before.connection);
    expect(after.conflicts).toBe(before.conflicts);
    expect(after.preset).toBe(before.preset);

    expect(after.save).not.toBe(before.save);
    expect(after.save.revision).toBe(base + 1);
  });

  it('still replaces every slice whose content changed', () => {
    const base = 7000;
    useAppStore.getState().applyDeviceSnapshot({ ...fixture.snapshot, revision: base });
    const before = useAppStore.getState();

    const changed = structuredClone(fixture.snapshot);
    changed.revision = base + 1;
    changed.master.volume.value += 3;
    changed.input.gain1.value = 2;
    changed.eq.bands[0].gain_db = 9;
    changed.lists[0].slots[0].name = 'Renamed capture';
    changed.midi.channel.value = (changed.midi.channel.value ?? 0) + 1;

    useAppStore.getState().applyDeviceSnapshot(changed);
    const after = useAppStore.getState();

    expect(after.master).not.toBe(before.master);
    expect(after.master.volume).toBe(before.master.volume + 3);
    expect(after.input).not.toBe(before.input);
    expect(after.input.gain1?.value).toBe(2);
    expect(after.eq).not.toBe(before.eq);
    expect(after.eq[0].gain).toBe(9);
    expect(after.lists).not.toBe(before.lists);
    expect(after.lists[0].slots[0].name).toBe('Renamed capture');
    expect(after.midi).not.toBe(before.midi);
    expect(after.midi.channel?.value).toBe((before.midi.channel?.value ?? 0) + 1);

    // The untouched slices stay stable.
    expect(after.blocks).toBe(before.blocks);
    expect(after.availableBlocks).toBe(before.availableBlocks);
    expect(after.emptySlots).toBe(before.emptySlots);
    expect(after.meters).toBe(before.meters);
    expect(after.connection).toBe(before.connection);
    expect(after.conflicts).toBe(before.conflicts);
  });

  it('reuses every other block object when one control revision changes', () => {
    const base = 8000;
    useAppStore.getState().applyDeviceSnapshot({ ...fixture.snapshot, revision: base });
    const before = useAppStore.getState();
    expect(before.blocks.length).toBeGreaterThan(1);

    useAppStore.getState().applyDeviceSnapshot(withChangedBlock(base + 1, 0));
    const after = useAppStore.getState();

    expect(after.blocks).not.toBe(before.blocks);
    expect(after.blocks[0]).not.toBe(before.blocks[0]);
    expect(after.blocks[0].controlRevision).toBe(1);
    for (let index = 1; index < before.blocks.length; index += 1) {
      expect(after.blocks[index]).toBe(before.blocks[index]);
    }
  });

  it('updates slot rows and columns when chain order is unchanged', () => {
    const base = 8100;
    useAppStore.getState().applyDeviceSnapshot({ ...fixture.snapshot, revision: base });
    const before = useAppStore.getState();
    const movedBlockIndex = 2;
    const movedPath = before.blocks[movedBlockIndex].id;

    const slotIndex = fixture.snapshot.chain.slots.findIndex(
      (slot: any) => slot.path === movedPath,
    );
    const emptyIndex = fixture.snapshot.chain.slots.findIndex(
      (slot: any) => slot.path === null,
    );
    expect(slotIndex).toBeGreaterThanOrEqual(0);
    expect(emptyIndex).toBeGreaterThanOrEqual(0);

    const moved = structuredClone(fixture.snapshot);
    moved.revision = base + 1;
    moved.chain.slots[slotIndex].col += 1;
    moved.chain.slots[emptyIndex].col += 1;

    useAppStore.getState().applyDeviceSnapshot(moved);
    const after = useAppStore.getState();

    expect(after.blocks).not.toBe(before.blocks);
    expect(after.blocks[movedBlockIndex]).not.toBe(before.blocks[movedBlockIndex]);
    expect(after.blocks[movedBlockIndex].slotRow).toBe(
      before.blocks[movedBlockIndex].slotRow,
    );
    expect(after.blocks[movedBlockIndex].slotCol).toBe(
      (before.blocks[movedBlockIndex].slotCol ?? 0) + 1,
    );
    for (let index = 0; index < before.blocks.length; index += 1) {
      if (index === movedBlockIndex) continue;
      expect(after.blocks[index]).toBe(before.blocks[index]);
    }

    expect(after.emptySlots).not.toBe(before.emptySlots);
    expect(after.emptySlots[0].col).toBe(before.emptySlots[0].col + 1);
  });

  it('keeps 53-bit control revisions exact and distinguishable', () => {
    const base = 8200;
    const high = 2 ** 53 - 1;
    const low = high - 1;
    useAppStore.getState().applyDeviceSnapshot(withBlockRevision(base, 0, high));
    const before = useAppStore.getState();
    expect(before.blocks[0].controlRevision).toBe(high);

    useAppStore.getState().applyDeviceSnapshot(withBlockRevision(base + 1, 0, low));
    const after = useAppStore.getState();

    expect(after.blocks[0].controlRevision).toBe(low);
    expect(after.blocks[0].controlRevision).not.toBe(high);
    expect(after.blocks[0]).not.toBe(before.blocks[0]);
  });

  it('applies a fetched editor when its revision hash sorts below the old one', async () => {
    const base = 8300;
    useAppStore.getState().applyDeviceSnapshot({ ...fixture.snapshot, revision: base });
    const path = useAppStore.getState().blocks[0].id;

    const older = deferred<any>();
    const newer = deferred<any>();
    vi.mocked(tauriClient.selectBlock)
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);

    // The older snapshot carries the numerically higher hash; the newer one is
    // lower. Hashes are unordered, so the newer editor must still apply.
    useAppStore.getState().applyDeviceSnapshot(withBlockRevision(base + 1, 0, 9000));
    useAppStore.getState().applyDeviceSnapshot(withBlockRevision(base + 2, 0, 2));

    // The older fetch resolves first. It must not be applied, because a newer
    // request for the same path is already in flight.
    older.resolve(editorWithThreshold(path, -30));
    await new Promise((resolve) => setTimeout(resolve, 0));

    newer.resolve(editorWithThreshold(path, -20));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(controlValue(useAppStore.getState().blocks[0], 'thresh')).toBe(-20);
  });

  it('applies only the later of two overlapping fetches for one path', async () => {
    const base = 8400;
    useAppStore.getState().applyDeviceSnapshot({ ...fixture.snapshot, revision: base });
    const path = useAppStore.getState().blocks[0].id;

    const first = deferred<any>();
    const second = deferred<any>();
    vi.mocked(tauriClient.selectBlock)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    // The first fetch's snapshot has the numerically higher hash; the second
    // (later) fetch has the lower one, so a hash comparison cannot order them.
    useAppStore.getState().applyDeviceSnapshot(withBlockRevision(base + 1, 0, 9000));
    useAppStore.getState().applyDeviceSnapshot(withBlockRevision(base + 2, 0, 2));

    second.resolve(editorWithThreshold(path, -20));
    await vi.waitFor(() => {
      expect(controlValue(useAppStore.getState().blocks[0], 'thresh')).toBe(-20);
    });

    // The older fetch resolves last and must not overwrite the newer editor.
    first.resolve(editorWithThreshold(path, -30));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controlValue(useAppStore.getState().blocks[0], 'thresh')).toBe(-20);
  });
});
