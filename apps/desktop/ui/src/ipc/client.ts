import { invoke } from '@tauri-apps/api/core';
import type { Tone3000Download, Tone3000Tone } from '../data/tone3000';
import type { BlockPreset } from '../types';

export interface RustControlValue {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
}

export interface RustChainSlot {
  row: number;
  col: number;
  path: string | null;
  fixed: boolean;
  link: 'series' | 'parallel' | null;
  label: string;
  family: string;
  on: boolean | null;
}

export interface RustChainBlock {
  path: string;
  label: string;
  family: string;
  on: boolean | null;
  on_path: string;
  in_chain: boolean;
  control_revision?: number;
}

export interface RustAvailableBlock {
  path: string;
  name: string;
  desc: string;
}

export interface RustPreset {
  current: string;
  index: number | null;
  names: string[];
  list_path: string | null;
  preset_path: string | null;
}

export type RustBlockPreset = BlockPreset;

export interface RustPresetColor {
  id: string;
  value: string;
}

export interface RustMaster {
  volume: RustControlValue | null;
  tempo: RustControlValue | null;
  preset_level: RustControlValue | null;
  preset_color: RustPresetColor | null;
}

export interface RustInput {
  gain1: RustControlValue | null;
  gain2: RustControlValue | null;
  connected1: boolean | null;
  connected2: boolean | null;
}

export interface RustEqBand {
  index: number;
  device_index: number;
  enabled: boolean;
  kind: 'low_shelf' | 'high_shelf' | 'bell' | 'low_pass' | 'high_pass' | 'notch';
  frequency: number;
  gain_db: number;
  q: number;
}

export interface RustEq {
  path: string;
  on_path: string;
  enabled: boolean;
  bands: RustEqBand[];
}

export interface Tone3000Status {
  configured: boolean;
  connected: boolean;
  account: string | null;
  message: string | null;
}

export interface Tone3000FlowEvent {
  status: 'waiting' | 'complete' | 'cancelled' | 'error';
  toneId: string | null;
  message: string | null;
}

export interface Tone3000DownloadResult {
  path: string;
  name: string;
  size: number;
  kind: string;
  record: Tone3000Download;
}

export interface Tone3000DownloadSettings {
  downloadsDir: string;
  defaultDownloadsDir: string;
}

export interface RustLibrarySlot {
  index: number;
  name: string;
  used: boolean;
  active: boolean;
  used_by?: number[];
}

export interface RustLibraryList {
  path: string;
  label: string;
  kind: 'nam' | 'pnam' | 'ir' | 'vxamp';
  slot_size: number;
  active_slot: number | null;
  slots: RustLibrarySlot[];
}

export interface WifiStatus {
  available: boolean;
  ssid: string;
  password_set: boolean;
  state: string;
}

export interface RustSnapshot {
  revision: number;
  connected: boolean;
  device_name: string;
  firmware: string;
  device_id: string;
  usb_status: string;
  preset: RustPreset;
  chain: {
    router_present: boolean;
    slots: RustChainSlot[];
    blocks: RustChainBlock[];
    available_blocks: RustAvailableBlock[];
  };
  master: RustMaster;
  input: RustInput;
  meters: { input: [number, number]; output: [number, number] };
  eq: RustEq | null;
  lists: RustLibraryList[];
  auth?: AuthStatus;
  midi?: RustMidi;
}

/** Meter-only payload emitted on `device://meters` by the device actor. */
export type RustMeters = RustSnapshot['meters'];

export interface RustMidiChannel {
  path: string;
  value: number;
  min: number;
  max: number;
}

export interface RustMidiPcMap {
  path: string;
  entries: number[];
  preset_count: number;
}

export interface RustMidiController {
  path: string;
  label: string;
  scope: 'preset' | 'global';
  index: number;
  source: string;
  source_options: string[];
  address: RustControlValue | null;
  address_set: boolean;
  learn: boolean;
  position: number | null;
  links: RustMidiLink[];
}

export interface RustMidiLink {
  slot: number;
  path: string | null;
  target: RustMidiTarget | null;
  min: number;
  max: number;
  state: 'active' | 'inactive' | 'unsupported' | 'missing' | null;
  detail: string | null;
}

export interface RustMidiTarget {
  path: string;
  block: string;
  label: string;
  kind: string;
  unit: string;
  min: number;
  max: number;
  active: boolean;
  linkable: boolean;
}

export interface RustFixedCc {
  cc: number;
  path: string;
  label: string;
  behavior: string;
  target_path: string;
  available: boolean;
}

export interface RustMidiClock {
  path: string;
  value: number;
  active: boolean;
}

export interface RustMidi {
  channel: RustMidiChannel | null;
  pc_map: RustMidiPcMap | null;
  controllers: RustMidiController[];
  link_targets: RustMidiTarget[];
  fixed_cc: RustFixedCc[];
  clock: RustMidiClock | null;
}

/** Result of a PC-map Apply attempt. A conflict is not an IPC error. */
export type MidiPcMapApplyResult =
  | { status: 'applied'; snapshot: RustSnapshot }
  | { status: 'conflict'; current: number[]; snapshot: RustSnapshot };

export interface RustTunerView {
  available: boolean;
  message: string | null;
  enabled: boolean;
  note: string;
  cents: number;
  frequency: number;
  reference: number;
  level: number;
  in_tune: boolean;
}

export interface RustActorStatus {
  connected: boolean;
  transport: string;
  address: string;
  reconnect_attempt: number;
  retry_in_ms: number | null;
  pending_writes: number;
  last_error: string | null;
}

export interface RustEditorNode {
  kind: string;
  path: string;
  name: string;
  label: string;
  value: unknown;
  visible: boolean;
  desc: string;
  min: number | null;
  max: number | null;
  display_min: number | null;
  display_max: number | null;
  display_default: number | null;
  decimals: number | null;
  unit: string;
  options: string[];
  pfloat: boolean;
  vtype: string;
  item_type: string;
  on_off: { path: string; value: boolean | null } | null;
  module_value: string | null;
  rawdata: RustEditorNode | null;
  subdivision: RustEditorNode | null;
  lock: RustEditorNode | null;
  mode_options: Array<{ value: string; label: string }>;
  parameters: RustEditorNode[];
  items: RustEditorNode[];
}

export interface RustBlockEditor {
  path: string;
  label: string;
  family: string;
  on: boolean | null;
  on_path: string;
  parameters: RustEditorNode[];
  items: RustEditorNode[];
}

export interface AuthStatus {
  required: boolean;
  authenticated: boolean;
}

export interface ConnectionInfo {
  address: string;
  transport: string;
  device_name: string;
  firmware: string;
  node_count: number;
  auth?: AuthStatus;
}

export interface PortInfo {
  device: string;
  description: string;
  usb: boolean;
  vendor_id: string | null;
  product_id: string | null;
}

export interface RustLocalCapture {
  path: string;
  name: string;
  relative: string;
  kind: 'nam' | 'pnam' | 'ir' | 'vxamp';
  size: number;
}

export interface RustLocalScan {
  root: string;
  files: RustLocalCapture[];
  truncated: boolean;
}

export interface RustUploadPreflight {
  kind: 'nam' | 'pnam' | 'ir' | 'vxamp';
  name: string;
  file_size: number;
  slot_size: number;
  slot: number;
  overwrite: string | null;
  ready: boolean;
  warnings: string[];
}

export interface RustUploadResult {
  target: string;
  slot: number;
  name: string;
  chunks: number;
  payload_bytes: number;
}

export interface RustUploadProgress {
  id: string;
  kind: 'nam' | 'pnam' | 'ir' | 'vxamp';
  target: string;
  slot: number;
  name: string;
  ack: number;
  total_acks: number;
  progress: number;
  bytes_sent: number;
  total_bytes: number;
}

export interface RustUploadCompletion {
  cancelled: boolean;
  result: RustUploadResult | null;
  snapshot: RustSnapshot;
}

export interface RustDownloadProgress {
  id: string;
  list_path: string;
  index: number;
  name: string;
  kind: string;
  chunk: number;
  total_chunks: number;
  progress: number;
  bytes: number;
  total_bytes: number;
}

export interface RustDownloadFile {
  path: string;
  list_path: string;
  index: number;
  name: string;
  kind: string;
  extension: string;
  bytes: number;
}

export interface RustDownloadCompletion {
  cancelled: boolean;
  file: RustDownloadFile | null;
}

export interface RustExportCompletion {
  path: string;
  preset_name: string;
  dependencies: string[];
  bytes: number;
}

export interface RustImportDependencyPlan {
  name: string;
  extension: string;
  node_path: string;
  archive_path: string;
  bytes: number;
  existing_index: number | null;
  target_index: number | null;
  action: 'compare' | 'upload' | 'reuse' | 'overwrite' | 'blocked' | string;
}

export interface RustImportPreflight {
  preset_name: string;
  preset_bytes: number;
  preset_entries: number;
  chain_blocks: string[];
  chain_changes: string[];
  target_slot: number | null;
  target_occupied_by: string | null;
  empty_slots: number[];
  dependencies: RustImportDependencyPlan[];
  blocked: boolean;
  errors: string[];
  warnings: string[];
}

export interface RustImportReport {
  preset_name: string;
  target_slot: number;
  dependencies_written: string[];
  dependencies_reused: string[];
  preset_bytes: number;
}

export interface RustImportCompletion {
  report: RustImportReport;
  snapshot: RustSnapshot;
}

export interface DiscoveredDevice {
  service: string;
  name: string;
  host: string;
  port: number;
  mac: string | null;
  valid: boolean;
}

export type BluetoothState =
  | 'ready'
  | 'off'
  | 'permission_denied'
  | 'starting'
  | 'unavailable';

export interface BluetoothStatus {
  available: boolean;
  state: BluetoothState;
  message: string | null;
  settings_available?: boolean;
}

export interface BleDevice {
  address: string;
  name: string;
  rssi: number | null;
}

export interface Bootstrap {
  product: string;
  version: string;
  platform: string;
  connected: boolean;
  demo_allowed: boolean;
  /** The Rust perf hook (`STOMPSTATION_CONNECT`) already owns the session. */
  perf_connection?: boolean;
  transports: string[];
  serial_ports: PortInfo[];
}

export const isTauriRuntime = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export const isMobileRuntime = (): boolean =>
  typeof navigator !== 'undefined' && /android|iphone|ipad/i.test(navigator.userAgent);

const activeTimers = new Map<string, ReturnType<typeof setTimeout>>();
interface CoalescedCall {
  call: () => Promise<unknown>;
  onError?: (message: string, error: unknown) => void;
  onDone?: (result: unknown, error?: unknown) => void;
}
const latestCall = new Map<string, CoalescedCall>();
const activeWrites = new Set<Promise<unknown>>();

const trackWrite = (promise: Promise<unknown>): void => {
  activeWrites.add(promise);
  void promise.finally(() => activeWrites.delete(promise));
};

const runCoalesced = (entry: CoalescedCall, fallbackError?: (message: string) => void) => {
  const write = entry.call().then(
    (result) => {
      entry.onDone?.(result);
      return result;
    },
    (error: unknown) => {
      const message = ipcErrorMessage(error);
      if (entry.onError) entry.onError(message, error);
      else if (fallbackError) fallbackError(message);
      else console.error(message);
      entry.onDone?.(undefined, error);
    },
  );
  trackWrite(write);
};

/**
 * Coalesce high-frequency writes at 50 ms. The UI keeps its local value at
 * pointer rate; the device always receives the final value. `onDone` receives
 * the raw error so callers can distinguish a stale write after reconnect.
 */
export function coalesce(
  key: string,
  call: () => Promise<unknown>,
  onError?: (message: string, error: unknown) => void,
  onDone?: (result: unknown, error?: unknown) => void,
): void {
  latestCall.set(key, { call, onError, onDone });
  const existing = activeTimers.get(key);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    activeTimers.delete(key);
    const pending = latestCall.get(key);
    latestCall.delete(key);
    if (pending) runCoalesced(pending);
  }, 50);
  activeTimers.set(key, timer);
}

/** Drop pending coalesced writes, e.g. when the connection is closing. */
export function cancelCoalesced(): void {
  for (const timer of activeTimers.values()) clearTimeout(timer);
  activeTimers.clear();
  latestCall.clear();
}

/** Run every coalesced write now, so a save cannot overtake a pending edit. */
export async function flushCoalesced(
  onError?: (message: string) => void,
): Promise<void> {
  const pending = [...latestCall.entries()];
  latestCall.clear();
  for (const [key] of pending) {
    const timer = activeTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      activeTimers.delete(key);
    }
  }
  for (const [, entry] of pending) {
    runCoalesced(entry, onError);
  }
  // Also wait for writes whose 50 ms timer already fired.
  await Promise.allSettled([...activeWrites]);
}

export function ipcErrorMessage(error: unknown): string {
  if (typeof error === 'object' && error && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

export function ipcErrorCode(error: unknown): string | null {
  if (typeof error === 'object' && error && 'code' in error) {
    return String((error as { code: unknown }).code);
  }
  return null;
}

/** True only when the backend marked the failure as safe to retry. */
export function ipcErrorRetryable(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'retryable' in error &&
    Boolean((error as { retryable?: unknown }).retryable)
  );
}

/** A write rejected because the actor reconnected before it was applied. */
export const isStaleWriteError = (error: unknown): boolean =>
  ipcErrorCode(error) === 'stale_connection' ||
  ipcErrorMessage(error).includes('connection changed before this write was sent');

export const tauriClient = {
  bootstrap: () => invoke<Bootstrap>('get_bootstrap'),
  listPorts: () => invoke<PortInfo[]>('list_serial_ports'),
  discoverWifi: () => invoke<DiscoveredDevice[]>('discover_wifi'),
  bluetoothStatus: (ask = false) =>
    invoke<BluetoothStatus>('get_bluetooth_status', { ask }),
  scanBluetooth: () => invoke<BleDevice[]>('scan_bluetooth'),
  openBluetoothSettings: () => invoke<void>('open_bluetooth_settings'),
  connect: (address: string, password?: string) =>
    invoke<ConnectionInfo>('connect', { address, password: password ?? null }),
  autoConnect: (password?: string) =>
    invoke<ConnectionInfo>('auto_connect', { password: password ?? null }),
  reconnect: () => invoke<ConnectionInfo>('reconnect'),
  setPassword: (password: string | null) =>
    invoke<AuthStatus>('set_password', { password }),
  loadDevicePassword: (address: string) =>
    invoke<string | null>('load_device_password', { address }),
  saveDevicePassword: (address: string, password: string) =>
    invoke<void>('save_device_password', { address, password }),
  forgetDevicePassword: (address: string) =>
    invoke<void>('forget_device_password', { address }),
  disconnect: () => invoke<void>('disconnect'),
  getSnapshot: () => invoke<RustSnapshot>('get_snapshot'),
  refresh: () => invoke<RustSnapshot>('refresh'),
  setForeground: (foreground: boolean) =>
    invoke<void>('set_foreground', { foreground }),
  setPaused: (paused: boolean) => invoke<void>('set_paused', { paused }),
  selectBlock: (blockPath: string) => invoke<RustBlockEditor>('select_block', { blockPath }),
  setBlock: (blockPath: string, on: boolean) => invoke<RustSnapshot>('set_block', { blockPath, on }),
  setControl: (path: string, value: unknown) => invoke<RustSnapshot>('set_control', { path, value }),
  setPreset: (name: string) => invoke<RustSnapshot>('set_preset', { name }),
  savePreset: (name?: string) => invoke<RustSnapshot>('save_preset', { name: name ?? null }),
  renamePreset: (oldName: string, newName: string) =>
    invoke<RustSnapshot>('rename_preset', { oldName, newName }),
  movePreset: (from: number, to: number) =>
    invoke<RustSnapshot>('move_preset', { from, to }),
  moveListItem: (listPath: string, from: number, to: number) =>
    invoke<RustSnapshot>('move_list_item', { listPath, from, to }),
  editChain: (edit: Record<string, unknown>) => invoke<RustSnapshot>('edit_chain', { edit }),
  setMaster: (control: string, value: number) =>
    invoke<RustSnapshot>('set_master', { control, value }),
  setInputGain: (channel: 1 | 2, value: number) =>
    invoke<RustSnapshot>('set_input_gain', { channel, value }),
  setEqBand: (index: number, field: string, value: number) =>
    invoke<RustSnapshot>('set_eq_band', { index, field, value }),
  setEqType: (index: number, value: string) =>
    invoke<RustSnapshot>('set_eq_type', { index, value }),
  setEqEnabled: (enabled: boolean) => invoke<RustSnapshot>('set_eq_enabled', { enabled }),
  setAlias: (alias: string) => invoke<RustSnapshot>('set_alias', { alias }),
  setMidiChannel: (value: number) => invoke<RustSnapshot>('set_midi_channel', { value }),
  setControllerSource: (controllerPath: string, source: string) =>
    invoke<RustSnapshot>('set_controller_source', { controllerPath, source }),
  setControllerAddress: (controllerPath: string, value: number) =>
    invoke<RustSnapshot>('set_controller_address', { controllerPath, value }),
  setControllerLearn: (controllerPath: string, on: boolean) =>
    invoke<RustSnapshot>('set_controller_learn', { controllerPath, on }),
  setControllerLink: (controllerPath: string, slot: number, target: string | null) =>
    invoke<RustSnapshot>('set_controller_link', { controllerPath, slot, target }),
  setControllerRange: (controllerPath: string, slot: number, min: number, max: number) =>
    invoke<RustSnapshot>('set_controller_range', { controllerPath, slot, min, max }),
  setMidiPcMap: (entries: number[], expectedBase: number[] | null, force: boolean) =>
    invoke<MidiPcMapApplyResult>('set_midi_pc_map', { entries, expectedBase, force }),
  getWifiStatus: () => invoke<WifiStatus>('get_wifi_status'),
  setWifiCredentials: (ssid: string, password: string | null) =>
    invoke<WifiStatus>('set_wifi_credentials', { ssid, password }),
  tunerOpen: () => invoke<RustTunerView>('tuner_open'),
  tunerPoll: () => invoke<RustTunerView>('tuner_poll'),
  tunerClose: () => invoke('tuner_close'),
  copyDiagnostics: () => invoke<string>('copy_diagnostics'),
  openProjectPage: (url: string) => invoke<void>('open_project_page', { url }),
  openTone3000Page: (url: string) => invoke<void>('open_tone3000_page', { url }),
  openTone3000DownloadsFolder: () =>
    invoke<void>('open_tone3000_downloads_folder'),
  tone3000Status: () => invoke<Tone3000Status>('tone3000_status'),
  tone3000Reconnect: () => invoke<Tone3000Status>('tone3000_reconnect'),
  tone3000DownloadSettings: () =>
    invoke<Tone3000DownloadSettings>('tone3000_download_settings'),
  tone3000SetDownloadsDir: (directory: string) =>
    invoke<Tone3000DownloadSettings>('tone3000_set_downloads_dir', { directory }),
  tone3000BeginSelect: (
    gear?: string | null,
    format?: string | null,
    prompt?: 'select_tone' | null,
  ) =>
    invoke<void>('tone3000_begin_select', {
      gear: gear ?? null,
      format: format ?? null,
      prompt: prompt ?? null,
    }),
  tone3000CancelFlow: () => invoke<void>('tone3000_cancel_flow'),
  tone3000SetForeground: (foreground: boolean) =>
    invoke<void>('tone3000_set_foreground', { foreground }),
  tone3000TakeFlow: () => invoke<Tone3000FlowEvent | null>('tone3000_take_flow'),
  tone3000List: (
    kind: string,
    gear?: string | null,
    page = 1,
    pageSize = 24,
  ) =>
    invoke<Tone3000Tone[]>('tone3000_list', {
      kind,
      gear: gear ?? null,
      page,
      pageSize,
    }),
  tone3000GetTone: (toneId: string) =>
    invoke<Tone3000Tone>('tone3000_get_tone', { toneId }),
  tone3000DownloadModel: (args: {
    toneId: string;
    toneTitle: string;
    creatorHandle: string;
    license: string;
    modelId: string;
    target?: string | null;
    slot?: number | null;
  }) =>
    invoke<Tone3000DownloadResult>('tone3000_download_model', {
      toneId: args.toneId,
      toneTitle: args.toneTitle,
      creatorHandle: args.creatorHandle,
      license: args.license,
      modelId: args.modelId,
      target: args.target ?? null,
      slot: args.slot ?? null,
    }),
  tone3000ListDownloads: () => invoke<Tone3000Download[]>('tone3000_list_downloads'),
  tone3000DeleteDownload: (id: string) =>
    invoke<boolean>('tone3000_delete_download', { id }),
  tone3000ClearDownloads: () => invoke<number>('tone3000_clear_downloads'),
  tone3000SignOut: () => invoke<void>('tone3000_sign_out'),
  listBlockPresets: (blockKey: string) =>
    invoke<RustBlockPreset[]>('list_block_presets', { blockKey }),
  saveBlockPreset: (preset: RustBlockPreset) =>
    invoke<RustBlockPreset>('save_block_preset', { preset }),
  deleteBlockPreset: (blockKey: string, name: string) =>
    invoke<boolean>('delete_block_preset', { blockKey, name }),
  openBlockPresetsFolder: (blockKey: string) =>
    invoke<void>('open_block_presets_folder', { blockKey }),
  scanCaptures: (directory: string) =>
    invoke<RustLocalScan>('scan_captures', { directory }),
  preflightUpload: (
    kind: 'nam' | 'pnam' | 'ir' | 'vxamp',
    filePath: string,
    target: string,
    slot?: number,
  ) =>
    invoke<RustUploadPreflight>('preflight_upload', {
      kind,
      filePath,
      target,
      slot: slot ?? null,
    }),
  beginUpload: (
    id: string,
    kind: 'nam' | 'pnam' | 'ir' | 'vxamp',
    filePath: string,
    target: string,
    slot?: number,
  ) =>
    invoke<RustUploadCompletion>('begin_upload', {
      id,
      kind,
      filePath,
      target,
      slot: slot ?? null,
    }),
  cancelUpload: () => invoke<boolean>('cancel_upload'),
  downloadListItem: (
    id: string,
    listPath: string,
    index: number,
    destination: string,
    overwrite = true,
  ) =>
    invoke<RustDownloadCompletion>('download_list_item', {
      id,
      listPath,
      index,
      destination,
      overwrite,
    }),
  cancelDownload: () => invoke<boolean>('cancel_download'),
  exportPreset: (index: number, destination: string, overwrite = true) =>
    invoke<RustExportCompletion>('export_preset', { index, destination, overwrite }),
  preflightPresetImport: (bundlePath: string, targetSlot?: number) =>
    invoke<RustImportPreflight>('preflight_preset_import', {
      bundlePath,
      targetSlot: targetSlot ?? null,
    }),
  importPresetBundle: (
    bundlePath: string,
    targetSlot: number,
    overwritePreset: boolean,
    overwriteDependencies: boolean,
  ) =>
    invoke<RustImportCompletion>('import_preset_bundle', {
      bundlePath,
      targetSlot,
      overwritePreset,
      overwriteDependencies,
    }),
  renameListItem: (listPath: string, index: number, newName: string) =>
    invoke<RustSnapshot>('rename_list_item', { listPath, index, newName }),
  deleteListItem: (listPath: string, index: number) =>
    invoke<RustSnapshot>('delete_list_item', { listPath, index }),
};
