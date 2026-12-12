// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { mapSnapshot } from '../ipc/mapSnapshot';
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

beforeEach(() => {
  // Seed the store with the fixture's own chain and preset so applying the
  // same snapshot takes the steady-state branch instead of the "changed on
  // device" reload branch.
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
});

describe('meters and unchanged revisions', () => {
  it('applies meters without touching the board', () => {
    useAppStore.getState().applyDeviceSnapshot(fixture.snapshot);
    const blocks = useAppStore.getState().blocks;
    useAppStore.getState().applyMeters({ input: [0.5, 0.25], output: [0.75, 0.1] });
    expect(useAppStore.getState().meters.input).toEqual([0.5, 0.25]);
    expect(useAppStore.getState().blocks).toBe(blocks);

    const meters = useAppStore.getState().meters;
    useAppStore.getState().applyMeters({ input: [0.5, 0.25], output: [0.75, 0.1] });
    expect(useAppStore.getState().meters).toBe(meters);
  });

  it('ignores a snapshot whose revision did not change', () => {
    useAppStore.getState().applyDeviceSnapshot(fixture.snapshot);
    const before = useAppStore.getState();
    useAppStore.getState().applyDeviceSnapshot({ ...fixture.snapshot });
    const after = useAppStore.getState();
    expect(after.lists).toBe(before.lists);
    expect(after.blocks).toBe(before.blocks);
    expect(after.save).toBe(before.save);
  });

  it('still applies changed meters from an unchanged-revision snapshot', () => {
    useAppStore.getState().applyDeviceSnapshot(fixture.snapshot);
    useAppStore
      .getState()
      .applyDeviceSnapshot({ ...fixture.snapshot, meters: { input: [1, 2], output: [3, 4] } });
    expect(useAppStore.getState().meters.input).toEqual([1, 2]);
    expect(useAppStore.getState().meters.output).toEqual([3, 4]);
  });
});
