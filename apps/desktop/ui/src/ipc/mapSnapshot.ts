import type {
  Block,
  BlockFamily,
  ConnectionState,
  Control,
  ControlGroup,
  DeviceConflict,
  EqBand,
  EqBandType,
  InputState,
  LibraryList,
  MasterState,
  MeterState,
  MidiState,
  MidiTarget,
  PresetState,
  SaveState,
} from '../types';
import type {
  ConnectionInfo,
  RustBlockEditor,
  RustControlValue,
  RustEditorNode,
  RustMidiTarget,
  RustSnapshot,
} from './client';

const FAMILY_NAMES: Record<string, BlockFamily> = {
  gate: 'gate',
  pitch: 'pitch',
  comp: 'comp',
  drive: 'drive',
  amp: 'amp',
  cab: 'cab',
  mod: 'mod',
  delay: 'delay',
  reverb: 'reverb',
  vxamp: 'vxamp',
  utility: 'utility',
};

const FAMILY_BY_NAME: Record<string, BlockFamily> = {
  gate: 'gate',
  pitch: 'pitch',
  pitch_time: 'pitch',
  comp: 'comp',
  dyna_comp: 'comp',
  drive: 'drive',
  dtchr: 'drive',
  pcm42: 'drive',
  amp: 'amp',
  ir: 'cab',
  mod: 'mod',
  mod_pre: 'mod',
  chorus: 'mod',
  flanger: 'mod',
  rotary: 'mod',
  delay: 'delay',
  delay2: 'delay',
  reverb: 'reverb',
  reverb2: 'reverb',
  vxamp: 'vxamp',
};

const SHORT_NAMES: Record<BlockFamily, string> = {
  gate: 'GATE',
  pitch: 'PITCH',
  comp: 'COMP',
  drive: 'DRIVE',
  amp: 'AMP / NAM',
  cab: 'CAB',
  mod: 'MOD',
  delay: 'DELAY',
  reverb: 'REVERB',
  vxamp: 'VXAMP',
  utility: 'UTILITY',
};

const EQ_KINDS: Record<string, EqBandType> = {
  low_shelf: 'LPS',
  high_shelf: 'HPS',
  bell: 'BP',
  low_pass: 'LP',
  high_pass: 'HP',
  notch: 'BP',
};

const isGroup = (node: RustEditorNode) => node.kind === 'group' || node.kind === 'time';

const toControl = (node: RustEditorNode): Control => {
  const kind =
    node.kind === 'pfloat'
      ? 'pfloat'
      : node.kind === 'enum' || node.kind === 'choice'
        ? 'choice'
        : node.kind === 'bool'
          ? 'bool'
          : node.kind === 'text'
            ? 'text'
            : 'float';
  const range = Math.abs((node.max ?? 1) - (node.min ?? 0));
  const decimals = node.decimals ?? (range <= 10 ? 1 : 0);
  const displayRange = Math.abs((node.display_max ?? 1) - (node.display_min ?? 0));
  const step =
    kind === 'float' || kind === 'pfloat'
      ? node.decimals != null
        ? 10 ** -Math.min(4, node.decimals)
        : (node.pfloat ? displayRange : range) <= 10
          ? 0.1
          : (node.pfloat ? displayRange : range) <= 100
            ? 1
            : 10
      : 1;

  return {
    id: node.path,
    name: node.name,
    label:
      node.kind === 'pfloat'
        ? node.label || node.desc || node.name
        : node.desc || node.label || node.name,
    kind,
    value:
      kind === 'bool'
        ? Boolean(node.value)
        : kind === 'float' || kind === 'pfloat'
          ? Number(node.value ?? 0)
          : String(node.value ?? ''),
    defaultValue:
      typeof node.value === 'number' ? node.value : String(node.value ?? ''),
    min: node.min ?? undefined,
    max: node.max ?? undefined,
    step,
    unit: node.unit || undefined,
    options: node.options.length ? [...node.options] : undefined,
    visible: node.visible,
    decimals,
    pfloat: node.pfloat,
    displayMin: node.display_min ?? undefined,
    displayMax: node.display_max ?? undefined,
  };
};

const toGroup = (node: RustEditorNode): ControlGroup => {
  const controls = node.parameters.filter((child) => child.visible).map(toControl);
  if (node.kind === 'time' && node.rawdata) {
    const raw = node.rawdata;
    controls.unshift({
      ...toControl(raw),
      name: node.name,
      label: node.label || 'Time',
    });
  }
  return {
    id: node.path,
    label: node.label || node.name,
    itemType: node.item_type || 'vfolder',
    enabled: node.on_off?.value ?? undefined,
    onOffId: node.on_off?.path,
    modePath: node.mode_options.length > 0 ? node.path : undefined,
    modeValue: node.module_value ?? undefined,
    modeOptions: node.mode_options.length > 0 ? node.mode_options : undefined,
    controls,
    groups: node.items.filter(isGroup).map(toGroup),
  };
};

const flatControls = (editor: RustBlockEditor): RustEditorNode[] => {
  const out: RustEditorNode[] = [...editor.parameters];
  const walk = (nodes: RustEditorNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'group' || node.kind === 'time') {
        out.push(...node.parameters);
        walk(node.items);
      }
    }
  };
  walk(editor.items);
  return out;
};

const findModel = (nodes: RustEditorNode[]) => {
  const models = nodes.filter(
    (node) =>
      (node.kind === 'choice' || node.kind === 'enum') &&
      (node.name === 'model' || node.name === 'pmodel' || node.name === 'ir') &&
      node.options.length > 0,
  );
  // NAM and Parametric NAM keep both loaders in the editor, but only the
  // active one is visible. Prefer it so the shell/loader follows the type.
  return models.find((node) => node.visible) ?? models[0];
};

export const mapBlock = (
  snapshot: RustSnapshot,
  editor: RustBlockEditor,
  index: number,
): Block => {
  const name = editor.path.split('\\').pop() ?? editor.path;
  const family = FAMILY_BY_NAME[name] ?? FAMILY_NAMES[editor.family] ?? 'utility';
  const slot = snapshot.chain.slots.find((candidate) => candidate.path === editor.path);
  const chainBlock = snapshot.chain.blocks.find(
    (candidate) => candidate.path === editor.path,
  );
  const allControls = flatControls(editor);
  const modelControl = findModel(editor.parameters) ?? findModel(allControls);
  const directControls = editor.parameters
    .filter((node) => node.path !== modelControl?.path && node.visible)
    .map(toControl);
  const groups = editor.items.filter(isGroup).map(toGroup);
  const laneGroup = editor.items.find(
    (node) =>
      isGroup(node) &&
      (node.name === 'nam2' ||
        node.name === 'ir2' ||
        node.path.endsWith('\\nam2') ||
        node.path.endsWith('\\ir2')),
  );
  const laneModel = laneGroup ? findModel(laneGroup.parameters) ?? findModel(laneGroup.items.flatMap((item) => item.parameters)) : undefined;
  const laneControls = laneGroup
    ? [...laneGroup.parameters, ...laneGroup.items.flatMap((item) => item.parameters)]
        .filter((node) => !isGroup(node) && node.path !== laneModel?.path && node.visible)
        .map(toControl)
    : [];

  return {
    id: editor.path,
    label: editor.label,
    shortName: name === 'parametric_eq' ? 'PEQ' : SHORT_NAMES[family],
    family,
    on: editor.on ?? slot?.on ?? false,
    fixed: slot?.fixed ?? false,
    link: slot?.link ?? 'series',
    model: modelControl ? String(modelControl.value) : editor.label,
    modelOptions: modelControl?.options.length ? [...modelControl.options] : undefined,
    modelControlId: modelControl?.path,
    controls: directControls,
    groups,
    footswitch: index + 1,
    slotRow: slot?.row,
    slotCol: slot?.col,
    controlRevision: chainBlock?.control_revision ?? 0,
    secondLane: laneGroup
      ? {
          id: laneGroup.path,
          label: laneGroup.label || laneGroup.name,
          model: laneModel ? String(laneModel.value) : laneGroup.label,
          modelOptions: laneModel?.options.length ? [...laneModel.options] : [],
          enabled: laneGroup.on_off?.value ?? true,
          modelControlId: laneModel?.path,
          onOffId: laneGroup.on_off?.path,
          controls: laneControls,
        }
      : undefined,
  };
};

export interface MappedDevice {
  blocks: Block[];
  availableBlocks: Array<{ id: string; label: string; desc: string }>;
  master: MasterState;
  input: InputState;
  eq: EqBand[];
  eqEnabled: boolean;
  lists: LibraryList[];
  preset: PresetState;
  meters: MeterState;
  midi: MidiState;
  connection: ConnectionState;
}

export const mapAvailableBlocks = (
  snapshot: RustSnapshot,
): Array<{ id: string; label: string; desc: string }> =>
  snapshot.chain.available_blocks.map((block) => ({
    id: block.path,
    label: block.name,
    desc: block.desc,
  }));

export const mapMaster = (snapshot: RustSnapshot): MasterState => ({
  volume: snapshot.master.volume?.value ?? snapshot.master.volume?.min ?? 0,
  volumeMin: snapshot.master.volume?.min ?? 0,
  volumeMax: snapshot.master.volume?.max ?? 100,
  presetLevel: snapshot.master.preset_level?.value ?? 0,
  presetLevelAvailable: snapshot.master.preset_level != null,
  presetLevelMin: snapshot.master.preset_level?.min ?? -20,
  presetLevelMax: snapshot.master.preset_level?.max ?? 20,
  presetLevelStep:
    snapshot.master.preset_level && snapshot.master.preset_level.step > 0
      ? snapshot.master.preset_level.step
      : 0.1,
  presetColor: snapshot.master.preset_color?.value.toLowerCase(),
  presetColorId: snapshot.master.preset_color?.id,
  tempo: snapshot.master.tempo?.value ?? 120,
  tempoMin: snapshot.master.tempo?.min ?? 20,
  tempoMax: snapshot.master.tempo?.max ?? 300,
});

const toGlobalControl = (
  control: RustControlValue | null,
  label: string,
): Control | null => {
  if (!control) return null;
  return {
    id: control.id,
    name: control.id.split('\\').pop() ?? control.id,
    label: control.label || label,
    kind: 'float',
    value: control.value,
    min: control.min,
    max: control.max,
    step: control.step > 0 ? control.step : 0.1,
    defaultValue: control.value,
    unit: control.unit || undefined,
    decimals: 1,
  };
};

export const mapInput = (snapshot: RustSnapshot): InputState => ({
  gain1: toGlobalControl(snapshot.input?.gain1 ?? null, 'In 1 digital gain'),
  gain2: toGlobalControl(snapshot.input?.gain2 ?? null, 'In 2 digital gain'),
  connected1: snapshot.input?.connected1 ?? null,
  connected2: snapshot.input?.connected2 ?? null,
});

const toMidiTarget = (target: RustMidiTarget): MidiTarget => ({
  path: target.path,
  block: target.block,
  label: target.label,
  kind: target.kind,
  unit: target.unit,
  min: target.min,
  max: target.max,
  active: target.active,
  linkable: target.linkable,
});

/**
 * Map the snake_case `midi` snapshot section into the camelCase `MidiState`
 * the UI consumes. Old snapshots (and fixtures) omit `midi`, so default to an
 * empty state instead of treating the absence as an error.
 */
export const mapMidi = (snapshot: RustSnapshot): MidiState => {
  const midi = snapshot.midi;
  if (!midi) {
    return {
      channel: null,
      pcMap: null,
      controllers: [],
      linkTargets: [],
      fixedCc: [],
      clock: null,
    };
  }
  return {
    channel: midi.channel
      ? {
          path: midi.channel.path,
          value: midi.channel.value,
          min: midi.channel.min,
          max: midi.channel.max,
        }
      : null,
    pcMap: midi.pc_map
      ? {
          path: midi.pc_map.path,
          entries: [...midi.pc_map.entries],
          presetCount: midi.pc_map.preset_count,
        }
      : null,
    controllers: midi.controllers.map((controller) => ({
      path: controller.path,
      label: controller.label,
      scope: controller.scope,
      index: controller.index,
      source: controller.source,
      sourceOptions: [...controller.source_options],
      address: toGlobalControl(controller.address, 'Address'),
      addressSet: controller.address_set,
      learn: controller.learn,
      position: controller.position,
      links: controller.links.map((link) => ({
        slot: link.slot,
        path: link.path,
        target: link.target ? toMidiTarget(link.target) : null,
        min: link.min,
        max: link.max,
        state: link.state,
        detail: link.detail,
      })),
    })),
    linkTargets: midi.link_targets.map(toMidiTarget),
    fixedCc: midi.fixed_cc.map((entry) => ({
      cc: entry.cc,
      path: entry.path,
      label: entry.label,
      behavior: entry.behavior,
      targetPath: entry.target_path,
      available: entry.available,
    })),
    clock: midi.clock
      ? {
          path: midi.clock.path,
          value: midi.clock.value,
          active: midi.clock.active,
        }
      : null,
  };
};

export const mapEq = (
  snapshot: RustSnapshot,
  fallback: EqBand[],
): { eq: EqBand[]; eqEnabled: boolean } => ({
  eq: snapshot.eq
    ? snapshot.eq.bands.map((band) => ({
        index: band.index,
        deviceIndex: band.device_index,
        enabled: band.enabled,
        type: EQ_KINDS[band.kind] ?? 'BP',
        frequency: band.frequency,
        gain: band.gain_db,
        q: band.q,
      }))
    : fallback,
  eqEnabled: snapshot.eq?.enabled ?? false,
});

export const mapLists = (snapshot: RustSnapshot): LibraryList[] =>
  snapshot.lists.map((list) => ({
    id: list.path.split('\\').pop() ?? list.path,
    label: list.label,
    kind: list.kind,
    slotSize: list.slot_size,
    activeSlot: list.active_slot ?? undefined,
    slots: list.slots.map((slot) => ({
      index: slot.index,
      name: slot.name,
      used: slot.used,
      active: slot.active,
      usedBy: slot.used_by ?? [],
    })),
  }));

const sameStrings = (left: string[], right: string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const sameOptionalStrings = (left?: string[], right?: string[]): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  return sameStrings(left, right);
};

const sameOptionalNumbers = (left?: number[], right?: number[]): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.length === right.length && left.every((value, index) => value === right[index]);
};

/**
 * Structural comparators for the raw-mapped store slices. `applyDeviceSnapshot`
 * polls on a fixed cadence; most polls carry fresh objects whose content is
 * identical to the previous mapping. Keeping the previous reference when a
 * comparator says equal avoids re-rendering subscribers that select the slice.
 *
 * Every field the UI reads is compared (floats and arrays by strict value and
 * order), so a reused reference is indistinguishable from a fresh mapping.
 */
export const sameControl = (left: Control | null, right: Control | null): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.label === right.label &&
    left.kind === right.kind &&
    left.value === right.value &&
    left.min === right.min &&
    left.max === right.max &&
    left.step === right.step &&
    left.defaultValue === right.defaultValue &&
    left.unit === right.unit &&
    sameOptionalStrings(left.options, right.options) &&
    left.visible === right.visible &&
    left.decimals === right.decimals &&
    left.pfloat === right.pfloat &&
    left.displayMin === right.displayMin &&
    left.displayMax === right.displayMax &&
    left.conflict === right.conflict
  );
};

export const sameMaster = (left: MasterState, right: MasterState): boolean =>
  left.volume === right.volume &&
  left.volumeMin === right.volumeMin &&
  left.volumeMax === right.volumeMax &&
  left.presetLevel === right.presetLevel &&
  left.presetLevelAvailable === right.presetLevelAvailable &&
  left.presetLevelMin === right.presetLevelMin &&
  left.presetLevelMax === right.presetLevelMax &&
  left.presetLevelStep === right.presetLevelStep &&
  left.presetColor === right.presetColor &&
  left.presetColorId === right.presetColorId &&
  left.tempo === right.tempo &&
  left.tempoMin === right.tempoMin &&
  left.tempoMax === right.tempoMax;

export const sameInput = (left: InputState, right: InputState): boolean =>
  left.connected1 === right.connected1 &&
  left.connected2 === right.connected2 &&
  sameControl(left.gain1, right.gain1) &&
  sameControl(left.gain2, right.gain2);

const sameEqBand = (left: EqBand, right: EqBand): boolean =>
  left.index === right.index &&
  left.deviceIndex === right.deviceIndex &&
  left.enabled === right.enabled &&
  left.type === right.type &&
  left.frequency === right.frequency &&
  left.gain === right.gain &&
  left.q === right.q;

export const sameEq = (left: EqBand[], right: EqBand[]): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every((band, index) => sameEqBand(band, right[index])));

const sameLibrarySlot = (
  left: LibraryList['slots'][number],
  right: LibraryList['slots'][number],
): boolean =>
  left.index === right.index &&
  left.name === right.name &&
  left.used === right.used &&
  left.active === right.active &&
  sameOptionalNumbers(left.usedBy, right.usedBy);

const sameLibraryList = (left: LibraryList, right: LibraryList): boolean =>
  left.id === right.id &&
  left.label === right.label &&
  left.kind === right.kind &&
  left.slotSize === right.slotSize &&
  left.activeSlot === right.activeSlot &&
  left.slots.length === right.slots.length &&
  left.slots.every((slot, index) => sameLibrarySlot(slot, right.slots[index]));

export const sameLists = (left: LibraryList[], right: LibraryList[]): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every((list, index) => sameLibraryList(list, right[index])));

const sameMidiTarget = (left: MidiTarget | null, right: MidiTarget | null): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.path === right.path &&
    left.block === right.block &&
    left.label === right.label &&
    left.kind === right.kind &&
    left.unit === right.unit &&
    left.min === right.min &&
    left.max === right.max &&
    left.active === right.active &&
    left.linkable === right.linkable
  );
};

const sameMidiLink = (
  left: MidiState['controllers'][number]['links'][number],
  right: MidiState['controllers'][number]['links'][number],
): boolean =>
  left.slot === right.slot &&
  left.path === right.path &&
  sameMidiTarget(left.target, right.target) &&
  left.min === right.min &&
  left.max === right.max &&
  left.state === right.state &&
  left.detail === right.detail;

const sameMidiController = (
  left: MidiState['controllers'][number],
  right: MidiState['controllers'][number],
): boolean =>
  left.path === right.path &&
  left.label === right.label &&
  left.scope === right.scope &&
  left.index === right.index &&
  left.source === right.source &&
  sameStrings(left.sourceOptions, right.sourceOptions) &&
  sameControl(left.address, right.address) &&
  left.addressSet === right.addressSet &&
  left.learn === right.learn &&
  left.position === right.position &&
  left.links.length === right.links.length &&
  left.links.every((link, index) => sameMidiLink(link, right.links[index]));

export const sameMidi = (left: MidiState, right: MidiState): boolean => {
  if (left === right) return true;
  const sameChannel =
    left.channel === right.channel ||
    (left.channel != null &&
      right.channel != null &&
      left.channel.path === right.channel.path &&
      left.channel.value === right.channel.value &&
      left.channel.min === right.channel.min &&
      left.channel.max === right.channel.max);
  const samePcMap =
    left.pcMap === right.pcMap ||
    (left.pcMap != null &&
      right.pcMap != null &&
      left.pcMap.path === right.pcMap.path &&
      sameOptionalNumbers(left.pcMap.entries, right.pcMap.entries) &&
      left.pcMap.presetCount === right.pcMap.presetCount);
  const sameClock =
    left.clock === right.clock ||
    (left.clock != null &&
      right.clock != null &&
      left.clock.path === right.clock.path &&
      left.clock.value === right.clock.value &&
      left.clock.active === right.clock.active);
  return (
    sameChannel &&
    samePcMap &&
    sameClock &&
    left.controllers.length === right.controllers.length &&
    left.controllers.every((controller, index) =>
      sameMidiController(controller, right.controllers[index]),
    ) &&
    left.linkTargets.length === right.linkTargets.length &&
    left.linkTargets.every((target, index) =>
      sameMidiTarget(target, right.linkTargets[index]),
    ) &&
    left.fixedCc.length === right.fixedCc.length &&
    left.fixedCc.every(
      (entry, index) =>
        entry.cc === right.fixedCc[index].cc &&
        entry.path === right.fixedCc[index].path &&
        entry.label === right.fixedCc[index].label &&
        entry.behavior === right.fixedCc[index].behavior &&
        entry.targetPath === right.fixedCc[index].targetPath &&
        entry.available === right.fixedCc[index].available,
    )
  );
};

export const sameAvailableBlocks = (
  left: Array<{ id: string; label: string; desc: string }>,
  right: Array<{ id: string; label: string; desc: string }>,
): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every(
      (block, index) =>
        block.id === right[index].id &&
        block.label === right[index].label &&
        block.desc === right[index].desc,
    ));

export const sameSlots = (
  left: Array<{ row: number; col: number }>,
  right: Array<{ row: number; col: number }>,
): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every(
      (slot, index) => slot.row === right[index].row && slot.col === right[index].col,
    ));

export const sameMeters = (left: MeterState, right: MeterState): boolean =>
  left.input[0] === right.input[0] &&
  left.input[1] === right.input[1] &&
  left.output[0] === right.output[0] &&
  left.output[1] === right.output[1];

export const sameConnection = (left: ConnectionState, right: ConnectionState): boolean =>
  left.connected === right.connected &&
  left.connecting === right.connecting &&
  left.mode === right.mode &&
  left.autoSearch === right.autoSearch &&
  left.autoSearchMessage === right.autoSearchMessage &&
  left.error === right.error &&
  left.transport === right.transport &&
  left.deviceName === right.deviceName &&
  left.firmware === right.firmware &&
  left.pollMs === right.pollMs &&
  left.lastPollMs === right.lastPollMs &&
  left.address === right.address &&
  left.requiresPassword === right.requiresPassword &&
  left.authenticated === right.authenticated &&
  left.authError === right.authError;

const sameConflict = (left: DeviceConflict, right: DeviceConflict): boolean =>
  left.id === right.id &&
  left.kind === right.kind &&
  left.label === right.label &&
  left.localValue === right.localValue &&
  left.deviceValue === right.deviceValue &&
  left.blockId === right.blockId &&
  left.controlId === right.controlId &&
  left.lane === right.lane &&
  left.field === right.field &&
  left.index === right.index;

export const sameConflicts = (left: DeviceConflict[], right: DeviceConflict[]): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every((conflict, index) => sameConflict(conflict, right[index])));

export const sameSave = (left: SaveState, right: SaveState): boolean =>
  left.edited === right.edited &&
  left.saving === right.saving &&
  left.lastSaved === right.lastSaved &&
  left.revision === right.revision;

export const mapPreset = (
  snapshot: RustSnapshot,
  previous: PresetState,
): PresetState => {
  const current = snapshot.preset.current;
  const index = snapshot.preset.index ?? 0;
  // Polling produces a fresh names array every 500 ms. Reuse the previous
  // array/object when the content is unchanged so the preset rail and its
  // scroll position do not re-render on every poll.
  const names = sameStrings(previous.names, snapshot.preset.names)
    ? previous.names
    : snapshot.preset.names;
  const listPath = snapshot.preset.list_path ?? previous.listPath;
  if (
    current === previous.current &&
    index === previous.index &&
    names === previous.names &&
    listPath === previous.listPath
  ) {
    return previous;
  }
  return { ...previous, current, index, names, listPath };
};

export const mapMeters = (snapshot: RustSnapshot): MeterState => ({
  input: snapshot.meters.input,
  output: snapshot.meters.output,
});

export function mapSnapshot(
  snapshot: RustSnapshot,
  editors: Record<string, RustBlockEditor>,
  info: ConnectionInfo,
  previous: { preset: PresetState; connection: ConnectionState; eq: EqBand[] },
): MappedDevice {
  const blocks = snapshot.chain.blocks
    .map((block, index) => {
      const editor = editors[block.path];
      return editor ? mapBlock(snapshot, editor, index) : null;
    })
    .filter((block): block is Block => Boolean(block));
  const eqView = mapEq(snapshot, previous.eq);

  return {
    blocks,
    availableBlocks: mapAvailableBlocks(snapshot),
    master: mapMaster(snapshot),
    input: mapInput(snapshot),
    eq: eqView.eq,
    eqEnabled: eqView.eqEnabled,
    lists: mapLists(snapshot),
    preset: mapPreset(snapshot, previous.preset),
    meters: mapMeters(snapshot),
    midi: mapMidi(snapshot),
    connection: {
      ...previous.connection,
      connected: snapshot.connected,
      connecting: false,
      mode: 'device',
      transport: info.transport,
      deviceName: snapshot.device_name || info.device_name,
      firmware: snapshot.firmware || info.firmware,
      address: info.address,
      pollMs: 500,
      lastPollMs: 0,
      requiresPassword:
        snapshot.auth?.required ??
        info.auth?.required ??
        previous.connection.requiresPassword,
      authenticated:
        snapshot.auth?.authenticated ??
        info.auth?.authenticated ??
        previous.connection.authenticated,
    },
  };
}
