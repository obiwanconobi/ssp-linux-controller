import * as Dialog from '@radix-ui/react-dialog';
import {
  Bluetooth,
  Bug,
  Cable,
  Check,
  CloudDownload,
  Copy,
  Cpu,
  ExternalLink,
  FolderOpen,
  Info,
  Keyboard,
  Palette,
  Piano,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Speaker,
  Usb,
  Wifi,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Knob } from '../../components/kit/Knob';
import { ipcErrorMessage, isMobileRuntime, isTauriRuntime, tauriClient } from '../../ipc/client';
import type {
  BleDevice,
  BluetoothStatus,
  DiscoveredDevice,
  PortInfo,
  Tone3000DownloadSettings,
} from '../../ipc/client';
import { compareVersions, fetchLatestRelease, ISSUES_PAGE } from '../../lib/updates';
import type { LatestRelease } from '../../lib/updates';
import { THEMES } from '../../theme/themes';
import { useAppStore } from '../../stores/useAppStore';
import type { ConnectionState, Density, Motion } from '../../types';

type Section =
  | 'connection'
  | 'audio'
  | 'midi'
  | 'appearance'
  | 'editor'
  | 'tone3000'
  | 'diagnostics'
  | 'about';
type ConnectionTransport = 'usb' | 'network' | 'bluetooth';

const defaultTransport = (
  connection: ConnectionState,
  mobile: boolean,
): ConnectionTransport => {
  if (connection.mode === 'device' && connection.connected) {
    if (connection.address.startsWith('serial:')) return 'usb';
    if (connection.address.startsWith('tcp:')) return 'network';
    if (connection.address.startsWith('ble:')) return 'bluetooth';
    const label = connection.transport.toLowerCase();
    if (label.startsWith('ble')) return 'bluetooth';
    if (label.startsWith('usb')) return 'usb';
    if (label.startsWith('network') || label.startsWith('tcp')) return 'network';
  }
  return mobile ? 'network' : 'usb';
};

const SECTIONS: Array<{ id: Section; label: string; detail: string; icon: typeof Cable }> = [
  { id: 'connection', label: 'Connection', detail: 'transport & discovery', icon: Cable },
  { id: 'audio', label: 'Audio & pedal', detail: 'input, CTRL, USB', icon: Speaker },
  { id: 'midi', label: 'MIDI', detail: 'channel, controllers, PC map', icon: Piano },
  { id: 'appearance', label: 'Appearance', detail: 'theme, density, motion', icon: Palette },
  { id: 'editor', label: 'Editor', detail: 'knobs, links, save state', icon: SlidersHorizontal },
  { id: 'tone3000', label: 'TONE3000', detail: 'account, downloads', icon: CloudDownload },
  { id: 'diagnostics', label: 'Diagnostics', detail: 'USB, logs, support', icon: Cpu },
  { id: 'about', label: 'About', detail: 'version, licenses', icon: Info },
];

const DEMO_PORTS: PortInfo[] = [
  {
    device: '/dev/ttyACM0',
    description: 'StompStation · CDC-ACM',
    usb: true,
    vendor_id: '1d6b',
    product_id: '0104',
  },
];

const DEMO_NETWORK: DiscoveredDevice[] = [
  {
    service: 'StompStation PRO._http._tcp.local',
    name: 'StompStation PRO',
    host: '192.168.1.97',
    port: 8080,
    mac: '88:A2:9E:9E:5D:7F',
    valid: true,
  },
];

const DEMO_BLUETOOTH: BluetoothStatus = {
  available: true,
  state: 'ready',
  message: null,
};

const DEMO_BLE: BleDevice[] = [
  { address: 'AA:BB:CC:DD:EE:FF', name: 'StompStation PRO', rssi: -48 },
];

const Toggle = ({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) => (
  <button
    type="button"
    role="switch"
    className="switch settings-toggle"
    aria-checked={value}
    onClick={() => onChange(!value)}
  >
    <span className="switch__track">
      <span className="switch__thumb" />
    </span>
    <span>{label}</span>
  </button>
);

const MiniControl = ({
  id,
  label,
  value,
  min,
  max,
  step,
  unit,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
}) => {
  const [local, setLocal] = useState(value);
  return (
    <div className="settings-knob">
      <Knob
        control={{
          id,
          name: id,
          label,
          kind: 'float',
          value: local,
          min,
          max,
          step,
          defaultValue: value,
          unit,
        }}
        size="md"
        onChange={setLocal}
      />
    </div>
  );
};

const MIDI_LETTERS = ['A', 'B', 'C'] as const;

const midiBankLabel = (slot: number): string =>
  `${String(Math.floor(slot / MIDI_LETTERS.length) + 1).padStart(2, '0')}${
    MIDI_LETTERS[slot % MIDI_LETTERS.length]
  }`;

const midiSlotName = (names: string[], slot: number): string => {
  const name = slot < names.length ? names[slot] : '';
  return name && name.trim() ? name : `Empty slot ${slot}`;
};

const midiFallbackCount = (entries: number[]): number => {
  const counts = new Map<number, number>();
  entries.forEach((slot) => counts.set(slot, (counts.get(slot) ?? 0) + 1));
  let fallback = 0;
  counts.forEach((count) => {
    if (count > 1) fallback += count - 1;
  });
  return fallback;
};

export const SettingsView = () => {
  const [section, setSection] = useState<Section>('connection');
  // Android (and iOS) builds have no USB serial transport; Wi-Fi and
  // Bluetooth are the available paths there.
  const mobile = isMobileRuntime();
  const tauri = isTauriRuntime();
  const theme = useAppStore((state) => state.theme);
  const density = useAppStore((state) => state.density);
  const motion = useAppStore((state) => state.motion);
  const compactChain = useAppStore((state) => state.compactChain);
  const setTheme = useAppStore((state) => state.setTheme);
  const setDensity = useAppStore((state) => state.setDensity);
  const setMotion = useAppStore((state) => state.setMotion);
  const setCompactChain = useAppStore((state) => state.setCompactChain);
  const connection = useAppStore((state) => state.connection);
  const input = useAppStore((state) => state.input);
  const setInputGain = useAppStore((state) => state.setInputGain);
  const midi = useAppStore((state) => state.midi);
  const preset = useAppStore((state) => state.preset);
  const setMidiChannel = useAppStore((state) => state.setMidiChannel);
  const openMidiControllers = useAppStore((state) => state.openMidiControllers);
  const openMidiPcMap = useAppStore((state) => state.openMidiPcMap);
  const setConnectionOpen = useAppStore((state) => state.setConnectionOpen);
  const notify = useAppStore((state) => state.notify);
  const copyDiagnostics = useAppStore((state) => state.copyDiagnostics);
  const appVersion = useAppStore((state) => state.appVersion);
  const activity = useAppStore((state) => state.activity);
  const [transport, setTransport] = useState<ConnectionTransport>(() =>
    defaultTransport(connection, mobile),
  );
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [reconnectLaunch, setReconnectLaunch] = useState(true);
  const [alias, setAlias] = useState('Studio board');
  const [resetOpen, setResetOpen] = useState(false);
  const [resetText, setResetText] = useState('');
  const connectReal = useAppStore((state) => state.connectReal);
  const disconnect = useAppStore((state) => state.disconnect);
  const [ports, setPorts] = useState<PortInfo[]>(tauri ? [] : DEMO_PORTS);
  const [selectedPort, setSelectedPort] = useState(tauri ? '' : DEMO_PORTS[0].device);
  const [networkDevices, setNetworkDevices] = useState<DiscoveredDevice[]>(
    tauri ? [] : DEMO_NETWORK,
  );
  const [bluetooth, setBluetooth] = useState<BluetoothStatus | null>(
    tauri ? null : DEMO_BLUETOOTH,
  );
  const [bleDevices, setBleDevices] = useState<BleDevice[]>(tauri ? [] : DEMO_BLE);
  const [bleAddress, setBleAddress] = useState(tauri ? '' : DEMO_BLE[0]?.address ?? '');
  const [bleScanning, setBleScanning] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [manualAddress, setManualAddress] = useState('');
  const [updatePhase, setUpdatePhase] = useState<'idle' | 'checking' | 'ready' | 'error'>('idle');
  const [latestRelease, setLatestRelease] = useState<LatestRelease | null>(null);
  const [updateError, setUpdateError] = useState('');
  const updateChecked = useRef(false);
  const fixedCcRef = useRef<HTMLElement | null>(null);
  const [tone3000Settings, setTone3000Settings] =
    useState<Tone3000DownloadSettings | null>(null);
  const [tone3000Account, setTone3000Account] = useState<string | null>(null);
  const [tone3000Connected, setTone3000Connected] = useState(false);
  const [tone3000Busy, setTone3000Busy] = useState(false);

  const checkForUpdates = async () => {
    setUpdatePhase('checking');
    setUpdateError('');
    try {
      setLatestRelease(await fetchLatestRelease());
      setUpdatePhase('ready');
    } catch (error) {
      setLatestRelease(null);
      setUpdateError(ipcErrorMessage(error));
      setUpdatePhase('error');
    }
  };

  const openExternalPage = async (url: string) => {
    if (!tauri) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    try {
      await tauriClient.openProjectPage(url);
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    }
  };

  const scanDevices = async (announce = true) => {
    if (!tauri) {
      if (announce) notify('The browser preview uses the built-in demo device list.', 'neutral');
      return;
    }
    setScanning(true);
    try {
      const [portResult, wifiResult, statusResult] = await Promise.allSettled([
        tauriClient.listPorts(),
        tauriClient.discoverWifi(),
        tauriClient.bluetoothStatus(),
      ]);
      if (portResult.status === 'fulfilled') {
        const found = portResult.value;
        setPorts(found);
        setSelectedPort((current) =>
          found.some((port) => port.device === current) ? current : found[0]?.device ?? '',
        );
      }
      if (wifiResult.status === 'fulfilled') setNetworkDevices(wifiResult.value);

      const status = statusResult.status === 'fulfilled' ? statusResult.value : null;
      setBluetooth(status);
      let foundBle: BleDevice[] = [];
      if (status?.available && status.state === 'ready') {
        setBleScanning(true);
        try {
          foundBle = await tauriClient.scanBluetooth();
        } catch (error) {
          if (announce) notify(ipcErrorMessage(error), 'warn');
        } finally {
          setBleScanning(false);
        }
      }
      setBleDevices(foundBle);
      setBleAddress((current) =>
        foundBle.some((device) => device.address === current)
          ? current
          : foundBle[0]?.address ?? '',
      );

      if (announce) {
        const usb = portResult.status === 'fulfilled' ? portResult.value.length : 0;
        const wifi = wifiResult.status === 'fulfilled' ? wifiResult.value.length : 0;
        const ble = foundBle.length;
        const total = usb + wifi + ble;
        notify(
          total
            ? `Discovery: ${wifi} Wi-Fi · ${usb} USB port${usb === 1 ? '' : 's'} · ${ble} Bluetooth`
            : 'No pedal found over mDNS, USB, or Bluetooth',
          total ? 'good' : 'warn',
        );
      }
    } catch (error) {
      if (announce) notify(ipcErrorMessage(error), 'bad');
    } finally {
      setScanning(false);
    }
  };

  const refreshBluetooth = async (ask = false) => {
    if (!tauri) return;
    setBleScanning(true);
    try {
      const status = await tauriClient.bluetoothStatus(ask);
      setBluetooth(status);
      if (!status.available || status.state !== 'ready') {
        setBleDevices([]);
        return;
      }
      const found = await tauriClient.scanBluetooth();
      setBleDevices(found);
      setBleAddress((current) =>
        found.some((device) => device.address === current)
          ? current
          : found[0]?.address ?? '',
      );
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    } finally {
      setBleScanning(false);
    }
  };

  const openBluetoothSettings = async () => {
    try {
      await tauriClient.openBluetoothSettings();
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    }
  };

  useEffect(() => {
    if (section !== 'connection' || !tauri || bluetooth?.state !== 'starting') return;
    const timer = window.setTimeout(() => {
      void refreshBluetooth();
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [bluetooth, section, tauri]);

  useEffect(() => {
    if (section !== 'connection' || !tauri) return;
    void scanDevices(false);
    // Re-scan when the connection panel opens; scanDevices is intentionally
    // not a dependency because it closes over notify only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, tauri]);

  useEffect(() => {
    if (bluetooth && !bluetooth.available && transport === 'bluetooth') {
      setTransport(mobile ? 'network' : 'usb');
    }
  }, [bluetooth, mobile, transport]);

  useEffect(() => {
    if (section !== 'about' || updateChecked.current) return;
    updateChecked.current = true;
    void checkForUpdates();
    // One automatic check per visit to Settings; the card has a manual retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  useEffect(() => {
    if (section !== 'tone3000' || !tauri) return;
    let cancelled = false;
    void Promise.all([
      tauriClient.tone3000DownloadSettings(),
      tauriClient.tone3000Status(),
    ])
      .then(([settings, status]) => {
        if (cancelled) return;
        setTone3000Settings(settings);
        setTone3000Account(status.account);
        setTone3000Connected(status.connected);
      })
      .catch((error) => {
        if (!cancelled) notify(ipcErrorMessage(error), 'bad');
      });
    return () => {
      cancelled = true;
    };
  }, [section, tauri, notify]);

  const changeTone3000Folder = async () => {
    if (!tauri) return;
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        directory: true,
        defaultPath: tone3000Settings?.downloadsDir,
        title: 'Choose the TONE3000 downloads folder',
      });
      if (typeof selected !== 'string' || !selected) return;
      setTone3000Busy(true);
      const next = await tauriClient.tone3000SetDownloadsDir(selected);
      setTone3000Settings(next);
      notify(`TONE3000 downloads now save to ${next.downloadsDir}`, 'good');
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    } finally {
      setTone3000Busy(false);
    }
  };

  const openTone3000Folder = async () => {
    try {
      await tauriClient.openTone3000DownloadsFolder();
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    }
  };

  const connectTarget = async (target: string) => {
    if (!tauri) {
      notify('The browser preview uses the simulator. Open the Tauri shell to use USB or TCP.', 'neutral');
      return;
    }
    setConnecting(true);
    try {
      await connectReal(target);
    } finally {
      setConnecting(false);
    }
  };

  const manualTarget = manualAddress
    .trim()
    .replace(/^tcp:\/\//i, '')
    .replace(/^tcp:/i, '');

  const diagnosticText = [
    `app      ${appVersion ? `v${appVersion}` : 'dev'}`,
    `mode     ${connection.mode}`,
    `transport ${connection.transport}`,
    `address  ${connection.address || '—'}`,
    `device   ${connection.deviceName}`,
    `firmware ${connection.firmware || '—'}`,
    `poll     ${connection.pollMs} ms · ${connection.lastPollMs.toFixed(1)} ms last`,
    `state    ${connection.connected ? 'connected' : connection.autoSearch === 'searching' ? 'reconnecting' : 'offline'}`,
    connection.error ? `error    ${connection.error}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const versionOrder =
    latestRelease && appVersion
      ? compareVersions(latestRelease.version, appVersion)
      : null;
  const updateChip =
    updatePhase === 'checking'
      ? { label: 'Checking', tone: '' }
      : updatePhase === 'error'
        ? { label: 'Check failed', tone: 'chip--bad' }
        : !latestRelease
          ? { label: 'Not checked', tone: '' }
          : versionOrder === null
            ? { label: 'Latest found', tone: '' }
            : versionOrder > 0
              ? { label: 'Update available', tone: 'chip--warn' }
              : versionOrder < 0
                ? { label: 'Ahead of release', tone: '' }
                : { label: 'Up to date', tone: 'chip--good' };
  const updateStatus =
    updatePhase === 'checking'
      ? 'Contacting GitHub for the latest release…'
      : updatePhase === 'error'
        ? updateError || 'Could not check for updates.'
        : !latestRelease
          ? 'Check for updates to compare this build with the published release.'
          : !appVersion
            ? `The latest published release is v${latestRelease.version}. This build does not report a version.`
            : versionOrder === null
              ? `The latest published release is v${latestRelease.version}; this build reports v${appVersion}, which could not be compared.`
              : versionOrder > 0
                ? `v${latestRelease.version} is available — this build is v${appVersion}.`
                : versionOrder < 0
                  ? `This build (v${appVersion}) is newer than the latest published release (v${latestRelease.version}).`
                  : `Up to date — v${appVersion} is the latest published release.`;

  const midiPresetControllers = midi.controllers.filter((item) => item.scope === 'preset').length;
  const midiGlobalControllers = midi.controllers.filter((item) => item.scope === 'global').length;
  const midiActiveLinks = midi.controllers.reduce(
    (total, controller) =>
      total + controller.links.filter((link) => link.state === 'active').length,
    0,
  );
  const midiFallback = midi.pcMap ? midiFallbackCount(midi.pcMap.entries) : 0;

  return (
    <div className="settings-view">
      <header className="view-head settings-view__head">
        <div className="view-head__title">
          <span className="eyebrow">Preferences / device / diagnostics</span>
          <h1>Settings</h1>
          <span className="view-head__meta mono">
            {connection.deviceName} · firmware {connection.firmware}
          </span>
        </div>
        <div className="view-head__actions">
          <span className={`chip ${connection.connected ? 'chip--good' : 'chip--warn'}`}>
            {connection.connected
              ? 'Connected'
              : connection.autoSearch === 'searching'
                ? 'Reconnecting'
                : 'Offline'}
          </span>
          <button type="button" className="btn btn--sm" onClick={() => setConnectionOpen(true)}>
            <Cable size={12} /> Connection sheet
          </button>
        </div>
      </header>

      <div className="settings-view__grid">
        <nav className="settings-nav panel" aria-label="Settings sections">
          {SECTIONS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`settings-nav__item${section === item.id ? ' settings-nav__item--active' : ''}`}
                onClick={() => setSection(item.id)}
              >
                <Icon size={15} />
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.detail}</small>
                </span>
              </button>
            );
          })}
          <div className="settings-nav__foot">
            <span className="led led--on" aria-hidden="true" />
            <span className="mono">{connection.transport}</span>
          </div>
        </nav>

        <div className="settings-panel">
          {section === 'connection' && (
            <>
              <section className="settings-card panel">
                <header className="settings-card__head">
                  <div>
                    <h2>Connection</h2>
                    <p className="hint">Choose how the app reaches the pedal.</p>
                  </div>
                  <span className="chip chip--good">
                    {transport === 'bluetooth'
                      ? 'Bluetooth'
                      : transport === 'usb'
                        ? 'USB preferred'
                        : mobile
                          ? 'Wi-Fi'
                          : 'Network'}
                  </span>
                </header>
                {(!mobile || bluetooth?.available) && (
                  <div className="segmented settings-transport" role="group" aria-label="Transport">
                    {!mobile && (
                      <button type="button" aria-pressed={transport === 'usb'} onClick={() => setTransport('usb')}>
                        <Usb size={12} /> USB
                      </button>
                    )}
                    <button
                      type="button"
                      aria-pressed={transport === 'network'}
                      onClick={() => setTransport('network')}
                    >
                      <Wifi size={12} /> Network
                    </button>
                    {bluetooth?.available && (
                      <button
                        type="button"
                        aria-pressed={transport === 'bluetooth'}
                        onClick={() => setTransport('bluetooth')}
                      >
                        <Bluetooth size={12} /> Bluetooth
                      </button>
                    )}
                  </div>
                )}
                {transport === 'usb' && !mobile ? (
                  <div className="settings-rows">
                    <div className="settings-row settings-row--stack">
                      <div>
                        <strong>Serial port</strong>
                        <span className="hint">CDC-ACM · 115200 baud</span>
                      </div>
                      <div className="settings-inline">
                        <select
                          className="select"
                          aria-label="Serial port"
                          value={selectedPort}
                          onChange={(event) => setSelectedPort(event.target.value)}
                        >
                          {ports.length === 0 ? (
                            <option value="">No serial ports found</option>
                          ) : (
                            ports.map((port) => (
                              <option key={port.device} value={port.device}>
                                {port.device} — {port.description}
                              </option>
                            ))
                          )}
                        </select>
                        <button
                          type="button"
                          className="btn btn--sm"
                          onClick={() => void scanDevices()}
                          disabled={scanning || connecting}
                          aria-label="Rescan serial ports"
                        >
                          <RefreshCw size={12} className={scanning ? 'spin' : undefined} />
                        </button>
                        <button
                          type="button"
                          className="btn btn--sm btn--primary"
                          disabled={!selectedPort || connecting || connection.connected}
                          onClick={() => void connectTarget(`serial:${selectedPort}`)}
                        >
                          {connecting ? 'Connecting…' : 'Connect'}
                        </button>
                      </div>
                    </div>
                    <div className="settings-row">
                      <div>
                        <strong>Auto-reconnect</strong>
                        <span className="hint">Retry with backoff after unplug</span>
                      </div>
                      <Toggle label="Enabled" value={autoReconnect} onChange={setAutoReconnect} />
                    </div>
                    <div className="settings-row">
                      <div>
                        <strong>Reconnect on launch</strong>
                        <span className="hint">Remember the last device</span>
                      </div>
                      <Toggle label="Enabled" value={reconnectLaunch} onChange={setReconnectLaunch} />
                    </div>
                  </div>
                ) : transport === 'bluetooth' ? (
                  <div className="settings-rows">
                    {bluetooth?.state === 'ready' ? (
                      <>
                        <div className="settings-row">
                          <div>
                            <strong>Bluetooth LE</strong>
                            <span className="hint">
                              Nordic UART ·{' '}
                              {bleScanning
                                ? 'scanning…'
                                : `${bleDevices.length} device${bleDevices.length === 1 ? '' : 's'} found`}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="btn btn--sm"
                            onClick={() => void refreshBluetooth()}
                            disabled={bleScanning || connecting}
                          >
                            <RefreshCw size={12} className={bleScanning ? 'spin' : undefined} />
                            {bleScanning ? 'Scanning…' : 'Scan'}
                          </button>
                        </div>
                        {bleDevices.length === 0 ? (
                          <p className="settings-note">
                            {bleScanning
                              ? 'Scanning Bluetooth for your pedal…'
                              : 'No Bluetooth pedal answered. Make sure the pedal is powered on, Bluetooth is enabled, and it is nearby.'}
                          </p>
                        ) : (
                          bleDevices.map((device) => (
                            <button
                              key={device.address}
                              type="button"
                              className="discovered-device"
                              disabled={connecting || connection.connected}
                              onClick={() => {
                                setBleAddress(device.address);
                                void connectTarget(`ble:${device.address}`);
                              }}
                            >
                              <span
                                className={`led ${bleAddress === device.address ? 'led--on' : 'led--off'}`}
                                aria-hidden="true"
                              />
                              <span>
                                <strong>{device.name}</strong>
                                <small>
                                  BLE · NUS
                                  {device.rssi != null ? ` · ${device.rssi} dBm` : ''}
                                </small>
                              </span>
                              <span className="mono">{device.address}</span>
                            </button>
                          ))
                        )}
                      </>
                    ) : (
                      <div className="settings-row settings-row--stack">
                        <div>
                          <strong>
                            {bluetooth?.state === 'off'
                              ? 'Bluetooth is off'
                              : bluetooth?.state === 'permission_denied'
                                ? 'Bluetooth permission needed'
                                : 'Bluetooth is not ready'}
                          </strong>
                          <span className="hint">
                            {bluetooth?.message ?? 'Checking Bluetooth…'}
                          </span>
                        </div>
                        <div className="settings-inline">
                          <button
                            type="button"
                            className="btn btn--sm"
                            onClick={() => void refreshBluetooth(true)}
                            disabled={bleScanning}
                          >
                            <RefreshCw size={12} className={bleScanning ? 'spin' : undefined} />
                            {bluetooth?.state === 'permission_denied'
                              ? bluetooth?.settings_available
                                ? 'Retry'
                                : 'Grant permission'
                              : bluetooth?.state === 'off'
                                ? bluetooth?.settings_available
                                  ? 'Retry'
                                  : 'Turn on / retry'
                                : 'Retry'}
                          </button>
                          {bluetooth?.settings_available &&
                            (bluetooth.state === 'off' ||
                              bluetooth.state === 'permission_denied') && (
                              <button
                                type="button"
                                className="btn btn--sm"
                                onClick={() => void openBluetoothSettings()}
                              >
                                Bluetooth settings
                              </button>
                            )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="settings-rows">
                    <div className="settings-row">
                      <div>
                        <strong>Network discovery</strong>
                        <span className="hint">mDNS · _http._tcp · voidx</span>
                      </div>
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={() => void scanDevices()}
                        disabled={scanning || connecting}
                      >
                        <RefreshCw size={12} className={scanning ? 'spin' : undefined} />
                        {scanning ? 'Scanning…' : 'Scan'}
                      </button>
                    </div>
                    {networkDevices.length === 0 ? (
                      <p className="settings-note">
                        {scanning
                          ? 'Scanning Wi-Fi for _http._tcp devices…'
                          : mobile
                            ? bluetooth?.available
                              ? 'No Wi-Fi pedal answered mDNS. Enter an address below or use Bluetooth.'
                              : 'No Wi-Fi pedal answered mDNS. Enter an address below.'
                            : 'No Wi-Fi pedal answered mDNS. Enter an address below, or connect over USB/Bluetooth.'}
                      </p>
                    ) : (
                      networkDevices.map((device) => (
                        <button
                          key={device.service}
                          type="button"
                          className="discovered-device"
                          disabled={connecting || connection.connected}
                          onClick={() =>
                            void connectTarget(`tcp:${device.host}:${device.port}`)
                          }
                        >
                          <span
                            className={`led ${device.valid ? 'led--on' : 'led--off'}`}
                            aria-hidden="true"
                          />
                          <span>
                            <strong>{device.name}</strong>
                            <small>
                              {device.valid ? 'VoidX · mDNS' : 'Not a VoidX device'}
                              {device.mac ? ` · ${device.mac}` : ''}
                            </small>
                          </span>
                          <span className="mono">{device.host}:{device.port}</span>
                        </button>
                      ))
                    )}
                    <form
                      className="settings-inline"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (manualTarget) void connectTarget(`tcp:${manualTarget}`);
                      }}
                    >
                      <label className="field-label" htmlFor="manual-tcp">
                        Manual TCP
                      </label>
                      <input
                        id="manual-tcp"
                        className="input input--mono"
                        placeholder="192.168.1.97:8080"
                        value={manualAddress}
                        onChange={(event) => setManualAddress(event.target.value)}
                      />
                      <button
                        type="submit"
                        className="btn btn--sm btn--primary"
                        disabled={!manualTarget || connecting || connection.connected}
                      >
                        {connecting ? 'Connecting…' : 'Connect'}
                      </button>
                    </form>
                  </div>
                )}
              </section>

              <section className="settings-card panel">
                <header className="settings-card__head">
                  <div>
                    <h2>Device</h2>
                    <p className="hint">Identity and alias.</p>
                  </div>
                  <span className="chip">{connection.firmware}</span>
                </header>
                <dl className="settings-meta">
                  <div>
                    <dt>Model</dt>
                    <dd>StompStation PRO</dd>
                  </div>
                  <div>
                    <dt>Device</dt>
                    <dd>{connection.deviceName || 'StompStation PRO'}</dd>
                  </div>
                  <div>
                    <dt>Firmware</dt>
                    <dd className="mono">{connection.firmware || '—'}</dd>
                  </div>
                  <div>
                    <dt>Transport</dt>
                    <dd className="mono">{connection.transport || '—'}</dd>
                  </div>
                  <div>
                    <dt>Address</dt>
                    <dd className="mono">{connection.address || '—'}</dd>
                  </div>
                </dl>
                <div className="settings-row" style={{ marginTop: 10 }}>
                  <div>
                    <strong>
                      {connection.connected
                        ? 'Connected'
                        : connection.autoSearch === 'searching'
                          ? 'Reconnecting'
                          : 'Offline'}
                    </strong>
                    <span className="hint">
                      {connection.connected
                        ? connection.address || connection.transport
                        : connection.autoSearch === 'searching'
                          ? 'Reconnecting to the pedal…'
                          : 'No active session'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={!connection.connected}
                    onClick={() => disconnect()}
                  >
                    Disconnect
                  </button>
                </div>
                <div className="settings-inline">
                  <label className="field-label" htmlFor="device-alias">Alias</label>
                  <input
                    id="device-alias"
                    className="input"
                    value={alias}
                    onChange={(event) => setAlias(event.target.value)}
                  />
                  <button type="button" className="btn btn--sm" onClick={() => notify(`Alias set to “${alias}”`, 'good')}>
                    Save alias
                  </button>
                </div>
                <div className="danger-zone">
                  <div>
                    <strong>Factory reset</strong>
                    <span className="hint">Erases presets, captures, and device settings.</span>
                  </div>
                  <button type="button" className="btn btn--danger btn--sm" onClick={() => setResetOpen(true)}>
                    <ShieldAlert size={12} /> Reset…
                  </button>
                </div>
              </section>

              <section className="settings-card panel">
                <header className="settings-card__head">
                  <div>
                    <h2>USB diagnostics</h2>
                    <p className="hint">Ported from the current client — explain failure, don't hide it.</p>
                  </div>
                  <button type="button" className="btn btn--sm" onClick={() => copyDiagnostics()}>
                    <Copy size={12} /> Copy report
                  </button>
                </header>
                <pre className="code-block">{diagnosticText}</pre>
                <p className="settings-note">
                  If the pedal appears in sysfs but no <span className="mono">/dev/ttyACM*</span> exists, the
                  <span className="mono"> cdc_acm</span> module is missing or not bound. Reboot into the
                  installed kernel or load the module, then re-scan.
                </p>
              </section>
            </>
          )}

          {section === 'audio' && (
            <section className="settings-card panel">
              <header className="settings-card__head">
                <div>
                  <h2>Audio & pedal</h2>
                  <p className="hint">Input gains write the pedal; connection state is display-only.</p>
                </div>
                <span className="chip">Global</span>
              </header>
              <div className="settings-knobs">
                {input.gain1 ? (
                  <div className="settings-knob">
                    <Knob
                      control={input.gain1}
                      size="md"
                      onChange={(value) => setInputGain(1, value)}
                      format={(value) => `${value > 0 ? '+' : ''}${value.toFixed(1)}`}
                    />
                  </div>
                ) : (
                  <div className="settings-knob settings-knob--missing">
                    <span className="field-label">In 1 digital gain</span>
                    <span className="hint">Not exposed by this firmware</span>
                  </div>
                )}
                {input.gain2 ? (
                  <div className="settings-knob">
                    <Knob
                      control={input.gain2}
                      size="md"
                      onChange={(value) => setInputGain(2, value)}
                      format={(value) => `${value > 0 ? '+' : ''}${value.toFixed(1)}`}
                    />
                  </div>
                ) : (
                  <div className="settings-knob settings-knob--missing">
                    <span className="field-label">In 2 digital gain</span>
                    <span className="hint">Not exposed by this firmware</span>
                  </div>
                )}
                <MiniControl id="ctrl.min" label="EXP min" value={0} min={0} max={100} step={1} />
                <MiniControl id="ctrl.max" label="EXP max" value={100} min={0} max={100} step={1} />
                <MiniControl id="phones" label="Headphones" value={70} min={0} max={100} step={1} />
              </div>
              <div className="settings-rows">
                <div className="settings-row">
                  <div>
                    <strong>In 1 connection</strong>
                    <span className="hint">Read-only · firmware reports the jack state</span>
                  </div>
                  <span
                    className={`chip ${input.connected1 ? 'chip--good' : ''}`}
                    aria-label={`Input 1 connection: ${
                      input.connected1 == null
                        ? 'unknown'
                        : input.connected1
                          ? 'connected'
                          : 'not connected'
                    }`}
                  >
                    {input.connected1 == null
                      ? 'Unknown'
                      : input.connected1
                        ? 'Connected'
                        : 'No signal'}
                  </span>
                </div>
                <div className="settings-row">
                  <div>
                    <strong>In 2 connection</strong>
                    <span className="hint">Read-only · never written by the app</span>
                  </div>
                  <span
                    className={`chip ${input.connected2 ? 'chip--good' : ''}`}
                    aria-label={`Input 2 connection: ${
                      input.connected2 == null
                        ? 'unknown'
                        : input.connected2
                          ? 'connected'
                          : 'not connected'
                    }`}
                  >
                    {input.connected2 == null
                      ? 'Unknown'
                      : input.connected2
                        ? 'Connected'
                        : 'No signal'}
                  </span>
                </div>
                <div className="settings-row">
                  <div>
                    <strong>Ground lift</strong>
                    <span className="hint">Breaks the USB shield ground</span>
                  </div>
                  <Toggle label="On" value={false} onChange={() => notify('Ground lift toggled (demo)', 'neutral')} />
                </div>
                <div className="settings-row">
                  <div>
                    <strong>USB audio mode</strong>
                    <span className="hint">Class-compliant 48 kHz interface</span>
                  </div>
                  <select className="select" defaultValue="48 kHz / 24-bit">
                    <option>48 kHz / 24-bit</option>
                    <option>44.1 kHz / 24-bit</option>
                  </select>
                </div>
              </div>
            </section>
          )}

          {section === 'midi' && (
            <>
              <header className="settings-section__head">
                <div>
                  <span className="eyebrow">Device settings</span>
                  <h2>MIDI</h2>
                  <p className="hint">
                    Program changes, fixed CCs, and the six assignable controllers. Changes write
                    to the pedal immediately.
                  </p>
                </div>
              </header>

              <section className="settings-card panel">
                <header className="settings-card__head">
                  <div>
                    <h2>MIDI input</h2>
                    <p className="hint">Channel and clock are global; they never mark a preset edited.</p>
                  </div>
                  <span className="chip chip--good">Global</span>
                </header>
                <div className="settings-rows">
                  <div className="settings-row">
                    <div>
                      <strong>MIDI address</strong>
                      <span className="hint">
                        {midi.channel
                          ? `${midi.channel.value} · Channel ${midi.channel.value + 1}`
                          : 'Not exposed by this firmware'}
                      </span>
                    </div>
                    {midi.channel ? (
                      <select
                        className="select"
                        aria-label="MIDI address"
                        value={midi.channel.value}
                        onChange={(event) => setMidiChannel(Number(event.target.value))}
                      >
                        {Array.from({ length: 16 }, (_, value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="chip">Not exposed</span>
                    )}
                  </div>
                  <div className="settings-row">
                    <div>
                      <strong>MIDI clock</strong>
                      <span className="hint">Read-only · the pedal reports tempo over MIDI</span>
                    </div>
                    <span
                      className={`chip ${midi.clock?.active ? 'chip--good' : ''}`}
                      title={midi.clock ? `raw value ${midi.clock.value}` : undefined}
                    >
                      {midi.clock == null
                        ? 'Not exposed'
                        : midi.clock.active
                          ? 'Clock detected'
                          : 'No clock'}
                    </span>
                  </div>
                  <div className="settings-row">
                    <div>
                      <strong>Fixed CC reference</strong>
                      <span className="hint">Read-only table of the pedal's fixed MIDI CCs</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() =>
                        fixedCcRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
                      }
                    >
                      View fixed CC table
                    </button>
                  </div>
                </div>
              </section>

              <section className="settings-card panel">
                <header className="settings-card__head">
                  <div>
                    <h2>Controllers</h2>
                    <p className="hint">Six assignable controllers across two scopes.</p>
                  </div>
                  <span className="chip">{midiActiveLinks} active links</span>
                </header>
                <dl className="settings-meta">
                  <div>
                    <dt>Preset</dt>
                    <dd>{midiPresetControllers} controllers</dd>
                  </div>
                  <div>
                    <dt>Global</dt>
                    <dd>{midiGlobalControllers} controllers</dd>
                  </div>
                  <div>
                    <dt>Active links</dt>
                    <dd>{midiActiveLinks}</dd>
                  </div>
                </dl>
                <div className="settings-row" style={{ paddingTop: 0 }}>
                  <div>
                    <strong>Manage controllers</strong>
                    <span className="hint">Preset controller edits mark the current preset edited.</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn--sm btn--primary"
                    onClick={() => openMidiControllers()}
                  >
                    Manage controllers
                  </button>
                </div>
              </section>

              <section className="settings-card panel">
                <header className="settings-card__head">
                  <div>
                    <h2>Program change map</h2>
                    <p className="hint">Maps MIDI program changes to the 60 preset slots.</p>
                  </div>
                  <span className="chip">
                    {midi.pcMap ? `${midi.pcMap.entries.length} entries` : 'Not exposed'}
                  </span>
                </header>
                {midi.pcMap ? (
                  <>
                    <div className="settings-row" style={{ paddingTop: 0 }}>
                      <div>
                        <strong>PC 0</strong>
                        <span className="hint">
                          {midiBankLabel(midi.pcMap.entries[0])} ·{' '}
                          {midiSlotName(preset.names, midi.pcMap.entries[0])}
                        </span>
                      </div>
                      {midiFallback > 0 ? (
                        <span className="chip chip--warn">{midiFallback} PCs fall back</span>
                      ) : (
                        <span className="chip chip--good">Unique</span>
                      )}
                    </div>
                    {midiFallback > 0 && (
                      <p className="settings-note">
                        {midiFallback} program change{midiFallback === 1 ? '' : 's'} point
                        {midiFallback === 1 ? 's' : ''} at a preset already used by another PC. Edit
                        the map to assign a distinct preset.
                      </p>
                    )}
                  </>
                ) : (
                  <p className="settings-note">This firmware does not expose a program change map.</p>
                )}
                <div className="settings-row">
                  <div>
                    <strong>Edit map</strong>
                    <span className="hint">Global · applying the map never marks a preset edited.</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={!midi.pcMap}
                    onClick={() => openMidiPcMap()}
                  >
                    Edit PC map
                  </button>
                </div>
              </section>

              <section className="settings-card panel" ref={fixedCcRef}>
                <header className="settings-card__head">
                  <div>
                    <h2>Fixed MIDI CC</h2>
                    <p className="hint">Read-only reference generated from the pedal's fixed CC nodes.</p>
                  </div>
                  <span className="chip">{midi.fixedCc.length} CCs</span>
                </header>
                {midi.fixedCc.length === 0 ? (
                  <p className="settings-note">This firmware does not expose fixed CCs.</p>
                ) : (
                  <div className="settings-table settings-table--midi">
                    <div className="settings-table__head">
                      <span>CC</span>
                      <span>Target</span>
                      <span>Behavior</span>
                      <span>Path</span>
                    </div>
                    {midi.fixedCc.map((entry) => (
                      <div className="settings-table__row" key={entry.path}>
                        <span className="mono">{entry.cc}</span>
                        <span>{entry.label}</span>
                        <span>{entry.behavior}</span>
                        <span className="mono">{entry.targetPath}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {section === 'appearance' && (
            <>
              <section className="settings-card panel">
                <header className="settings-card__head">
                  <div>
                    <h2>Theme</h2>
                    <p className="hint">Validated token files. No arbitrary CSS, no remote assets.</p>
                  </div>
                  <button type="button" className="btn btn--sm" onClick={() => setTheme('studio')}>
                    <RotateCcw size={12} /> Reset to Studio Black
                  </button>
                </header>
                <div className="theme-grid">
                  {THEMES.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`theme-card${theme === item.id ? ' theme-card--active' : ''}`}
                      onClick={() => setTheme(item.id)}
                      aria-pressed={theme === item.id}
                    >
                      <span className="theme-card__preview" style={{ background: item.swatches[0] }}>
                        <span className="theme-card__panel" style={{ background: item.swatches[1] }}>
                          <span style={{ background: item.swatches[2] }} />
                          <span style={{ background: item.swatches[3] }} />
                          <span style={{ background: item.swatches[4] }} />
                        </span>
                        <span className="theme-card__pedal" style={{ background: item.chassis }} />
                      </span>
                      <span className="theme-card__body">
                        <strong>{item.name}</strong>
                        <small>{item.description}</small>
                      </span>
                      {theme === item.id && <Check size={14} className="theme-card__check" />}
                    </button>
                  ))}
                </div>
              </section>
              <section className="settings-card panel">
                <header className="settings-card__head">
                  <div>
                    <h2>Layout & motion</h2>
                    <p className="hint">Local preferences. Never writes device state.</p>
                  </div>
                </header>
                <div className="settings-rows">
                  <div className="settings-row">
                    <div>
                      <strong>Density</strong>
                      <span className="hint">Comfortable keeps stage-sized targets</span>
                    </div>
                    <div className="segmented">
                      {(['comfortable', 'compact'] as Density[]).map((value) => (
                        <button key={value} type="button" aria-pressed={density === value} onClick={() => setDensity(value)}>
                          {value}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="settings-row">
                    <div>
                      <strong>Motion</strong>
                      <span className="hint">Reduced removes non-essential animation</span>
                    </div>
                    <div className="segmented">
                      {(['full', 'reduced'] as Motion[]).map((value) => (
                        <button key={value} type="button" aria-pressed={motion === value} onClick={() => setMotion(value)}>
                          {value}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="settings-row">
                    <div>
                      <strong>Compact chain</strong>
                      <span className="hint">
                        Two knobs per pedal and a model-only amp plate for long chains
                      </span>
                    </div>
                    <div className="segmented">
                      <button type="button" aria-pressed={compactChain} onClick={() => setCompactChain(true)}>
                        On
                      </button>
                      <button type="button" aria-pressed={!compactChain} onClick={() => setCompactChain(false)}>
                        Off
                      </button>
                    </div>
                  </div>
                </div>
              </section>
            </>
          )}

          {section === 'editor' && (
            <section className="settings-card panel">
              <header className="settings-card__head">
                <div>
                  <h2>Editor</h2>
                  <p className="hint">Shell knob maps are a UI decision, stored per block type.</p>
                </div>
                <span className="chip">Auto map</span>
              </header>
              <div className="settings-table">
                <div className="settings-table__head">
                  <span>Block family</span>
                  <span>Knob 1</span>
                  <span>Knob 2</span>
                  <span>Knob 3</span>
                </div>
                {[
                  ['Drive', 'Gain', 'Tone', 'Volume'],
                  ['Amp (NAM)', 'Gain', 'Bass', 'Treble'],
                  ['Compressor', 'Threshold', 'Ratio', 'Level'],
                  ['Noise gate', 'Threshold', 'Decay', '—'],
                  ['Delay', 'Time', 'Feedback', 'Mix'],
                  ['Reverb', 'Mix', 'Decay', 'Pre-delay'],
                  ['Modulation', 'Rate', 'Depth', 'Mix'],
                  ['Cabinet', 'Level', 'Blend', 'Low cut'],
                ].map((row) => (
                  <div className="settings-table__row" key={row[0]}>
                    {row.map((cell) => (
                      <span key={cell}>{cell}</span>
                    ))}
                  </div>
                ))}
              </div>
              <div className="settings-row" style={{ marginTop: 16 }}>
                <div>
                  <strong>Reset all knob overrides</strong>
                  <span className="hint">Return every shell to the authored priority map.</span>
                </div>
                <button type="button" className="btn btn--sm" onClick={() => notify('Knob map reset to auto', 'good')}>
                  <RotateCcw size={12} /> Reset
                </button>
              </div>
              <p className="settings-note">
                A block with two eligible continuous parameters gets two knobs. Model and IR selectors
                never become knobs. Overrides are settings, not preset data.
              </p>
            </section>
          )}

          {section === 'tone3000' && (
            <section className="settings-card panel">
              <header className="settings-card__head">
                <div>
                  <h2>TONE3000</h2>
                  <p className="hint">
                    Account session and where downloaded NAM and IR models are stored.
                  </p>
                </div>
                <span className={`chip ${tone3000Connected ? 'chip--good' : ''}`}>
                  {tone3000Connected ? 'Connected' : 'Not connected'}
                </span>
              </header>
              <dl className="settings-meta">
                <div>
                  <dt>Account</dt>
                  <dd>
                    {tone3000Connected ? (tone3000Account ?? 'Connected') : 'Not connected'}
                  </dd>
                </div>
                <div>
                  <dt>Downloads folder</dt>
                  <dd className="mono" style={{ overflowWrap: 'anywhere' }}>
                    {tone3000Settings?.downloadsDir ?? '—'}
                  </dd>
                </div>
                <div>
                  <dt>Default folder</dt>
                  <dd className="mono" style={{ overflowWrap: 'anywhere' }}>
                    {tone3000Settings?.defaultDownloadsDir ?? '—'}
                  </dd>
                </div>
              </dl>
              <div className="settings-row" style={{ marginTop: 12 }}>
                <div>
                  <strong>Stored downloads</strong>
                  <span className="hint">
                    {mobile
                      ? 'Android keeps downloads in app storage.'
                      : 'Changing this moves existing TONE3000 downloads to the new folder.'}
                  </span>
                </div>
                <div className="settings-inline">
                  {!mobile && (
                    <button
                      type="button"
                      className="btn btn--sm"
                      disabled={tone3000Busy || !tauri}
                      onClick={() => void changeTone3000Folder()}
                    >
                      {tone3000Busy ? 'Moving…' : 'Change folder…'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={!tauri}
                    onClick={() => void openTone3000Folder()}
                  >
                    <FolderOpen size={12} /> Open folder
                  </button>
                </div>
              </div>
              <p className="settings-note">
                Sign in, reconnect, or download tones from the TONE3000 tab. The account
                session is stored in the platform credential store.
              </p>
            </section>
          )}

          {section === 'diagnostics' && (
            <>
              <section className="settings-card panel">
                <header className="settings-card__head">
                  <div>
                    <h2>Diagnostics</h2>
                    <p className="hint">USB, kernel module, poll timing, and the recent log.</p>
                  </div>
                  <button type="button" className="btn btn--sm" onClick={() => copyDiagnostics()}>
                    <Copy size={12} /> Copy report
                  </button>
                </header>
                <pre className="code-block">{diagnosticText}</pre>
                <div className="settings-rows">
                  <div className="settings-row">
                    <div>
                      <strong>Poll cadence</strong>
                      <span className="hint">read root every 500 ms; browse every 2 s on TCP</span>
                    </div>
                    <span className="mono">{connection.pollMs} ms</span>
                  </div>
                  <div className="settings-row">
                    <div>
                      <strong>Last reply</strong>
                      <span className="hint">Median over the last 20 requests</span>
                    </div>
                    <span className="mono">{connection.lastPollMs.toFixed(1)} ms</span>
                  </div>
                  <div className="settings-row">
                    <div>
                      <strong>Activity history</strong>
                      <span className="hint">In-memory session log · newest 80 entries · no payloads</span>
                    </div>
                    <span className="mono">{activity.length} entries</span>
                  </div>
                  <div className="settings-row">
                    <div>
                      <strong>Crash reports</strong>
                      <span className="hint">
                        Off · no telemetry is sent; use Copy report to share manually
                      </span>
                    </div>
                    <span className="chip">Off</span>
                  </div>
                </div>
              </section>
              <section className="settings-card panel">
                <header className="settings-card__head">
                  <div>
                    <h2>Activity log</h2>
                    <p className="hint">The same entries as the utility rail, with full history.</p>
                  </div>
                  <Keyboard size={15} />
                </header>
                <ul className="activity-list activity-list--full">
                  {activity.slice(0, 8).map((entry) => (
                    <li key={entry.id} className="activity-item">
                      <span className={`activity-dot activity-dot--${entry.tone ?? 'neutral'}`} aria-hidden="true" />
                      <div className="activity-item__body">
                        <strong>{entry.title}</strong>
                        {entry.detail && <span>{entry.detail}</span>}
                      </div>
                      <span className="activity-item__time mono">{entry.time}</span>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}

          {section === 'about' && (
            <>
              <section className="settings-card panel">
                <header className="settings-card__head">
                  <div>
                    <h2>Updates</h2>
                    <p className="hint">
                      Compares this build with the latest published GitHub release. No account or
                      telemetry.
                    </p>
                  </div>
                  <span className={`chip ${updateChip.tone}`}>{updateChip.label}</span>
                </header>
                <dl className="settings-meta">
                  <div>
                    <dt>Installed</dt>
                    <dd className="mono">{appVersion ? `v${appVersion}` : 'dev build'}</dd>
                  </div>
                  <div>
                    <dt>Latest release</dt>
                    <dd className="mono">{latestRelease ? `v${latestRelease.version}` : '—'}</dd>
                  </div>
                  <div>
                    <dt>Published</dt>
                    <dd className="mono">{latestRelease?.publishedAt?.slice(0, 10) ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>Source</dt>
                    <dd>GitHub releases</dd>
                  </div>
                </dl>
                <p className="settings-note" role="status" aria-live="polite">
                  {updateStatus}
                </p>
                <div className="about-card__links">
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => void checkForUpdates()}
                    disabled={updatePhase === 'checking'}
                  >
                    <RefreshCw
                      size={12}
                      className={updatePhase === 'checking' ? 'spin' : undefined}
                    />
                    {updatePhase === 'checking'
                      ? 'Checking…'
                      : latestRelease
                        ? 'Check again'
                        : 'Check now'}
                  </button>
                  {latestRelease && (
                    <button
                      type="button"
                      className="btn btn--sm btn--primary"
                      onClick={() => void openExternalPage(latestRelease.url)}
                    >
                      <ExternalLink size={12} /> View release
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => void openExternalPage(ISSUES_PAGE)}
                  >
                    <Bug size={12} /> Report Bug
                  </button>
                </div>
              </section>

              <section className="settings-card panel about-card">
                <header className="settings-card__head">
                  <div>
                    <h2>StompStation</h2>
                    <p className="hint">Pedalboard-first desktop controller for the Sonulab StompStation PRO.</p>
                  </div>
                  <span className="chip chip--good">{appVersion ? `v${appVersion}` : 'dev'}</span>
                </header>
                <dl className="settings-meta">
                  <div>
                    <dt>Frame</dt>
                    <dd>Tauri 2 · Rust + React 19</dd>
                  </div>
                  <div>
                    <dt>Protocol</dt>
                    <dd>VoidX node protocol · firmware 2.5.3</dd>
                  </div>
                  <div>
                    <dt>Theme</dt>
                    <dd>{THEMES.find((item) => item.id === theme)?.name}</dd>
                  </div>
                  <div>
                    <dt>Fonts</dt>
                    <dd>Inter · JetBrains Mono (OFL)</dd>
                  </div>
                </dl>
                <p className="settings-note">
                  The Python GTK client remains in the repository as the protocol oracle and fallback.
                  This build is the Tauri parity path. No Python runtime ships in the release app.
                </p>
                <div className="about-card__links">
                  <button type="button" className="btn btn--sm" onClick={() => notify('Licenses: MIT, Apache-2.0, OFL', 'neutral')}>
                    Licenses
                  </button>
                  <button type="button" className="btn btn--sm" onClick={() => copyDiagnostics()}>
                    <Copy size={12} /> Copy report
                  </button>
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      <Dialog.Root open={resetOpen} onOpenChange={(open) => { setResetOpen(open); if (!open) setResetText(''); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog-content" aria-describedby={undefined}>
            <div className="dialog-head">
              <div>
                <Dialog.Title className="dialog-title">Factory reset</Dialog.Title>
                <p className="hint">This cannot be undone from the app.</p>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="icon-btn" aria-label="Close factory reset dialog">
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>
            <div className="dialog-body">
              <ul className="consequence-list">
                <li>All 52 presets are erased.</li>
                <li>NAM, PNAM, and IR slots are cleared.</li>
                <li>Global EQ, tuner reference, and input calibration reset.</li>
                <li>USB and network settings return to defaults.</li>
              </ul>
              <label className="field-label" htmlFor="reset-confirm">
                Type RESET to confirm
              </label>
              <input
                id="reset-confirm"
                className="input input--mono"
                autoFocus
                value={resetText}
                onChange={(event) => setResetText(event.target.value)}
                placeholder="RESET"
              />
            </div>
            <div className="dialog-foot">
              <Dialog.Close asChild>
                <button type="button" className="btn">Cancel</button>
              </Dialog.Close>
              <button
                type="button"
                className="btn btn--danger"
                disabled={resetText !== 'RESET'}
                onClick={() => {
                  setResetOpen(false);
                  setResetText('');
                  notify('Factory reset is disabled in the demo build', 'warn');
                }}
              >
                <ShieldAlert size={13} /> Factory reset
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
};
