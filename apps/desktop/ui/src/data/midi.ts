import type {
  Control,
  FixedCc,
  MidiController,
  MidiLink,
  MidiLinkState,
  MidiState,
  MidiTarget,
} from '../types';

/**
 * Demo MIDI data. Paths and labels mirror the firmware 2.5.3 node shapes in the
 * design spec: three preset controllers under `root\app\output\pst`, three
 * global controllers under `root\settings\misc`, a 60-entry PC map, a
 * read-only fixed-CC reference, and the MIDI clock.
 */

const address = (controllerPath: string, value: number): Control => ({
  id: `${controllerPath}\\opt1_address`,
  name: 'opt1_address',
  label: 'Address',
  kind: 'float',
  value,
  defaultValue: value,
  min: 32,
  max: 127,
  step: 1,
  unit: '',
  decimals: 0,
});

const emptyLinks = (): MidiLink[] =>
  [1, 2, 3].map((slot) => ({
    slot,
    path: null,
    target: null,
    min: 0,
    max: 100,
    state: null,
    detail: null,
  }));

const link = (
  slot: number,
  path: string,
  target: MidiTarget | null,
  state: MidiLinkState,
  detail: string | null,
  min = 0,
  max = 100,
): MidiLink => ({ slot, path, target, min, max, state, detail });

const DRIVE_GAIN: MidiTarget = {
  path: 'root\\app\\drive\\gain',
  block: 'Drive',
  label: 'Gain',
  kind: 'float',
  unit: '',
  min: 0,
  max: 10,
  active: true,
  linkable: true,
};

const ROTARY_RATE: MidiTarget = {
  path: 'root\\app\\rotary\\rate',
  block: 'Rotary',
  label: 'Rate',
  kind: 'float',
  unit: 'Hz',
  min: 0,
  max: 10,
  active: false,
  linkable: false,
};

const controller = (
  path: string,
  label: string,
  scope: MidiController['scope'],
  index: number,
  source: string,
  addressValue: number | null,
  position: number | null,
  links: MidiLink[],
): MidiController => ({
  path,
  label,
  scope,
  index,
  source,
  sourceOptions: ['Ctrl', 'MIDI CC'],
  address: addressValue != null ? address(path, addressValue) : null,
  addressSet: addressValue != null && addressValue >= 32,
  learn: false,
  position,
  links,
});

const presetController = (
  path: string,
  index: number,
  source: string,
  addressValue: number | null,
  position: number | null,
  links: MidiLink[],
): MidiController =>
  controller(path, `Controller ${index}`, 'preset', index, source, addressValue, position, links);

const globalController = (
  path: string,
  index: number,
  source: string,
  addressValue: number | null,
  position: number | null,
  links: MidiLink[],
): MidiController =>
  controller(
    path,
    `Global Controller ${index}`,
    'global',
    index,
    source,
    addressValue,
    position,
    links,
  );

const DEMO_CONTROLLERS: MidiController[] = [
  presetController('root\\app\\output\\pst\\ctl1', 1, 'MIDI CC', 42, 66.5, [
    link(1, 'root\\app\\drive\\gain', DRIVE_GAIN, 'active', null),
    ...emptyLinks().slice(1),
  ]),
  presetController('root\\app\\output\\pst\\ctl2', 2, 'Ctrl', null, 0, [
    link(1, 'root\\app\\ghost\\param', null, 'missing', null),
    ...emptyLinks().slice(1),
  ]),
  presetController('root\\app\\output\\pst\\ctl3', 3, 'MIDI CC', null, null, emptyLinks()),
  globalController('root\\settings\\misc\\ctl3', 1, 'MIDI CC', null, 0, [
    link(1, 'root\\app\\rotary\\rate', ROTARY_RATE, 'inactive', 'Not in this preset'),
    ...emptyLinks().slice(1),
  ]),
  globalController('root\\settings\\misc\\ctl4', 2, 'Ctrl', null, null, emptyLinks()),
  globalController('root\\settings\\misc\\ctl5', 3, 'MIDI CC', null, 0, emptyLinks()),
];

const DEMO_LINK_TARGETS: MidiTarget[] = [
  DRIVE_GAIN,
  {
    path: 'root\\app\\drive\\level',
    block: 'Drive',
    label: 'Level',
    kind: 'float',
    unit: '',
    min: 0,
    max: 10,
    active: true,
    linkable: true,
  },
  {
    path: 'root\\app\\amp\\gain',
    block: 'Amp',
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
  {
    path: 'root\\app\\reverb\\mix',
    block: 'Reverb',
    label: 'Mix',
    kind: 'float',
    unit: '%',
    min: 0,
    max: 100,
    active: true,
    linkable: true,
  },
];

const DEMO_FIXED_CC: FixedCc[] = [
  {
    cc: 1,
    path: 'root\\_cc1',
    label: 'Drive On/Off',
    behavior: '0–63 off · 64–127 on',
    targetPath: 'root\\app\\drive\\on_off',
    available: true,
  },
  {
    cc: 7,
    path: 'root\\_cc2',
    label: 'Output volume',
    behavior: 'continuous 0–127',
    targetPath: 'root\\app\\output\\vol',
    available: true,
  },
  {
    cc: 64,
    path: 'root\\_cc3',
    label: 'Preset up',
    behavior: 'trigger',
    targetPath: 'root\\pst_up',
    available: true,
  },
  {
    cc: 65,
    path: 'root\\_cc4',
    label: 'Preset down',
    behavior: 'trigger',
    targetPath: 'root\\pst_down',
    available: true,
  },
];

export const INITIAL_MIDI: MidiState = {
  channel: null,
  pcMap: null,
  controllers: [],
  linkTargets: [],
  fixedCc: [],
  clock: null,
};

export const DEMO_MIDI: MidiState = {
  channel: {
    path: 'root\\settings\\misc\\midi_a',
    value: 0,
    min: 0,
    max: 15,
  },
  pcMap: {
    path: 'root\\cpst',
    entries: Array.from({ length: 60 }, (_, index) => index),
    presetCount: 60,
  },
  controllers: DEMO_CONTROLLERS,
  linkTargets: DEMO_LINK_TARGETS,
  fixedCc: DEMO_FIXED_CC,
  clock: { path: 'root\\midi_tempo', value: 0, active: false },
};

export const cloneMidi = (midi: MidiState): MidiState => ({
  channel: midi.channel ? { ...midi.channel } : null,
  pcMap: midi.pcMap ? { ...midi.pcMap, entries: [...midi.pcMap.entries] } : null,
  controllers: midi.controllers.map((controller) => ({
    ...controller,
    sourceOptions: [...controller.sourceOptions],
    address: controller.address ? { ...controller.address } : null,
    links: controller.links.map((entry) => ({
      ...entry,
      target: entry.target ? { ...entry.target } : null,
    })),
  })),
  linkTargets: midi.linkTargets.map((target) => ({ ...target })),
  fixedCc: midi.fixedCc.map((entry) => ({ ...entry })),
  clock: midi.clock ? { ...midi.clock } : null,
});
