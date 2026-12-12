// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureBlockPreset } from '../lib/blockPresets';
import { captureEqPreset } from '../lib/eqPresets';
import type {
  MidiPcMapApplyResult,
  RustBlockEditor,
  RustMidi,
  RustMidiController,
  RustMidiTarget,
  RustSnapshot,
  RustUploadCompletion,
} from '../ipc/client';
import type { LibraryList } from '../types';

const loadFixture = (name: string) =>
  JSON.parse(
    readFileSync(resolve(process.cwd(), `../../../fixtures/snapshots/${name}`), 'utf8'),
  ) as { snapshot: RustSnapshot; editors: Record<string, RustBlockEditor> };

const fixture = loadFixture('simulator-2.4.4.json');
const hardware = loadFixture('hardware-2.4.4.json');

const info = {
  address: 'tcp:127.0.0.1:45678',
  transport: 'network 127.0.0.1:45678',
  device_name: 'StompStation PRO',
  firmware: '2.4.4',
  node_count: 132,
  auth: { required: false, authenticated: true },
};

const tuner = {
  available: true,
  message: null as string | null,
  enabled: true,
  note: 'A',
  cents: 0,
  frequency: 440,
  reference: 440,
  level: -20,
  in_tune: true,
};

const client = {
  connect: vi.fn(async () => info),
  autoConnect: vi.fn(async () => info),
  reconnect: vi.fn(async () => info),
  setPassword: vi.fn(async () => ({ required: true, authenticated: true })),
  loadDevicePassword: vi.fn(async () => null),
  saveDevicePassword: vi.fn(async () => undefined),
  forgetDevicePassword: vi.fn(async () => undefined),
  getSnapshot: vi.fn(async () => fixture.snapshot),
  refresh: vi.fn(async () => fixture.snapshot),
  selectBlock: vi.fn(async (path: string) => fixture.editors[path]),
  setBlock: vi.fn(async () => ({ ...fixture.snapshot, revision: fixture.snapshot.revision + 1 })),
  setControl: vi.fn(async (_path: string, _value: unknown) => fixture.snapshot),
  setMaster: vi.fn(async () => fixture.snapshot),
  setInputGain: vi.fn(async () => fixture.snapshot),
  setEqBand: vi.fn(async () => fixture.snapshot),
  setEqType: vi.fn(async () => fixture.snapshot),
  setEqEnabled: vi.fn(async () => fixture.snapshot),
  setPreset: vi.fn(async () => fixture.snapshot),
  savePreset: vi.fn(async () => fixture.snapshot),
  renamePreset: vi.fn(async () => fixture.snapshot),
  movePreset: vi.fn(async () => fixture.snapshot),
  editChain: vi.fn(async () => fixture.snapshot),
  tunerOpen: vi.fn(async () => tuner),
  tunerPoll: vi.fn(async () => tuner),
  tunerClose: vi.fn(async () => undefined),
  disconnect: vi.fn(async () => undefined),
  preflightUpload: vi.fn(),
  beginUpload: vi.fn(
    async (): Promise<RustUploadCompletion> => ({
      cancelled: false,
      result: null,
      snapshot: fixture.snapshot,
    }),
  ),
  cancelUpload: vi.fn(async () => true),
  downloadListItem: vi.fn(async () => ({ cancelled: false, file: null })),
  cancelDownload: vi.fn(async () => true),
  exportPreset: vi.fn(async () => ({
    path: '/tmp/preset.zip',
    preset_name: 'Preset',
    dependencies: [],
    bytes: 1024,
  })),
  preflightPresetImport: vi.fn(),
  importPresetBundle: vi.fn(async () => ({
    report: {
      preset_name: 'Preset',
      target_slot: 0,
      dependencies_written: [],
      dependencies_reused: [],
      preset_bytes: 32768,
    },
    snapshot: fixture.snapshot,
  })),
  renameListItem: vi.fn(async () => fixture.snapshot),
  moveListItem: vi.fn(async () => fixture.snapshot),
  deleteListItem: vi.fn(async () => fixture.snapshot),
  setMidiChannel: vi.fn(async () => fixture.snapshot),
  setControllerSource: vi.fn(async () => fixture.snapshot),
  setControllerAddress: vi.fn(async () => fixture.snapshot),
  setControllerLearn: vi.fn(async (_path: string, _on: boolean) => fixture.snapshot),
  setControllerLink: vi.fn(async () => fixture.snapshot),
  setControllerRange: vi.fn(async () => fixture.snapshot),
  setMidiPcMap: vi.fn(
    async (): Promise<MidiPcMapApplyResult> => ({ status: 'applied', snapshot: fixture.snapshot }),
  ),
  copyDiagnostics: vi.fn(async () =>
    [
      'StompStation PRO diagnostic report',
      'transport: network 127.0.0.1:45678',
      'connection: connected',
    ].join('\n'),
  ),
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

describe('device connection integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps a locked device connected for reads and closes the sheet after unlock', async () => {
    client.connect.mockResolvedValueOnce({
      ...info,
      auth: { required: true, authenticated: false },
    });
    // The snapshot now carries its own auth state, which mapSnapshot prefers
    // over the connection info. Return a locked snapshot so this test keeps
    // exercising the locked-device path.
    client.getSnapshot.mockResolvedValueOnce({
      ...fixture.snapshot,
      auth: { required: true, authenticated: false },
    });
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');

    let state = useAppStore.getState();
    expect(state.connection.connected).toBe(true);
    expect(state.connection.requiresPassword).toBe(true);
    expect(state.connection.authenticated).toBe(false);
    expect(state.connectionOpen).toBe(false);

    // Reopening the sheet and unlocking must dismiss it.
    useAppStore.getState().setConnectionOpen(true);
    await useAppStore.getState().unlockDevice('password');
    state = useAppStore.getState();
    expect(client.setPassword).toHaveBeenCalledWith('password');
    expect(state.connection.requiresPassword).toBe(true);
    expect(state.connection.authenticated).toBe(true);
    expect(state.connectionOpen).toBe(false);
  });

  it('reopens the password prompt when a write is rejected', async () => {
    client.connect.mockResolvedValueOnce({
      ...info,
      auth: { required: true, authenticated: false },
    });
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    expect(useAppStore.getState().connectionOpen).toBe(false);

    useAppStore.getState().handleWriteFailure(
      'auth-write',
      'device password required',
      { code: 'auth_required' },
    );

    const state = useAppStore.getState();
    expect(state.connectionOpen).toBe(true);
    expect(state.connection.requiresPassword).toBe(true);
    expect(state.connection.authenticated).toBe(false);
    expect(state.connection.authError).toContain('password');
  });

  it('keeps the password prompt open and reports a rejected password', async () => {
    client.connect.mockResolvedValueOnce({
      ...info,
      auth: { required: true, authenticated: false },
    });
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.setPassword.mockRejectedValueOnce({
      code: 'auth_required',
      message: 'the device rejected the password',
    });

    const unlocked = await useAppStore.getState().unlockDevice('wrong');
    const state = useAppStore.getState();
    expect(unlocked).toBe(false);
    expect(state.connection.connected).toBe(true);
    expect(state.connection.requiresPassword).toBe(true);
    expect(state.connection.authenticated).toBe(false);
    expect(state.connection.authError).toContain('rejected');
  });

  it('maps the snapshot and routes edits back through the IPC client', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const state = useAppStore.getState();
    expect(state.connection.mode).toBe('device');
    expect(state.connection.connected).toBe(true);
    expect(state.connection.transport).toContain('127.0.0.1');
    expect(state.blocks).toHaveLength(9);
    expect(state.selectedBlockId).toBe('root\\app\\gate');
    expect(state.emptySlots.length).toBeGreaterThan(0);
    expect(state.save.revision).toBe(fixture.snapshot.revision);

    await state.toggleBlock('root\\app\\amp');
    expect(client.setBlock).toHaveBeenCalledWith('root\\app\\amp', false);

    state.setControl('root\\app\\amp\\gain', 7.2);
    expect(client.setControl).toHaveBeenCalledWith('root\\app\\amp\\gain', 7.2);

    state.setMaster('volume', 66);
    expect(client.setMaster).toHaveBeenCalledWith('volume', 66);

    useAppStore.setState((current) => ({
      save: { ...current.save, edited: false },
    }));
    state.setMaster('presetLevel', 3.4);
    expect(client.setMaster).toHaveBeenCalledWith('preset_level', 3.4);
    expect(useAppStore.getState().save.edited).toBe(true);

    useAppStore.setState({
      input: {
        gain1: {
          id: 'root\\settings\\input\\gain1',
          name: 'gain1',
          label: 'In 1 digital gain',
          kind: 'float',
          value: 0,
          min: -15,
          max: 15,
          step: 0.1,
          defaultValue: 0,
          unit: 'dB',
        },
        gain2: null,
        connected1: true,
        connected2: false,
      },
    });
    const editedBefore = useAppStore.getState().save.edited;
    state.setInputGain(1, 3.4);
    expect(client.setInputGain).toHaveBeenCalledWith(1, 3.4);
    expect(useAppStore.getState().input.gain1?.value).toBe(3.4);
    expect(useAppStore.getState().save.edited).toBe(editedBefore);

    state.setEqBand(2, { gain: 3.4 });
    expect(client.setEqBand).toHaveBeenCalledWith(2, 'gain', 3.4);
    // Let the mocked coalesced writes settle so no local value is still pending.
    await new Promise((resolve) => setTimeout(resolve, 0));

    // A poll read before the toggle write must not rewind the local state.
    const stale = structuredClone(fixture.snapshot);
    stale.revision = useAppStore.getState().save.revision;
    useAppStore.getState().applyDeviceSnapshot(stale);
    expect(useAppStore.getState().blocks.find((block) => block.id === 'root\\app\\amp')?.on).toBe(false);

    const event = structuredClone(fixture.snapshot);
    event.chain.blocks = event.chain.blocks.map((block) =>
      block.path === 'root\\app\\amp' ? { ...block, on: false } : block,
    );
    event.master.volume = { ...event.master.volume!, value: 55 };
    event.meters = { input: [-30, -29], output: [-20, -19] };
    event.preset.current = useAppStore.getState().preset.current;
    // A real poll that carries a board value change bumps the revision.
    event.revision = useAppStore.getState().save.revision + 1;
    useAppStore.getState().applyDeviceSnapshot(event);
    const updated = useAppStore.getState();
    expect(updated.master.volume).toBe(55);
    expect(updated.meters.output[0]).toBe(-20);
    expect(updated.blocks.find((block) => block.id === 'root\\app\\amp')?.controls.length).toBeGreaterThan(0);

    const pitch = updated.blocks.find((block) => block.id === 'root\\app\\pitch');
    useAppStore.getState().replaceBlock('root\\app\\pitch', 'root\\app\\chorus');
    expect(client.editChain).toHaveBeenCalledWith({
      type: 'replace',
      row: pitch?.slotRow,
      col: pitch?.slotCol,
      path: 'root\\app\\chorus',
    });
  });

  it('writes the preset LED colour and records an undo step', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    useAppStore.setState({
      master: {
        ...useAppStore.getState().master,
        presetColor: '00aa00',
        presetColorId: 'root\\app\\output\\pst\\color',
      },
    });

    useAppStore.getState().setPresetColor('#FF0000');

    await vi.waitFor(() =>
      expect(client.setControl).toHaveBeenCalledWith(
        'root\\app\\output\\pst\\color',
        'ff0000',
      ),
    );
    expect(useAppStore.getState().master.presetColor).toBe('ff0000');
    expect(useAppStore.getState().save.edited).toBe(true);
    expect(useAppStore.getState().deviceUndoStack.at(-1)).toMatchObject({
      kind: 'preset-color',
      path: 'root\\app\\output\\pst\\color',
      before: '00aa00',
      after: 'ff0000',
    });

    await useAppStore.getState().undo();

    await vi.waitFor(() =>
      expect(client.setControl).toHaveBeenLastCalledWith(
        'root\\app\\output\\pst\\color',
        '00aa00',
      ),
    );
    expect(useAppStore.getState().master.presetColor).toBe('00aa00');
  });

  it('rejects an invalid preset LED colour', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    useAppStore.setState({
      master: {
        ...useAppStore.getState().master,
        presetColor: '00aa00',
        presetColorId: 'root\\app\\output\\pst\\color',
      },
    });
    client.setControl.mockClear();

    useAppStore.getState().setPresetColor('not-a-colour');

    expect(client.setControl).not.toHaveBeenCalled();
    expect(useAppStore.getState().master.presetColor).toBe('00aa00');
  });

  it('keeps the new preset LED colour when a stale poll arrives during the write', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const colourPath = 'root\\app\\output\\pst\\color';
    useAppStore.setState({
      master: {
        ...useAppStore.getState().master,
        presetColor: '00aa00',
        presetColorId: colourPath,
      },
    });

    const stale = structuredClone(fixture.snapshot);
    stale.master.preset_color = { id: colourPath, value: '00aa00' };
    stale.revision = useAppStore.getState().save.revision;
    const written = structuredClone(stale);
    written.master.preset_color = { id: colourPath, value: 'ff0000' };
    written.revision = stale.revision + 1;

    let resolveWrite: ((snapshot: RustSnapshot) => void) | undefined;
    client.setControl.mockImplementationOnce(
      () =>
        new Promise<RustSnapshot>((resolve) => {
          resolveWrite = resolve;
        }),
    );

    useAppStore.getState().setPresetColor('#FF0000');
    useAppStore.getState().applyDeviceSnapshot(stale);
    expect(useAppStore.getState().master.presetColor).toBe('ff0000');

    await vi.waitFor(() => expect(resolveWrite).toBeTypeOf('function'));
    resolveWrite!(written);
    await vi.waitFor(() =>
      expect(useAppStore.getState().save.revision).toBe(written.revision),
    );

    useAppStore.getState().applyDeviceSnapshot(stale);
    expect(useAppStore.getState().master.presetColor).toBe('ff0000');
  });

  it('reverts the preset LED colour when the write fails', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const colourPath = 'root\\app\\output\\pst\\color';
    useAppStore.setState({
      master: {
        ...useAppStore.getState().master,
        presetColor: '00aa00',
        presetColorId: colourPath,
      },
    });

    client.getSnapshot.mockRejectedValueOnce(new Error('device went offline'));
    client.setControl.mockRejectedValueOnce(new Error('device rejected the colour'));

    useAppStore.getState().setPresetColor('ff0000');

    await vi.waitFor(() =>
      expect(useAppStore.getState().master.presetColor).toBe('00aa00'),
    );
    expect(useAppStore.getState().pending).not.toContain('master.presetColor');
  });

  it('applies a Global EQ preset through the device EQ commands', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const state = useAppStore.getState();
    const preset = captureEqPreset(state.eq, 'Saved curve');
    preset.values['band.2.gain'] = 6;
    preset.values['band.2.frequency'] = 500;

    state.applyEqPreset(preset);
    expect(useAppStore.getState().eq.find((band) => band.index === 2)).toMatchObject({
      gain: 6,
      frequency: 500,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.setEqBand).toHaveBeenCalledWith(2, 'gain', 6);
    expect(client.setEqBand).toHaveBeenCalledWith(2, 'frequency', 500);
  });

  it('routes preset bundle export and import through the IPC client', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const state = useAppStore.getState();

    const exported = await state.exportPreset(2, '/tmp/preset.zip');
    expect(exported).toBe(true);
    expect(client.exportPreset).toHaveBeenCalledWith(2, '/tmp/preset.zip', true);

    const report = await state.importPreset('/tmp/preset.zip', 0, false, false);
    expect(client.importPresetBundle).toHaveBeenCalledWith(
      '/tmp/preset.zip',
      0,
      false,
      false,
    );
    expect(report?.preset_name).toBe('Preset');
    expect(client.setPreset).toHaveBeenCalled();
    expect(useAppStore.getState().save.edited).toBe(false);
  });

  it('keeps preset import failures in the activity log', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.importPresetBundle.mockRejectedValueOnce(
      new Error('preset upload failed after the dependencies were processed'),
    );

    const report = await useAppStore
      .getState()
      .importPreset('/tmp/preset.zip', 22, false, false);

    expect(report).toBeNull();
    const failure = useAppStore
      .getState()
      .activity.find((entry) => entry.title === 'Preset import failed');
    expect(failure?.detail).toContain('preset upload failed');
  });

  it('includes the full activity log in the copied diagnostic report', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    useAppStore.setState({
      activity: [
        {
          id: 'activity-test',
          time: '12:34',
          title: 'Preset import failed',
          detail: 'bundle manifest is invalid\nunsupported bundle version "1.5.12"',
          tone: 'bad',
        },
        {
          id: 'activity-test-no-detail',
          time: '12:30',
          title: 'Device synced',
          tone: 'good',
        },
      ],
    });

    useAppStore.getState().copyDiagnostics();

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const report = writeText.mock.calls[0][0];
    expect(report).toContain('activity log (newest first):');
    expect(report).toContain(
      '- 12:34 [bad] Preset import failed — bundle manifest is invalid\n  unsupported bundle version "1.5.12"',
    );
    expect(report).toContain('\n- 12:30 [good] Device synced');
    expect(report).not.toContain('Device synced —');
  });

  it('reports an empty activity log without a dangling heading', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    useAppStore.setState({ activity: [] });

    useAppStore.getState().copyDiagnostics();

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain(
      'activity log (newest first):\n- no activity recorded',
    );
  });

  it('refreshes on resume but respects an explicit disconnect', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.refresh.mockClear();
    await useAppStore.getState().resumeDevice();
    expect(client.refresh).toHaveBeenCalled();

    useAppStore.getState().disconnect();
    client.refresh.mockClear();
    await useAppStore.getState().resumeDevice();
    expect(client.refresh).not.toHaveBeenCalled();
  });

  it('reconnects to the last pedal instead of rediscovering after resume', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.refresh.mockRejectedValueOnce(new Error('socket closed'));
    client.reconnect.mockClear();
    client.autoConnect.mockClear();

    await useAppStore.getState().resumeDevice();

    expect(client.reconnect).toHaveBeenCalled();
    expect(client.autoConnect).not.toHaveBeenCalled();
  });

  it('shows a reconnect state instead of offline while restoring a dropped session', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    useAppStore.setState((state) => ({
      connection: { ...state.connection, connected: false },
    }));
    client.refresh.mockRejectedValueOnce(new Error('socket closed'));
    // A successful reconnect forces a new actor revision (Task 3), so the
    // refresh reply that restores the connection carries a bumped revision.
    // One-shot: `vi.clearAllMocks` clears calls, not implementations, so a
    // persistent value here would leak into every later refresh test.
    client.refresh.mockResolvedValueOnce({
      ...fixture.snapshot,
      revision: fixture.snapshot.revision + 1,
    });
    let resolveReconnect: (value: typeof info) => void = () => undefined;
    client.reconnect.mockImplementationOnce(
      () =>
        new Promise<typeof info>((resolve) => {
          resolveReconnect = resolve;
        }),
    );

    const resumed = useAppStore.getState().resumeDevice();
    await vi.waitFor(() =>
      expect(useAppStore.getState().connection.autoSearch).toBe('searching'),
    );
    expect(useAppStore.getState().connection.autoSearchMessage).toContain('Reconnecting');
    expect(useAppStore.getState().connection.connected).toBe(false);

    resolveReconnect(info);
    await resumed;

    expect(useAppStore.getState().connection.connected).toBe(true);
    expect(useAppStore.getState().connection.autoSearch).toBe('idle');
    expect(client.autoConnect).not.toHaveBeenCalled();

    // The one-shot reply is consumed; later tests must fall back to the
    // default fixture refresh again.
    await expect(client.refresh()).resolves.toBe(fixture.snapshot);
  });

  it('adopts the live Rust session instead of rediscovering after a WebView reload', async () => {
    // A recreated WebView boots with an empty store even though the Rust actor
    // still owns a live device connection.
    useAppStore.setState((state) => ({
      blocks: [],
      selectedBlockId: null,
      connection: {
        ...state.connection,
        connected: false,
        connecting: false,
        mode: 'device',
        autoSearch: 'idle',
        autoSearchMessage: '',
        transport: 'Not connected',
        address: '',
      },
      connectionOpen: true,
    }));
    client.reconnect.mockClear();
    client.autoConnect.mockClear();
    client.getSnapshot.mockClear();

    const restored = await useAppStore.getState().restoreDevice();

    expect(restored).toBe(true);
    expect(client.reconnect).toHaveBeenCalledTimes(1);
    expect(client.autoConnect).not.toHaveBeenCalled();
    expect(client.getSnapshot).toHaveBeenCalled();
    expect(useAppStore.getState().connection.connected).toBe(true);
    expect(useAppStore.getState().connection.address).toBe(info.address);
    expect(useAppStore.getState().connectionOpen).toBe(false);
    expect(useAppStore.getState().blocks).toHaveLength(9);
  });

  it('reports when there is no live session to adopt', async () => {
    client.reconnect.mockRejectedValueOnce({
      code: 'no_device',
      message: 'no previous device to reconnect to',
    });
    client.autoConnect.mockClear();

    const restored = await useAppStore.getState().restoreDevice();

    expect(restored).toBe(false);
    expect(client.autoConnect).not.toHaveBeenCalled();
  });

  it('keeps edits dirty across a refresh and clears them only after save', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    useAppStore.getState().toggleBlock('root\\app\\amp');
    expect(useAppStore.getState().save.edited).toBe(true);

    await useAppStore.getState().refreshDevice();
    expect(useAppStore.getState().save.edited).toBe(true);

    useAppStore.getState().savePreset();
    await vi.waitFor(() => expect(client.savePreset).toHaveBeenCalled());
    await vi.waitFor(() => expect(useAppStore.getState().save.edited).toBe(false));
  });

  it('starts every block editor fetch before awaiting any of them', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.selectBlock.mockClear();

    const pending = new Map<string, (editor: RustBlockEditor) => void>();
    client.selectBlock.mockImplementation(
      (path: string) =>
        new Promise<RustBlockEditor>((resolve) => {
          pending.set(path, resolve);
        }),
    );

    const refreshing = useAppStore.getState().refreshDevice();
    const paths = fixture.snapshot.chain.blocks.map((block) => block.path);
    await vi.waitFor(() => expect(pending.size).toBe(paths.length));

    expect(client.selectBlock).toHaveBeenCalledTimes(paths.length);
    for (const path of paths) {
      pending.get(path)?.(fixture.editors[path]);
    }
    await refreshing;

    const amp = useAppStore.getState().blocks.find((block) => block.id === 'root\\app\\amp');
    expect(amp?.controls.length).toBeGreaterThan(0);

    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
  });

  it('coalesces concurrent refreshes into one snapshot read', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.getSnapshot.mockClear();
    client.selectBlock.mockClear();

    let resolveSnapshot!: (snapshot: RustSnapshot) => void;
    client.getSnapshot.mockImplementationOnce(
      () => new Promise<RustSnapshot>((resolve) => {
        resolveSnapshot = resolve;
      }),
    );

    const first = useAppStore.getState().refreshDevice();
    const second = useAppStore.getState().refreshDevice();
    expect(client.getSnapshot).toHaveBeenCalledTimes(1);

    resolveSnapshot(fixture.snapshot);
    await Promise.all([first, second]);

    expect(client.selectBlock).toHaveBeenCalledTimes(fixture.snapshot.chain.blocks.length);
  });

  it('discards a refresh that resolves after the connection changed', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.selectBlock.mockClear();

    const pending = new Map<string, (editor: RustBlockEditor) => void>();
    client.selectBlock.mockImplementation(
      (path: string) =>
        new Promise<RustBlockEditor>((resolve) => {
          pending.set(path, resolve);
        }),
    );

    const refreshing = useAppStore.getState().refreshDevice();
    const paths = fixture.snapshot.chain.blocks.map((block) => block.path);
    await vi.waitFor(() => expect(pending.size).toBe(paths.length));

    useAppStore.getState().disconnect();
    for (const path of paths) {
      pending.get(path)?.(fixture.editors[path]);
    }
    await refreshing;

    expect(useAppStore.getState().connection.connected).toBe(false);
    expect(useAppStore.getState().lastAppliedRevision).toBeNull();

    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
  });

  it('keeps in-flight control and master values when a refresh resolves', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const gate = useAppStore.getState().blocks.find((block) => block.id === 'root\\app\\gate');
    const control = gate?.controls.find((item) => typeof item.value === 'number');
    expect(control).toBeDefined();
    const nextValue = Number(control!.value) - 1;

    client.setControl.mockImplementationOnce(() => new Promise(() => undefined));
    client.setMaster.mockImplementationOnce(() => new Promise(() => undefined));

    useAppStore.getState().setControl(control!.id, nextValue);
    useAppStore.getState().setMaster('volume', 55);
    await useAppStore.getState().refreshDevice();

    const refreshedGate = useAppStore
      .getState()
      .blocks.find((block) => block.id === 'root\\app\\gate');
    expect(
      refreshedGate?.controls.find((item) => item.id === control!.id)?.value,
    ).toBe(nextValue);
    expect(useAppStore.getState().master.volume).toBe(55);
  });

  it('does not overwrite a newer event with a slower refresh', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.selectBlock.mockClear();
    const pending = new Map<string, (editor: RustBlockEditor) => void>();
    client.selectBlock.mockImplementation(
      (path: string) =>
        new Promise<RustBlockEditor>((resolve) => {
          pending.set(path, resolve);
        }),
    );

    const refreshing = useAppStore.getState().refreshDevice();
    const paths = fixture.snapshot.chain.blocks.map((block) => block.path);
    await vi.waitFor(() => expect(pending.size).toBe(paths.length));

    useAppStore.getState().applyDeviceSnapshot({
      ...fixture.snapshot,
      revision: 9999,
      master: {
        ...fixture.snapshot.master,
        volume: { ...fixture.snapshot.master.volume!, value: 77 },
      },
    });
    for (const path of paths) pending.get(path)?.(fixture.editors[path]);
    await refreshing;

    expect(useAppStore.getState().master.volume).toBe(77);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
  });

  it('can force a full device refresh instead of reading the cached tree', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.refresh.mockClear();
    client.getSnapshot.mockClear();

    await useAppStore.getState().refreshDevice(true);

    expect(client.refresh).toHaveBeenCalled();
    expect(client.getSnapshot).not.toHaveBeenCalled();
  });

  it('forces a fresh browse after selecting a preset', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.setPreset.mockClear();
    client.refresh.mockClear();

    const preset = useAppStore.getState().preset;
    const index = preset.names.findIndex((name) => name.trim().length > 0);
    expect(index).toBeGreaterThanOrEqual(0);
    useAppStore.getState().setPreset(index);

    await vi.waitFor(() =>
      expect(client.setPreset).toHaveBeenCalledWith(preset.names[index]),
    );
    await vi.waitFor(() => expect(client.refresh).toHaveBeenCalled());
  });

  it('rolls back an optimistic revision when a preset load fails', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const previousRevision = useAppStore.getState().save.revision;
    const preset = useAppStore.getState().preset;
    const index = preset.names.findIndex((name) => name.trim().length > 0);
    expect(index).toBeGreaterThanOrEqual(0);
    client.setPreset.mockRejectedValueOnce(new Error('preset load failed'));

    useAppStore.getState().setPreset(index);
    // The optimistic bump happens synchronously, before the write settles.
    expect(useAppStore.getState().save.revision).toBe(previousRevision + 1);
    await vi.waitFor(() =>
      expect(useAppStore.getState().save.revision).toBe(previousRevision),
    );

    // The actor's next revision now carries a real board change and must not
    // be rejected by `snapshot.revision < save.revision`.
    const changed = structuredClone(fixture.snapshot);
    changed.revision = previousRevision + 1;
    changed.preset.current = useAppStore.getState().preset.current;
    changed.master.volume = {
      ...changed.master.volume!,
      value: 45,
    };
    useAppStore.getState().applyDeviceSnapshot(changed);

    expect(useAppStore.getState().master.volume).toBe(45);
    expect(useAppStore.getState().save.revision).toBe(previousRevision + 1);
  });

  it('loads a default PNAM model and its parameter controls after a type change', async () => {
    const baseEditors = structuredClone(hardware.editors);
    const driveEmpty = structuredClone(baseEditors['root\\app\\drive']);
    const driveParam = (name: string) =>
      driveEmpty.parameters.find((node) => node.name === name)!;
    driveParam('type').value = 'Parametric NAM';
    driveParam('model').visible = false;
    driveParam('gain').visible = false;
    driveParam('pmodel').visible = true;
    driveParam('pmodel').value = '';
    for (const name of ['p1', 'p2', 'p3']) driveParam(name).visible = false;

    const driveLoaded = structuredClone(driveEmpty);
    const loadedParam = (name: string) =>
      driveLoaded.parameters.find((node) => node.name === name)!;
    const firstPnam = (loadedParam('pmodel').options ?? [])[0];
    loadedParam('pmodel').value = firstPnam;
    for (const name of ['p1', 'p2', 'p3']) loadedParam(name).visible = true;

    let pmodelWritten = false;
    client.selectBlock.mockImplementation(async (path: string) => {
      if (path === 'root\\app\\drive') {
        return pmodelWritten ? driveLoaded : driveEmpty;
      }
      return baseEditors[path];
    });
    client.getSnapshot.mockResolvedValue(hardware.snapshot);
    client.setControl.mockImplementation(async (path: string) => {
      if (path === 'root\\app\\drive\\pmodel') pmodelWritten = true;
      return hardware.snapshot;
    });

    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const drive = useAppStore.getState().blocks.find((block) => block.family === 'drive')!;
    expect(drive.modelControlId).toBe('root\\app\\drive\\pmodel');

    useAppStore.getState().setControl('root\\app\\drive\\type', 'Parametric NAM');
    await vi.waitFor(
      () =>
        expect(client.setControl).toHaveBeenCalledWith(
          'root\\app\\drive\\pmodel',
          firstPnam,
        ),
      { timeout: 3_000 },
    );
    await vi.waitFor(
      () => {
        const updated = useAppStore
          .getState()
          .blocks.find((block) => block.family === 'drive')!;
        expect(updated.controls.map((control) => control.name)).toEqual(
          expect.arrayContaining(['p1', 'p2', 'p3']),
        );
      },
      { timeout: 3_000 },
    );
  });

  it('removes a non-fixed block through its router slot without losing the dirty flag', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const comp = useAppStore.getState().blocks.find((block) => block.id === 'root\\app\\comp');
    const readsBefore = client.getSnapshot.mock.calls.length;
    useAppStore.getState().removeBlock('root\\app\\comp');
    expect(client.editChain).toHaveBeenCalledWith({
      type: 'remove',
      row: comp?.slotRow,
      col: comp?.slotCol,
    });
    await vi.waitFor(() =>
      expect(client.getSnapshot.mock.calls.length).toBeGreaterThan(readsBefore),
    );
    expect(useAppStore.getState().save.edited).toBe(true);
  });

  it('deletes a capture list item through the IPC client', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const list = useAppStore
      .getState()
      .lists.find((item) => item.kind === 'nam' && item.slots.some((slot) => slot.used))!;
    const slot = list.slots.find((entry) => entry.used)!;

    useAppStore.getState().deleteCapture(list.id, slot.index);

    expect(client.deleteListItem).toHaveBeenCalledWith(
      `root\\${list.id}`,
      slot.index,
    );
    await vi.waitFor(() =>
      expect(client.deleteListItem).toHaveBeenCalledTimes(1),
    );
  });

  it('deletes several capture list items sequentially through the IPC client', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const list = useAppStore
      .getState()
      .lists.find((item) => item.kind === 'nam' && item.slots.some((slot) => slot.used))!;
    const indices = list.slots
      .filter((slot) => slot.used)
      .slice(0, 2)
      .map((slot) => slot.index);
    expect(indices).toHaveLength(2);
    client.deleteListItem.mockClear();

    await useAppStore.getState().deleteCaptures(list.id, indices);

    expect(client.deleteListItem).toHaveBeenNthCalledWith(
      1,
      `root\\${list.id}`,
      indices[0],
    );
    expect(client.deleteListItem).toHaveBeenNthCalledWith(
      2,
      `root\\${list.id}`,
      indices[1],
    );
  });

  it('clears the device chain through the router command', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const readsBefore = client.getSnapshot.mock.calls.length;

    useAppStore.getState().clearChain();

    expect(client.editChain).toHaveBeenCalledWith({ type: 'clear' });
    await vi.waitFor(() =>
      expect(client.getSnapshot.mock.calls.length).toBeGreaterThan(readsBefore),
    );
  });

  it('uploads a real path through the IPC client and highlights the refreshed slot', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const snapshot = structuredClone(fixture.snapshot);
    snapshot.revision = fixture.snapshot.revision + 1;
    client.beginUpload.mockResolvedValueOnce({
      cancelled: false,
      result: {
        target: 'root\\nam_amp',
        slot: 4,
        name: 'Test Capture',
        chunks: 5,
        payload_bytes: 2048,
      },
      snapshot,
    });

    const started = useAppStore.getState().addUpload({
      name: 'test.nam',
      size: 1024,
      kind: 'nam',
      target: 'nam_amp',
      slot: 4,
      path: '/tmp/test.nam',
    });
    expect(started).toBe(true);
    expect(client.beginUpload).toHaveBeenCalledWith(
      expect.stringMatching(/^upload-/),
      'nam',
      '/tmp/test.nam',
      'root\\nam_amp',
      4,
    );

    await vi.waitFor(() => {
      const task = useAppStore.getState().uploads.find((item) => item.file === 'test.nam');
      expect(task?.state).toBe('done');
      expect(task?.progress).toBe(100);
    });
    expect(useAppStore.getState().recentUpload).toEqual({
      target: 'nam_amp',
      slot: 4,
      name: 'Test Capture',
    });
  });

  it('reports live ACK progress and resolves a cancel after the current chunk', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    let finish!: (value: RustUploadCompletion) => void;
    client.beginUpload.mockImplementationOnce(
      () => new Promise((resolve) => {
        finish = resolve;
      }),
    );

    useAppStore.getState().addUpload({
      name: 'cancel.nam',
      size: 1024,
      kind: 'nam',
      target: 'nam_amp',
      slot: 1,
      path: '/tmp/cancel.nam',
    });
    const task = useAppStore.getState().uploads.find((item) => item.file === 'cancel.nam')!;
    expect(task.state).toBe('uploading');

    useAppStore.getState().applyUploadProgress({
      id: task.id,
      kind: 'nam',
      target: 'root\\nam_amp',
      slot: 1,
      name: 'Cancel Test',
      ack: 2,
      total_acks: 5,
      progress: 40,
      bytes_sent: 2048,
      total_bytes: 5120,
    });
    let current = useAppStore.getState().uploads.find((item) => item.id === task.id)!;
    expect(current.ack).toBe(2);
    expect(current.totalAcks).toBe(5);
    expect(current.progress).toBe(40);

    useAppStore.getState().cancelUpload();
    expect(client.cancelUpload).toHaveBeenCalled();
    current = useAppStore.getState().uploads.find((item) => item.id === task.id)!;
    expect(current.detail).toContain('cancelling');

    finish({ cancelled: true, result: null, snapshot: fixture.snapshot });
    await vi.waitFor(() =>
      expect(
        useAppStore.getState().uploads.find((item) => item.id === task.id)?.state,
      ).toBe('cancelled'),
    );
  });

  it('refuses a device upload without a readable filesystem path', async () => {
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const started = useAppStore.getState().addUpload({
      name: 'browser.nam',
      size: 512,
      kind: 'nam',
      target: 'nam_amp',
      slot: 1,
    });
    expect(started).toBe(false);
    expect(client.beginUpload).not.toHaveBeenCalled();
  });

  it('adds new blocks to the requested slot and defaults to the last slot', async () => {
    client.getSnapshot.mockResolvedValue(hardware.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => hardware.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    expect(useAppStore.getState().emptySlots).toEqual([
      { row: 0, col: 18 },
      { row: 0, col: 26 },
    ]);

    useAppStore.getState().addBlock('root\\app\\flanger', { row: 0, col: 18 });
    expect(client.editChain).toHaveBeenCalledWith({
      type: 'add',
      row: 0,
      col: 18,
      path: 'root\\app\\flanger',
    });

    client.editChain.mockClear();
    useAppStore.getState().addBlock('root\\app\\rotary');
    expect(client.editChain).toHaveBeenCalledWith({
      type: 'add',
      row: 0,
      col: 26,
      path: 'root\\app\\rotary',
    });
  });

  it('moves a block into an empty slot when dropped on a neighbouring block', async () => {
    client.getSnapshot.mockResolvedValue(hardware.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => hardware.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');

    useAppStore.getState().moveBlock('root\\app\\ir', 'root\\app\\eq');
    expect(client.editChain).toHaveBeenCalledWith({
      type: 'move',
      from: [0, 14],
      to: [0, 18],
    });

    const ids = useAppStore.getState().blocks.map((block) => block.id);
    expect(ids.indexOf('root\\app\\ir')).toBe(ids.indexOf('root\\app\\eq') + 1);
    expect(useAppStore.getState().emptySlots).toContainEqual({ row: 0, col: 14 });
  });

  it('moves a block directly into an empty slot drop target', async () => {
    client.getSnapshot.mockResolvedValue(hardware.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => hardware.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');

    useAppStore.getState().moveBlock('root\\app\\ir', 'slot:0:18');
    expect(client.editChain).toHaveBeenCalledWith({
      type: 'move',
      from: [0, 14],
      to: [0, 18],
    });
    const ir = useAppStore.getState().blocks.find((block) => block.id === 'root\\app\\ir');
    expect(ir?.slotCol).toBe(18);
    expect(useAppStore.getState().emptySlots).toContainEqual({ row: 0, col: 14 });
  });

  it('rejects empty, oversized, and duplicate names before saving as', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.savePreset.mockClear();
    const existing = useAppStore
      .getState()
      .preset.names.find((name) => name.trim().length > 0)!;

    expect(useAppStore.getState().savePresetAs('')).toBe(false);
    expect(useAppStore.getState().savePresetAs('   ')).toBe(false);
    expect(useAppStore.getState().savePresetAs('x'.repeat(64))).toBe(false);
    expect(useAppStore.getState().savePresetAs(existing)).toBe(false);
    expect(useAppStore.getState().savePresetAs(existing.toUpperCase())).toBe(false);
    expect(client.savePreset).not.toHaveBeenCalled();
    expect(useAppStore.getState().save.saving).toBe(false);
  });

  it('saves the current buffer under a new preset name', async () => {
    const updated = structuredClone(fixture.snapshot);
    updated.revision += 1;
    updated.preset.current = 'Studio Lead';
    updated.preset.names = [...updated.preset.names, 'Studio Lead'];
    updated.preset.index = updated.preset.names.length - 1;

    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    client.savePreset.mockResolvedValue(updated);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');

    client.getSnapshot.mockResolvedValue(updated);
    expect(useAppStore.getState().savePresetAs('Studio Lead')).toBe(true);
    await vi.waitFor(() =>
      expect(client.savePreset).toHaveBeenCalledWith('Studio Lead'),
    );
    await vi.waitFor(() => {
      const state = useAppStore.getState();
      expect(state.save.saving).toBe(false);
      expect(state.save.edited).toBe(false);
      expect(state.preset.current).toBe('Studio Lead');
      expect(state.preset.names).toContain('Studio Lead');
    });
  });

  it('reorders demo presets from one slot to another and keeps the current preset', () => {
    useAppStore.setState({
      connection: { ...useAppStore.getState().connection, mode: 'demo' },
      preset: {
        current: 'Second',
        index: 1,
        names: ['First', 'Second', 'Third', ''],
        favorites: [],
        recent: [],
      },
      save: { ...useAppStore.getState().save, edited: false },
    });

    useAppStore.getState().reorderPreset(1, 3);

    const state = useAppStore.getState();
    expect(state.preset.names).toEqual(['First', 'Third', '', 'Second']);
    expect(state.preset.current).toBe('Second');
    expect(state.preset.index).toBe(3);
    expect(state.save.edited).toBe(false);
  });

  it('sends a preset move to the device and applies the returned snapshot', async () => {
    const moved = structuredClone(fixture.snapshot);
    moved.revision += 1;
    const names = [...moved.preset.names];
    const [first] = names.splice(0, 1);
    names.splice(2, 0, first);
    moved.preset.names = names;
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.movePreset.mockResolvedValue(moved);

    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    useAppStore.getState().reorderPreset(0, 2);

    await vi.waitFor(() => expect(client.movePreset).toHaveBeenCalledWith(0, 2));
    await vi.waitFor(() => {
      const state = useAppStore.getState();
      expect(state.preset.names[2]).toBe(first);
      expect(state.preset.current).toBe(fixture.snapshot.preset.current);
    });
    // The optimistic reorder already produced this name order, so only the
    // device snapshot's revision proves applyDeviceSnapshot actually ran.
    await vi.waitFor(() =>
      expect(useAppStore.getState().save.revision).toBe(moved.revision),
    );
  });

  it('restores the preset order when the device rejects a move', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const before = [...useAppStore.getState().preset.names];
    const current = useAppStore.getState().preset.current;
    const index = useAppStore.getState().preset.index;
    client.movePreset.mockRejectedValueOnce(new Error('device rejected move'));

    useAppStore.getState().reorderPreset(0, 2);
    await vi.waitFor(() =>
      expect(useAppStore.getState().toast?.message).toContain('device rejected move'),
    );

    const state = useAppStore.getState();
    expect(state.preset.names).toEqual(before);
    expect(state.preset.current).toBe(current);
    expect(state.preset.index).toBe(index);
    expect(state.activity[0].title).toBe('Preset reorder failed');
    expect(state.activity[0].tone).toBe('warn');
  });

  it('reorders a capture list locally and keeps active and used-by status', () => {
    const list: LibraryList = {
      id: 'nam_amp',
      label: 'Amp models',
      kind: 'nam',
      slotSize: 65536,
      activeSlot: 1,
      slots: [
        { index: 0, name: 'First', used: true, active: false, usedBy: [] },
        { index: 1, name: 'Active', used: true, active: true, usedBy: [3] },
        { index: 2, name: 'Third', used: true, active: false, usedBy: [] },
        { index: 3, name: '', used: false, active: false, usedBy: [] },
      ],
    };
    useAppStore.setState({
      connection: { ...useAppStore.getState().connection, mode: 'demo' },
      lists: [list],
      recentUpload: { target: 'nam_amp', slot: 2, name: 'Third' },
      save: { ...useAppStore.getState().save, edited: false },
      activity: [],
    });

    useAppStore.getState().reorderCapture('nam_amp', 1, 3);

    const state = useAppStore.getState();
    const reordered = state.lists[0];
    expect(reordered.slots.map((slot) => slot.name)).toEqual(['First', 'Third', '', 'Active']);
    expect(reordered.slots.map((slot) => slot.index)).toEqual([0, 1, 2, 3]);
    expect(reordered.activeSlot).toBe(3);
    expect(reordered.slots[3].usedBy).toEqual([3]);
    expect(state.recentUpload).toBeNull();
    expect(state.save.edited).toBe(false);
    expect(state.activity[0].title).toBe('Capture reordered');
  });

  it('moves a capture on the device and applies the returned list', async () => {
    const moved = structuredClone(fixture.snapshot);
    moved.revision += 1;
    const list = moved.lists.find((entry) => entry.path === 'root\\nam_amp')!;
    const [first] = list.slots.splice(0, 1);
    list.slots.splice(1, 0, first);
    list.slots.forEach((slot, index) => {
      slot.index = index;
    });
    list.active_slot = list.slots.findIndex((slot) => slot.active);
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.moveListItem.mockResolvedValue(moved);

    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    useAppStore.getState().reorderCapture('nam_amp', 0, 1);

    await vi.waitFor(() =>
      expect(client.moveListItem).toHaveBeenCalledWith('root\\nam_amp', 0, 1),
    );
    await vi.waitFor(() => {
      const state = useAppStore.getState();
      const reordered = state.lists.find((entry) => entry.id === 'nam_amp')!;
      expect(reordered.slots[1].name).toBe('Match Brave Hi D 3');
      // The regenerated fixture has both NAM lanes active, so moving the
      // first capture leaves the first active slot at index 0.
      expect(reordered.activeSlot).toBe(0);
      expect(state.save.revision).toBe(moved.revision);
    });
  });

  it('restores a capture list when the device rejects the move', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const before = useAppStore.getState().lists.find((entry) => entry.id === 'nam_amp')!;
    const beforeNames = before.slots.map((slot) => slot.name);
    const beforeIndices = before.slots.map((slot) => slot.index);
    const beforeActive = before.activeSlot;
    const beforeRecent = { target: 'nam_amp', slot: 1, name: '64 Vibroverb D 2' };
    useAppStore.setState({ recentUpload: beforeRecent });
    // Stub the recovery refresh so a snapshot read cannot restore the old order
    // independently of the rollback block. This also shields the test from
    // refresh timers left over by earlier cases.
    const refreshSpy = vi
      .spyOn(useAppStore.getState(), 'refreshDevice')
      .mockResolvedValue(undefined);
    client.moveListItem.mockRejectedValueOnce(new Error('device rejected reorder'));

    useAppStore.getState().reorderCapture('nam_amp', 0, 1);
    await vi.waitFor(() =>
      expect(useAppStore.getState().activity[0].title).toBe('Capture reorder failed'),
    );
    expect(refreshSpy).toHaveBeenCalled();

    const state = useAppStore.getState();
    const after = state.lists.find((entry) => entry.id === 'nam_amp')!;
    expect(after.slots.map((slot) => slot.name)).toEqual(beforeNames);
    expect(after.slots.map((slot) => slot.index)).toEqual(beforeIndices);
    expect(after.activeSlot).toBe(beforeActive);
    expect(state.recentUpload).toEqual(beforeRecent);
    expect(state.save.edited).toBe(false);
    refreshSpy.mockRestore();
  });

  it('ignores empty and no-op capture moves', async () => {
    const list: LibraryList = {
      id: 'nam_amp',
      label: 'Amp models',
      kind: 'nam',
      slotSize: 65536,
      slots: [
        { index: 0, name: 'First', used: true, active: false, usedBy: [] },
        { index: 1, name: '', used: false, active: false, usedBy: [] },
      ],
    };
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    useAppStore.setState({ lists: [list] });
    const beforeNames = list.slots.map((slot) => slot.name);
    const beforeIndices = list.slots.map((slot) => slot.index);
    client.moveListItem.mockClear();

    useAppStore.getState().reorderCapture('nam_amp', 1, 0);
    useAppStore.getState().reorderCapture('nam_amp', 0, 0);

    const after = useAppStore.getState().lists[0];
    expect(after.slots.map((slot) => slot.name)).toEqual(beforeNames);
    expect(after.slots.map((slot) => slot.index)).toEqual(beforeIndices);
    expect(client.moveListItem).not.toHaveBeenCalled();
  });

  it('shows an unavailable tuner without polling when firmware has no tuner', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.tunerOpen.mockResolvedValueOnce({
      available: false,
      message: 'This firmware does not expose a tuner.',
      enabled: false,
      note: '—',
      cents: 0,
      frequency: 0,
      reference: 440,
      level: -90,
      in_tune: false,
    });
    client.tunerPoll.mockClear();

    useAppStore.getState().setTunerOpen(true);
    await vi.waitFor(() => {
      const state = useAppStore.getState();
      expect(state.tuner.available).toBe(false);
      expect(state.tuner.enabled).toBe(false);
      expect(state.tuner.message).toContain('does not expose a tuner');
    });

    useAppStore.getState().tickTuner();
    expect(client.tunerPoll).not.toHaveBeenCalled();

    useAppStore.getState().setTunerOpen(false);
    expect(client.tunerClose).toHaveBeenCalled();
    expect(useAppStore.getState().tuner.enabled).toBe(false);
  });

  it('does not re-open the tuner when the deck is already open', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.tunerOpen.mockClear();

    useAppStore.getState().setTunerOpen(true);
    await vi.waitFor(() => expect(client.tunerOpen).toHaveBeenCalledTimes(1));
    useAppStore.getState().setTunerOpen(true);
    expect(client.tunerOpen).toHaveBeenCalledTimes(1);

    useAppStore.getState().setTunerOpen(false);
    expect(client.tunerClose).toHaveBeenCalled();
  });

  it('does not queue a second tuner poll while one is still in flight', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    client.tunerOpen.mockClear();
    client.tunerPoll.mockClear();

    let resolvePoll!: (value: typeof tuner) => void;
    client.tunerPoll.mockImplementationOnce(
      () =>
        new Promise<typeof tuner>((resolve) => {
          resolvePoll = resolve;
        }),
    );

    useAppStore.getState().setTunerOpen(true);
    await vi.waitFor(() => expect(client.tunerOpen).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 550));
    useAppStore.getState().tickTuner();
    expect(client.tunerPoll).toHaveBeenCalledTimes(1);

    await new Promise((resolve) => setTimeout(resolve, 550));
    useAppStore.getState().tickTuner();
    expect(client.tunerPoll).toHaveBeenCalledTimes(1);

    resolvePoll(tuner);
    await vi.waitFor(() => expect(useAppStore.getState().tuner.frequency).toBe(440));
    await new Promise((resolve) => setTimeout(resolve, 550));
    useAppStore.getState().tickTuner();
    expect(client.tunerPoll).toHaveBeenCalledTimes(2);

    useAppStore.getState().setTunerOpen(false);
  });

  it('marks a master change as a conflict while a local write is pending', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');

    client.setMaster.mockImplementationOnce(() => new Promise(() => undefined));
    useAppStore.getState().setMaster('volume', 66);
    await new Promise((resolve) => setTimeout(resolve, 280));

    const event = structuredClone(fixture.snapshot);
    event.revision = useAppStore.getState().save.revision + 1;
    event.preset.current = useAppStore.getState().preset.current;
    event.master.volume = { ...event.master.volume!, value: 55 };
    useAppStore.getState().applyDeviceSnapshot(event);

    const conflict = useAppStore
      .getState()
      .conflicts.find((item) => item.id === 'master.volume');
    expect(conflict).toMatchObject({ localValue: 66, deviceValue: 55 });
    expect(useAppStore.getState().master.volume).toBe(66);

    useAppStore.getState().resolveConflict('master.volume', 'device');
    expect(useAppStore.getState().master.volume).toBe(55);
    expect(useAppStore.getState().conflicts).toHaveLength(0);
  });

  it('marks an edited control as a conflict and can keep the device value', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');

    client.setControl.mockImplementationOnce(() => new Promise(() => undefined));
    useAppStore.getState().setControl('root\\app\\drive\\gain', 7.2);
    await new Promise((resolve) => setTimeout(resolve, 280));

    const event = structuredClone(fixture.snapshot);
    event.revision = useAppStore.getState().save.revision + 1;
    event.preset.current = useAppStore.getState().preset.current;
    event.chain.blocks = event.chain.blocks.map((block) =>
      block.path === 'root\\app\\drive'
        ? { ...block, control_revision: 1 }
        : block,
    );
    useAppStore.getState().applyDeviceSnapshot(event);

    await vi.waitFor(() => {
      const state = useAppStore.getState();
      const conflict = state.conflicts.find(
        (item) => item.id === 'root\\app\\drive\\gain',
      );
      expect(conflict).toMatchObject({ localValue: 7.2, deviceValue: 6.4 });
      const gain = state.blocks
        .find((block) => block.id === 'root\\app\\drive')
        ?.controls.find((control) => control.id === 'root\\app\\drive\\gain');
      expect(gain?.value).toBe(7.2);
      expect(gain?.conflict).toBe(true);
    });

    useAppStore.getState().resolveConflict('root\\app\\drive\\gain', 'device');
    await vi.waitFor(() => {
      const state = useAppStore.getState();
      const gain = state.blocks
        .find((block) => block.id === 'root\\app\\drive')
        ?.controls.find((control) => control.id === 'root\\app\\drive\\gain');
      expect(gain?.value).toBe(6.4);
      expect(gain?.conflict).toBe(false);
      expect(state.conflicts).toHaveLength(0);
    });
  });

  it('reverts a pending control when the actor rejects the write after reconnect', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');

    client.setControl.mockImplementationOnce(async () => {
      const error = new Error(
        'the connection changed before this write was sent; retry',
      ) as Error & { code?: string };
      error.code = 'stale_connection';
      throw error;
    });
    useAppStore.getState().setControl('root\\app\\drive\\gain', 7.2);

    await vi.waitFor(() => {
      const gain = useAppStore
        .getState()
        .blocks.find((block) => block.id === 'root\\app\\drive')
        ?.controls.find((control) => control.id === 'root\\app\\drive\\gain');
      expect(gain?.value).toBe(6.4);
      expect(useAppStore.getState().conflicts).toHaveLength(0);
    });
  });

  it('coalesces rapid control writes and replays them on undo/redo', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');

    useAppStore.getState().setControl('root\\app\\drive\\gain', 7.2);
    useAppStore.getState().setControl('root\\app\\drive\\gain', 7.4);

    const operations = useAppStore.getState().deviceUndoStack;
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({
      kind: 'control',
      path: 'root\\app\\drive\\gain',
      before: 6.4,
      after: 7.4,
    });

    client.setControl.mockClear();
    useAppStore.getState().undo();
    await vi.waitFor(() =>
      expect(client.setControl).toHaveBeenCalledWith('root\\app\\drive\\gain', 6.4),
    );
    await vi.waitFor(() =>
      expect(useAppStore.getState().deviceUndoStack).toHaveLength(0),
    );
    expect(useAppStore.getState().deviceRedoStack).toHaveLength(1);

    client.setControl.mockClear();
    useAppStore.getState().redo();
    await vi.waitFor(() =>
      expect(client.setControl).toHaveBeenCalledWith('root\\app\\drive\\gain', 7.4),
    );
    await vi.waitFor(() =>
      expect(useAppStore.getState().deviceUndoStack).toHaveLength(1),
    );
    expect(useAppStore.getState().deviceRedoStack).toHaveLength(0);
  });

  it('undoes a master write through the device operation log', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const before = useAppStore.getState().master.volume;

    useAppStore.getState().setMaster('volume', 66);
    expect(useAppStore.getState().deviceUndoStack[0]).toMatchObject({
      kind: 'master',
      field: 'volume',
      before,
      after: 66,
    });

    client.setMaster.mockClear();
    useAppStore.getState().undo();
    await vi.waitFor(() =>
      expect(client.setMaster).toHaveBeenCalledWith('volume', before),
    );
    await vi.waitFor(() =>
      expect(useAppStore.getState().master.volume).toBe(before),
    );
  });

  it('undoes a chain move with the inverse router edit', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');

    useAppStore.getState().moveBlock('root\\app\\ir', 'slot:0:18');
    await vi.waitFor(() =>
      expect(useAppStore.getState().deviceUndoStack).toHaveLength(1),
    );
    expect(useAppStore.getState().deviceUndoStack[0]).toMatchObject({
      kind: 'chain',
      edit: { type: 'move', from: [0, 10], to: [0, 18] },
      inverse: { type: 'move', from: [0, 18], to: [0, 10] },
    });

    client.editChain.mockClear();
    useAppStore.getState().undo();
    await vi.waitFor(() =>
      expect(client.editChain).toHaveBeenCalledWith({
        type: 'move',
        from: [0, 18],
        to: [0, 10],
      }),
    );
    await vi.waitFor(() =>
      expect(useAppStore.getState().deviceUndoStack).toHaveLength(0),
    );
  });

  it('undoes a bypass toggle through the device operation log', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const before = useAppStore
      .getState()
      .blocks.find((block) => block.id === 'root\\app\\amp')!.on;

    useAppStore.getState().toggleBlock('root\\app\\amp');
    expect(useAppStore.getState().deviceUndoStack[0]).toMatchObject({
      kind: 'toggle',
      before,
      after: !before,
    });

    client.setBlock.mockClear();
    useAppStore.getState().undo();
    await vi.waitFor(() =>
      expect(client.setBlock).toHaveBeenCalledWith('root\\app\\amp', before),
    );
    await vi.waitFor(() =>
      expect(
        useAppStore.getState().blocks.find((block) => block.id === 'root\\app\\amp')?.on,
      ).toBe(before),
    );
  });

  it('applies a block preset through the device client as one operation', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
    const amp = useAppStore
      .getState()
      .blocks.find((block) => block.id === 'root\\app\\amp')!;
    const preset = captureBlockPreset(amp, 'Amp test');
    preset.values['root\\app\\amp\\gain'] = 7.7;
    client.setControl.mockClear();

    useAppStore.getState().applyBlockPreset(amp.id, preset);

    expect(
      useAppStore
        .getState()
        .blocks.find((block) => block.id === 'root\\app\\amp')!
        .controls.find((control) => control.id === 'root\\app\\amp\\gain')?.value,
    ).toBe(7.7);

    await vi.waitFor(() =>
      expect(client.setControl).toHaveBeenCalledWith('root\\app\\amp\\gain', 7.7),
    );
    await vi.waitFor(() => {
      const state = useAppStore.getState();
      expect(state.deviceUndoStack.at(-1)?.kind).toBe('block-preset');
      expect(state.pending).not.toContain('root\\app\\amp\\gain');
    });
  });

  it('stores the MIDI view from a snapshot', async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');

    const snapshot = structuredClone(fixture.snapshot);
    // A MIDI view change is a non-meter change, so the actor bumps the revision.
    snapshot.revision = useAppStore.getState().save.revision + 1;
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
            { slot: 2, path: null, target: null, min: 0, max: 100, state: null, detail: null },
            { slot: 3, path: null, target: null, min: 0, max: 100, state: null, detail: null },
          ],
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
      ],
      clock: { path: 'root\\midi_tempo', value: 120, active: true },
    };

    useAppStore.getState().applyDeviceSnapshot(snapshot);

    const midi = useAppStore.getState().midi;
    expect(midi.channel?.value).toBe(4);
    expect(midi.controllers).toHaveLength(1);
    expect(midi.controllers[0].links[0].state).toBe('active');
    expect(midi.fixedCc).toHaveLength(1);
    expect(midi.clock?.active).toBe(true);
  });
});

describe('MIDI store actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const PRESET = 'root\\app\\output\\pst\\ctl1';
  const GLOBAL = 'root\\settings\\misc\\ctl3';

  const driveTarget = (): RustMidiTarget => ({
    path: 'root\\app\\drive\\gain',
    block: 'Drive',
    label: 'Gain',
    kind: 'float',
    unit: '',
    min: 0,
    max: 10,
    active: true,
    linkable: true,
  });

  const presetController = (
    overrides: Partial<RustMidiController> = {},
  ): RustMidiController => ({
    path: PRESET,
    label: 'Controller 1',
    scope: 'preset',
    index: 1,
    source: 'MIDI CC',
    source_options: ['Ctrl', 'MIDI CC'],
    address: {
      id: `${PRESET}\\opt1_address`,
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
        target: driveTarget(),
        min: 0,
        max: 100,
        state: 'active',
        detail: null,
      },
      { slot: 2, path: null, target: null, min: 0, max: 100, state: null, detail: null },
      { slot: 3, path: null, target: null, min: 0, max: 100, state: null, detail: null },
    ],
    ...overrides,
  });

  const globalController = (
    overrides: Partial<RustMidiController> = {},
  ): RustMidiController =>
    presetController({
      path: GLOBAL,
      label: 'Global Controller 1',
      scope: 'global',
      ...overrides,
    });

  const midiView = (overrides: Partial<RustMidi> = {}): RustMidi => ({
    channel: { path: 'root\\settings\\misc\\midi_a', value: 4, min: 0, max: 15 },
    pc_map: {
      path: 'root\\cpst',
      entries: Array.from({ length: 60 }, (_, index) => index),
      preset_count: 60,
    },
    controllers: [presetController(), globalController()],
    link_targets: [driveTarget()],
    fixed_cc: [],
    clock: null,
    ...overrides,
  });

  const applyMidi = (midi: RustMidi) => {
    const snapshot = structuredClone(fixture.snapshot);
    snapshot.midi = midi;
    // A MIDI view change is a non-meter change, so the actor bumps the revision.
    snapshot.revision = useAppStore.getState().save.revision + 1;
    useAppStore.getState().applyDeviceSnapshot(snapshot);
  };

  const connect = async () => {
    client.getSnapshot.mockResolvedValue(fixture.snapshot);
    client.selectBlock.mockImplementation(async (path: string) => fixture.editors[path]);
    await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
  };

  it('preset controller edits mark the preset edited', async () => {
    await connect();
    applyMidi(midiView());
    useAppStore.setState((state) => ({ save: { ...state.save, edited: false } }));

    useAppStore.getState().setControllerSource(PRESET, 'Ctrl');
    expect(client.setControllerSource).toHaveBeenCalledWith(PRESET, 'Ctrl');
    expect(useAppStore.getState().save.edited).toBe(true);

    useAppStore.setState((state) => ({ save: { ...state.save, edited: false } }));
    useAppStore.getState().setControllerAddress(PRESET, 55);
    expect(client.setControllerAddress).toHaveBeenCalledWith(PRESET, 55);
    expect(useAppStore.getState().save.edited).toBe(true);

    useAppStore.setState((state) => ({ save: { ...state.save, edited: false } }));
    useAppStore.getState().setControllerLink(PRESET, 2, 'root\\app\\drive\\gain');
    expect(client.setControllerLink).toHaveBeenCalledWith(PRESET, 2, 'root\\app\\drive\\gain');
    expect(useAppStore.getState().save.edited).toBe(true);

    useAppStore.setState((state) => ({ save: { ...state.save, edited: false } }));
    useAppStore.getState().setControllerRange(PRESET, 1, 10, 90);
    expect(client.setControllerRange).toHaveBeenCalledWith(PRESET, 1, 10, 90);
    expect(useAppStore.getState().save.edited).toBe(true);
  });

  it('global controller and channel edits do not mark the preset edited', async () => {
    await connect();
    applyMidi(midiView());
    useAppStore.setState((state) => ({ save: { ...state.save, edited: false } }));

    useAppStore.getState().setControllerSource(GLOBAL, 'MIDI CC');
    useAppStore.getState().setControllerAddress(GLOBAL, 60);
    useAppStore.getState().setControllerLink(GLOBAL, 1, 'root\\app\\drive\\gain');
    useAppStore.getState().setControllerRange(GLOBAL, 1, 5, 95);
    useAppStore.getState().setMidiChannel(7);

    expect(client.setControllerSource).toHaveBeenCalledWith(GLOBAL, 'MIDI CC');
    expect(client.setControllerAddress).toHaveBeenCalledWith(GLOBAL, 60);
    expect(client.setControllerLink).toHaveBeenCalledWith(GLOBAL, 1, 'root\\app\\drive\\gain');
    expect(client.setControllerRange).toHaveBeenCalledWith(GLOBAL, 1, 5, 95);
    expect(client.setMidiChannel).toHaveBeenCalledWith(7);
    expect(useAppStore.getState().save.edited).toBe(false);
  });

  it('resolves a short demo control id to the full target path with state active', async () => {
    await connect();
    applyMidi(midiView());

    useAppStore.getState().setControllerLink(PRESET, 2, 'drive.gain');

    const link = useAppStore
      .getState()
      .midi.controllers.find((c) => c.path === PRESET)!
      .links.find((entry) => entry.slot === 2)!;
    expect(link.path).toBe('root\\app\\drive\\gain');
    expect(link.target?.path).toBe('root\\app\\drive\\gain');
    expect(link.state).toBe('active');
    expect(client.setControllerLink).toHaveBeenCalledWith(
      PRESET,
      2,
      'root\\app\\drive\\gain',
    );
  });

  it('learn toggle without an address change does not dirty the preset', async () => {
    await connect();
    applyMidi(midiView());
    useAppStore.setState((state) => ({ save: { ...state.save, edited: false } }));

    useAppStore.getState().setControllerLearn(PRESET, true);
    expect(client.setControllerLearn).toHaveBeenCalledWith(PRESET, true);
    expect(useAppStore.getState().save.edited).toBe(false);

    applyMidi(midiView({ controllers: [presetController({ learn: false }), globalController()] }));
    expect(useAppStore.getState().save.edited).toBe(false);
  });

  it('learned address change marks a preset controller edited', async () => {
    await connect();
    applyMidi(midiView());
    useAppStore.setState((state) => ({ save: { ...state.save, edited: false } }));

    useAppStore.getState().setControllerLearn(PRESET, true);

    const learned = presetController({
      learn: false,
      address: { ...presetController().address!, value: 43 },
    });
    applyMidi(midiView({ controllers: [learned, globalController()] }));
    expect(useAppStore.getState().save.edited).toBe(true);
  });

  it('save stops learn before calling save', async () => {
    await connect();
    applyMidi(midiView());
    useAppStore.getState().setControllerLearn(PRESET, true);
    client.setControllerLearn.mockClear();
    client.savePreset.mockClear();

    let resolveOff!: (value: RustSnapshot) => void;
    client.setControllerLearn.mockImplementationOnce(
      () => new Promise<RustSnapshot>((resolve) => {
        resolveOff = resolve;
      }),
    );

    useAppStore.getState().savePreset();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.setControllerLearn).toHaveBeenCalledWith(PRESET, false);
    expect(client.savePreset).not.toHaveBeenCalled();

    resolveOff(fixture.snapshot);
    await vi.waitFor(() => expect(client.savePreset).toHaveBeenCalled());
  });

  it('preset change stops learn before switching', async () => {
    await connect();
    applyMidi(midiView());
    useAppStore.getState().setControllerLearn(PRESET, true);
    client.setControllerLearn.mockClear();
    client.setPreset.mockClear();

    let resolveOff!: (value: RustSnapshot) => void;
    client.setControllerLearn.mockImplementationOnce(
      () => new Promise<RustSnapshot>((resolve) => {
        resolveOff = resolve;
      }),
    );

    const preset = useAppStore.getState().preset;
    const index = preset.names.findIndex((name) => name.trim().length > 0);
    useAppStore.getState().setPreset(index);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.setControllerLearn).toHaveBeenCalledWith(PRESET, false);
    expect(client.setPreset).not.toHaveBeenCalled();

    resolveOff(fixture.snapshot);
    await vi.waitFor(() =>
      expect(client.setPreset).toHaveBeenCalledWith(preset.names[index]),
    );
  });

  it('captures and clears imperative overlay return-focus openers', () => {
    const controllersOpener = document.createElement('button');
    const pcOpener = document.createElement('button');
    useAppStore.setState({
      midiControllersOpen: false,
      midiPcOpen: false,
      midiControllersReturnFocus: null,
      midiPcReturnFocus: null,
    });

    useAppStore.getState().openMidiControllers(undefined, controllersOpener);
    expect(useAppStore.getState().midiControllersOpen).toBe(true);
    expect(useAppStore.getState().midiControllersReturnFocus).toBe(controllersOpener);
    useAppStore.getState().setMidiControllersReturnFocus(null);
    expect(useAppStore.getState().midiControllersReturnFocus).toBeNull();

    useAppStore.getState().openMidiPcMap(pcOpener);
    expect(useAppStore.getState().midiPcOpen).toBe(true);
    expect(useAppStore.getState().midiPcReturnFocus).toBe(pcOpener);
    useAppStore.getState().setMidiPcReturnFocus(null);
    expect(useAppStore.getState().midiPcReturnFocus).toBeNull();
  });

  it('pc map conflict keeps the draft and does not apply', async () => {
    await connect();
    applyMidi(midiView());
    useAppStore.setState((state) => ({ save: { ...state.save, edited: false } }));

    const original = Array.from({ length: 60 }, (_, index) => index);
    const conflictSnapshot = structuredClone(fixture.snapshot);
    conflictSnapshot.midi = midiView();
    conflictSnapshot.revision = useAppStore.getState().save.revision + 1;
    client.setMidiPcMap.mockResolvedValueOnce({
      status: 'conflict',
      current: original,
      snapshot: conflictSnapshot,
    });

    const draft = Array.from({ length: 60 }, (_, index) => (index + 1) % 60);
    const result = await useAppStore.getState().applyMidiPcMap(draft, original, false);

    expect(client.setMidiPcMap).toHaveBeenCalledWith(draft, original, false);
    expect(result?.status).toBe('conflict');
    expect(useAppStore.getState().midi.pcMap?.entries).toEqual(original);
    expect(useAppStore.getState().save.edited).toBe(false);
  });

  it('disconnect writes LEARN OFF for tracked controllers before disconnecting', async () => {
    await connect();
    applyMidi(midiView());
    useAppStore.getState().setControllerLearn(PRESET, true);
    client.setControllerLearn.mockClear();
    client.disconnect.mockClear();

    useAppStore.getState().disconnect();

    expect(client.setControllerLearn).toHaveBeenCalledWith(PRESET, false);
    expect(client.disconnect).toHaveBeenCalled();
    expect(client.setControllerLearn.mock.invocationCallOrder[0]).toBeLessThan(
      client.disconnect.mock.invocationCallOrder[0],
    );
    expect(
      useAppStore.getState().midi.controllers.find((item) => item.path === PRESET)?.learn,
    ).toBe(false);
  });

  it('timeout stop still marks a changed learned address dirty', async () => {
    await connect();
    applyMidi(midiView());
    useAppStore.setState((state) => ({ save: { ...state.save, edited: false } }));

    const learned = structuredClone(fixture.snapshot);
    learned.midi = midiView({
      controllers: [
        presetController({
          learn: false,
          address: { ...presetController().address!, value: 43 },
        }),
        globalController(),
      ],
    });
    learned.revision = useAppStore.getState().save.revision;
    client.setControllerLearn.mockImplementation(async (_path, on) =>
      on ? fixture.snapshot : learned,
    );

    vi.useFakeTimers();
    try {
      useAppStore.getState().setControllerLearn(PRESET, true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(client.setControllerLearn).toHaveBeenCalledWith(PRESET, false);
      expect(useAppStore.getState().save.edited).toBe(true);
    } finally {
      vi.useRealTimers();
      client.setControllerLearn.mockImplementation(async () => fixture.snapshot);
    }
  });

  it('starting a second learn keeps the first learned-address dirty mark', async () => {
    await connect();
    applyMidi(midiView());
    useAppStore.setState((state) => ({ save: { ...state.save, edited: false } }));

    const learned = structuredClone(fixture.snapshot);
    learned.midi = midiView({
      controllers: [
        presetController({
          learn: false,
          address: { ...presetController().address!, value: 43 },
        }),
        globalController(),
      ],
    });
    learned.revision = useAppStore.getState().save.revision;
    client.setControllerLearn.mockImplementation(async (_path, on) =>
      on ? fixture.snapshot : learned,
    );

    try {
      useAppStore.getState().setControllerLearn(PRESET, true);
      useAppStore.getState().setControllerLearn(GLOBAL, true);
      await vi.waitFor(() =>
        expect(client.setControllerLearn).toHaveBeenCalledWith(PRESET, false),
      );
      await vi.waitFor(() => expect(useAppStore.getState().save.edited).toBe(true));
    } finally {
      client.setControllerLearn.mockImplementation(async () => fixture.snapshot);
      useAppStore.getState().disconnect();
    }
  });

  it('an external preset change clears learn tracking before detection', async () => {
    await connect();
    applyMidi(midiView());
    useAppStore.setState((state) => ({ save: { ...state.save, edited: false } }));
    useAppStore.getState().setControllerLearn(PRESET, true);
    client.setControllerLearn.mockClear();

    const external = structuredClone(fixture.snapshot);
    external.preset.current = 'Another patch';
    external.midi = midiView({
      controllers: [
        presetController({
          learn: false,
          address: { ...presetController().address!, value: 43 },
        }),
        globalController(),
      ],
    });
    // An external preset change is a non-meter change, so the revision moves.
    external.revision = useAppStore.getState().save.revision + 1;

    useAppStore.getState().applyDeviceSnapshot(external);

    expect(useAppStore.getState().save.edited).toBe(false);
    expect(client.setControllerLearn).toHaveBeenCalledWith(PRESET, false);
  });

  it('a device error on PC-map apply is not treated as demo success', async () => {
    await connect();
    applyMidi(midiView());
    const original = Array.from({ length: 60 }, (_, index) => index);
    const draft = Array.from({ length: 60 }, (_, index) => (index + 1) % 60);
    const failure = { code: 'io', message: 'the write failed' };
    client.setMidiPcMap.mockRejectedValueOnce(failure);

    await expect(
      useAppStore.getState().applyMidiPcMap(draft, original, false),
    ).rejects.toBe(failure);

    expect(useAppStore.getState().midi.pcMap?.entries).toEqual(original);
    expect(useAppStore.getState().toast?.message).toContain('the write failed');
  });
});
