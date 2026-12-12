import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type {
  ConnectionInfo,
  RustBlockEditor,
  RustMidiLink,
  RustSnapshot,
} from './client';
import { mapMidi, mapPreset, mapSnapshot } from './mapSnapshot';
import type { ConnectionState, PresetState } from '../types';

const loadFixture = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../../../fixtures/snapshots/${name}`, import.meta.url),
      'utf8',
    ),
  ) as { snapshot: RustSnapshot; editors: Record<string, RustBlockEditor> };

const fixture = loadFixture('simulator-2.4.4.json');
const hardware = loadFixture('hardware-2.4.4.json');

const info: ConnectionInfo = {
  address: 'tcp:127.0.0.1:45678',
  transport: 'network 127.0.0.1:45678',
  device_name: 'StompStation PRO',
  firmware: '2.4.4',
  node_count: 132,
};

const connection: ConnectionState = {
  connected: true,
  connecting: false,
  mode: 'demo',
  transport: 'DEMO',
  deviceName: 'StompStation PRO',
  firmware: '2.4.4',
  pollMs: 500,
  lastPollMs: 4,
  address: 'simulated',
};

const preset: PresetState = {
  current: 'Old',
  index: 0,
  names: ['Old'],
  favorites: ['Match Brave Chorus'],
  recent: ['Dumble Clean'],
};

describe('mapSnapshot', () => {
  const mapped = mapSnapshot(fixture.snapshot, fixture.editors, info, {
    preset,
    connection,
    eq: [],
  });

  it('maps the chain with router positions and fixed slots', () => {
    expect(mapped.blocks.map((block) => block.shortName)).toEqual([
      'GATE',
      'PITCH',
      'COMP',
      'DRIVE',
      'AMP / NAM',
      'CAB',
      'MOD',
      'DELAY',
      'REVERB',
    ]);
    const amp = mapped.blocks.find((block) => block.family === 'amp')!;
    expect(amp.fixed).toBe(true);
    expect(amp.slotRow).toBe(0);
    expect(amp.slotCol).toBe(8);
    const delay = mapped.blocks.find((block) => block.family === 'delay')!;
    expect(delay.fixed).toBe(true);
  });

  it('derives the model selector and removes it from the control list', () => {
    const drive = mapped.blocks.find((block) => block.family === 'drive')!;
    expect(drive.model).toBe('Klone 3');
    expect(drive.modelOptions).toContain('Tone-King OD');
    expect(drive.controls.some((control) => control.name === 'model')).toBe(false);
    expect(drive.controls.map((control) => control.name)).toContain('gain');
    expect(drive.controls.every((control) => control.id.startsWith('root\\app\\drive\\'))).toBe(true);
  });

  it('maps the dual NAM lane', () => {
    const amp = mapped.blocks.find((block) => block.family === 'amp')!;
    expect(amp.secondLane?.model).toBe('64 Vibroverb D 2');
    expect(amp.secondLane?.enabled).toBe(true);
    expect(amp.secondLane?.controls.map((control) => control.name)).toContain('gain');
  });

  it('maps global EQ, lists, presets, and master values', () => {
    expect(mapped.eq).toHaveLength(4);
    expect(mapped.eq[0]).toMatchObject({ index: 1, deviceIndex: 1, type: 'LPS', gain: 4, frequency: 90 });
    expect(mapped.eq[3].type).toBe('HPS');
    expect(mapped.eqEnabled).toBe(true);
    expect(mapped.master.volume).toBe(72);
    expect(mapped.master.tempo).toBe(120);
    // The regenerated simulator fixture exposes the current `pst\level`
    // preset level, which is 0.0 dB at its default.
    expect(mapped.master.presetLevel).toBe(0);
    expect(mapped.master.presetLevelAvailable).toBe(true);
    expect(mapped.preset.favorites).toEqual(['Match Brave Chorus']);
    expect(mapped.preset.recent).toEqual(['Dumble Clean']);
    const ir = mapped.lists.find((list) => list.kind === 'ir')!;
    expect(ir.id).toBe('ir_list');
    expect(ir.slots[0].name).toBe('TJ3 58BND310');
    expect(ir.activeSlot).toBe(0);
  });

  it('maps the per-preset LED colour', () => {
    const snapshot = structuredClone(fixture.snapshot);
    snapshot.master.preset_color = {
      id: 'root\\app\\output\\pst\\color',
      value: '001cff',
    };

    const mappedColor = mapSnapshot(snapshot, fixture.editors, info, {
      preset,
      connection,
      eq: [],
    });

    expect(mappedColor.master.presetColor).toBe('001cff');
    expect(mappedColor.master.presetColorId).toBe('root\\app\\output\\pst\\color');
  });

  it('maps global input settings and the 2.5.3 preset level range', () => {
    const snapshot = structuredClone(fixture.snapshot);
    snapshot.master.preset_level = {
      id: 'root\\app\\output\\pst\\level',
      label: 'Preset level',
      value: 3.4,
      min: -20,
      max: 20,
      step: 0.1,
      unit: 'dB',
    };
    snapshot.input = {
      gain1: {
        id: 'root\\settings\\input\\gain1',
        label: 'In 1 digital gain',
        value: -3.5,
        min: -15,
        max: 15,
        step: 0.1,
        unit: 'dB',
      },
      gain2: null,
      connected1: true,
      connected2: false,
    };
    const mappedInput = mapSnapshot(snapshot, fixture.editors, info, {
      preset,
      connection,
      eq: [],
    });
    expect(mappedInput.master.presetLevel).toBe(3.4);
    expect(mappedInput.master.presetLevelMin).toBe(-20);
    expect(mappedInput.master.presetLevelMax).toBe(20);
    expect(mappedInput.master.presetLevelStep).toBe(0.1);
    expect(mappedInput.input.gain1).toMatchObject({
      label: 'In 1 digital gain',
      value: -3.5,
      min: -15,
      max: 15,
      step: 0.1,
      unit: 'dB',
    });
    expect(mappedInput.input.gain2).toBeNull();
    expect(mappedInput.input.connected1).toBe(true);
    expect(mappedInput.input.connected2).toBe(false);
  });

  it('switches connection state to the device transport', () => {
    expect(mapped.connection.mode).toBe('device');
    expect(mapped.connection.connected).toBe(true);
    expect(mapped.connection.transport).toContain('127.0.0.1');
    expect(mapped.connection.firmware).toBe('2.4.4');
  });
});

describe('hardware 2.4.4 fixture', () => {
  const mapped = mapSnapshot(hardware.snapshot, hardware.editors, info, {
    preset,
    connection,
    eq: [],
  });

  it('maps the twelve-block hardware chain and two empty slots', () => {
    expect(mapped.blocks).toHaveLength(12);
    expect(mapped.blocks[0]).toMatchObject({ family: 'gate', on: false });
    expect(mapped.blocks.find((block) => block.family === 'amp')?.fixed).toBe(true);
    expect(mapped.blocks.map((block) => block.label)).toContain('Expression');
  });

  it('follows the active NAM/PNAM type when choosing the drive model loader', () => {
    const editors = structuredClone(hardware.editors);
    const drive = editors['root\\app\\drive'];
    const param = (name: string) => drive.parameters.find((node) => node.name === name)!;
    param('type').value = 'Parametric NAM';
    param('model').visible = false;
    param('gain').visible = false;
    param('pmodel').visible = true;
    param('pmodel').value = 'Analogman King Of Tone v4 HiGain OD';
    for (const name of ['p1', 'p2', 'p3']) param(name).visible = true;

    const mappedPnam = mapSnapshot(hardware.snapshot, editors, info, {
      preset,
      connection,
      eq: [],
    });
    const pnamDrive = mappedPnam.blocks.find((block) => block.family === 'drive')!;
    expect(pnamDrive.modelControlId).toBe('root\\app\\drive\\pmodel');
    expect(pnamDrive.model).toBe('Analogman King Of Tone v4 HiGain OD');
    expect(pnamDrive.modelOptions).toContain('ChowCentaur');
    expect(pnamDrive.controls.map((control) => control.name)).toEqual(
      expect.arrayContaining(['p1', 'p2', 'p3']),
    );
    expect(pnamDrive.controls.some((control) => control.name === 'model')).toBe(false);
    expect(pnamDrive.controls.some((control) => control.name === 'gain')).toBe(false);
  });

  it('normalizes 0-based firmware EQ indices to the 1-4 UI contract', () => {
    expect(mapped.eq.map((band) => band.index)).toEqual([1, 2, 3, 4]);
    expect(mapped.eq.map((band) => band.deviceIndex)).toEqual([0, 1, 2, 3]);
    expect(mapped.eq.map((band) => band.gain)).toEqual([0, 0, 0, 0]);
  });

  it('keeps real firmware names and group-hosted controls', () => {
    const comp = mapped.blocks.find((block) => block.family === 'comp')!;
    expect(comp.controls.map((control) => control.name)).toContain('sensitivity');
    expect(comp.controls.map((control) => control.name)).toContain('makeup');
    const delay = mapped.blocks.find((block) => block.family === 'delay')!;
    expect(delay.groups.some((group) => group.id.endsWith('dlytime'))).toBe(true);
    const cab = mapped.blocks.find((block) => block.family === 'cab')!;
    expect(cab.controls.map((control) => control.name)).toEqual(
      expect.arrayContaining(['lo_cut', 'hi_cut', 'blend']),
    );
    expect(cab.model).toBeTruthy();
    const mod = mapped.blocks.find((block) => block.id.endsWith('\\mod'))!;
    expect(mod.groups.some((group) => group.id.endsWith('rate'))).toBe(true);
  });

  it('reuses the preset object when a poll has unchanged content', () => {
    const first = mapPreset(fixture.snapshot, preset);
    const polled = structuredClone(fixture.snapshot);
    const second = mapPreset(polled, first);
    expect(second).toBe(first);

    polled.preset.current = 'Changed';
    const third = mapPreset(polled, first);
    expect(third).not.toBe(first);
    expect(third.current).toBe('Changed');
  });

  it('maps the real 60-name preset list and five capture lists', () => {
    expect(mapped.preset.names).toHaveLength(60);
    expect(mapped.master.presetLevelAvailable).toBe(false);
    expect(mapped.master.tempoMin).toBe(30);
    expect(mapped.master.tempoMax).toBe(240);
    expect(mapped.eqEnabled).toBe(false);
    expect(mapped.lists).toHaveLength(5);
    expect(mapped.lists.map((list) => list.kind)).toEqual([
      'nam',
      'pnam',
      'nam',
      'pnam',
      'ir',
    ]);
  });
});

describe('mapMidi', () => {
  const emptyLinks = (): RustMidiLink[] =>
    [1, 2, 3].map((slot) => ({
      slot,
      path: null,
      target: null,
      min: 0,
      max: 100,
      state: null,
      detail: null,
    }));

  const withMidi = (): RustSnapshot => {
    const snapshot = structuredClone(fixture.snapshot);
    snapshot.midi = {
      channel: { path: 'root\\settings\\misc\\midi_a', value: 4, min: 0, max: 15 },
      pc_map: {
        path: 'root\\cpst',
        entries: Array.from({ length: 60 }, (_, index) => index),
        preset_count: 60,
      },
      controllers: [
        {
          path: 'root\\app\\output\\pst\\ctl1',
          label: 'Controller 1',
          scope: 'preset',
          index: 1,
          source: 'MIDI CC',
          source_options: ['Ctrl', 'MIDI CC'],
          address: {
            id: 'root\\app\\output\\pst\\ctl1\\opt1_address',
            label: 'Address',
            value: 42,
            min: 32,
            max: 127,
            step: 1,
            unit: '',
          },
          address_set: true,
          learn: false,
          position: 66.5,
          links: [
            {
              slot: 1,
              path: 'root\\app\\drive\\gain',
              target: {
                path: 'root\\app\\drive\\gain',
                block: 'Drive',
                label: 'Gain',
                kind: 'float',
                unit: '',
                min: 0,
                max: 10,
                active: true,
                linkable: true,
              },
              min: 0,
              max: 100,
              state: 'active',
              detail: null,
            },
            ...emptyLinks().slice(1),
          ],
        },
        {
          path: 'root\\app\\output\\pst\\ctl2',
          label: 'Controller 2',
          scope: 'preset',
          index: 2,
          source: 'Ctrl',
          source_options: ['Ctrl', 'MIDI CC'],
          address: null,
          address_set: false,
          learn: false,
          position: 0,
          links: [
            {
              slot: 1,
              path: 'root\\app\\ghost\\param',
              target: null,
              min: 0,
              max: 100,
              state: 'missing',
              detail: null,
            },
            ...emptyLinks().slice(1),
          ],
        },
        {
          path: 'root\\app\\output\\pst\\ctl3',
          label: 'Controller 3',
          scope: 'preset',
          index: 3,
          source: 'MIDI CC',
          source_options: ['Ctrl', 'MIDI CC'],
          address: null,
          address_set: false,
          learn: false,
          position: null,
          links: emptyLinks(),
        },
        {
          path: 'root\\settings\\misc\\ctl3',
          label: 'Global Controller 1',
          scope: 'global',
          index: 1,
          source: 'MIDI CC',
          source_options: ['Ctrl', 'MIDI CC'],
          address: null,
          address_set: false,
          learn: false,
          position: 0,
          links: [
            {
              slot: 1,
              path: 'root\\app\\rotary\\rate',
              target: {
                path: 'root\\app\\rotary\\rate',
                block: 'Rotary',
                label: 'Rate',
                kind: 'float',
                unit: 'Hz',
                min: 0,
                max: 10,
                active: false,
                linkable: false,
              },
              min: 0,
              max: 100,
              state: 'inactive',
              detail: 'Not in this preset',
            },
            ...emptyLinks().slice(1),
          ],
        },
        {
          path: 'root\\settings\\misc\\ctl4',
          label: 'Global Controller 2',
          scope: 'global',
          index: 2,
          source: 'Ctrl',
          source_options: ['Ctrl', 'MIDI CC'],
          address: null,
          address_set: false,
          learn: false,
          position: null,
          links: emptyLinks(),
        },
        {
          path: 'root\\settings\\misc\\ctl5',
          label: 'Global Controller 3',
          scope: 'global',
          index: 3,
          source: 'MIDI CC',
          source_options: ['Ctrl', 'MIDI CC'],
          address: null,
          address_set: false,
          learn: false,
          position: 0,
          links: emptyLinks(),
        },
      ],
      link_targets: [
        {
          path: 'root\\app\\drive\\gain',
          block: 'Drive',
          label: 'Gain',
          kind: 'float',
          unit: '',
          min: 0,
          max: 10,
          active: true,
          linkable: true,
        },
        {
          path: 'root\\app\\delay\\mix',
          block: 'Delay',
          label: 'Mix',
          kind: 'float',
          unit: '%',
          min: 0,
          max: 100,
          active: true,
          linkable: true,
        },
      ],
      fixed_cc: [
        {
          cc: 1,
          path: 'root\\_cc1',
          label: 'Drive On/Off',
          behavior: '0–63 off · 64–127 on',
          target_path: 'root\\app\\drive\\on_off',
          available: true,
        },
        {
          cc: 64,
          path: 'root\\_cc3',
          label: 'Preset up',
          behavior: 'trigger',
          target_path: 'root\\pst_up',
          available: true,
        },
      ],
      clock: { path: 'root\\midi_tempo', value: 120, active: true },
    };
    return snapshot;
  };

  it('maps channel, PC map, six controllers, link states, fixed CC, and clock', () => {
    const midi = mapMidi(withMidi());

    expect(midi.channel).toEqual({
      path: 'root\\settings\\misc\\midi_a',
      value: 4,
      min: 0,
      max: 15,
    });
    expect(midi.pcMap).toMatchObject({ path: 'root\\cpst', presetCount: 60 });
    expect(midi.pcMap?.entries).toHaveLength(60);
    expect(midi.pcMap?.entries[0]).toBe(0);
    expect(midi.pcMap?.entries[59]).toBe(59);

    expect(midi.controllers).toHaveLength(6);
    expect(midi.controllers.filter((c) => c.scope === 'preset')).toHaveLength(3);
    expect(midi.controllers.filter((c) => c.scope === 'global')).toHaveLength(3);

    const ctl1 = midi.controllers[0];
    expect(ctl1.label).toBe('Controller 1');
    expect(ctl1.address).toMatchObject({ value: 42, min: 32, max: 127 });
    expect(ctl1.addressSet).toBe(true);
    expect(ctl1.position).toBe(66.5);
    expect(ctl1.links).toHaveLength(3);
    expect(ctl1.links[0]).toMatchObject({
      slot: 1,
      path: 'root\\app\\drive\\gain',
      state: 'active',
    });
    expect(ctl1.links[0].target).toMatchObject({
      block: 'Drive',
      label: 'Gain',
      active: true,
      linkable: true,
    });
    expect(ctl1.links[1].state).toBeNull();

    const ctl2 = midi.controllers[1];
    expect(ctl2.links[0].state).toBe('missing');
    expect(ctl2.links[0].target).toBeNull();

    const g1 = midi.controllers[3];
    expect(g1.scope).toBe('global');
    expect(g1.links[0].state).toBe('inactive');
    expect(g1.links[0].detail).toBe('Not in this preset');

    expect(midi.linkTargets).toHaveLength(2);
    expect(midi.fixedCc).toHaveLength(2);
    expect(midi.fixedCc[0]).toMatchObject({ cc: 1, targetPath: 'root\\app\\drive\\on_off' });
    expect(midi.clock).toMatchObject({ value: 120, active: true });
  });

  it('returns an empty MIDI state when the snapshot has no midi', () => {
    const snapshot = structuredClone(fixture.snapshot);
    delete snapshot.midi;
    const midi = mapMidi(snapshot);
    expect(midi.channel).toBeNull();
    expect(midi.pcMap).toBeNull();
    expect(midi.controllers).toEqual([]);
    expect(midi.linkTargets).toEqual([]);
    expect(midi.fixedCc).toEqual([]);
    expect(midi.clock).toBeNull();
  });
});
