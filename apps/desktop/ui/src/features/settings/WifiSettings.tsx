import * as Dialog from '@radix-ui/react-dialog';
import { Eye, EyeOff, Wifi, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { ipcErrorMessage, tauriClient } from '../../ipc/client';
import type { WifiStatus } from '../../ipc/client';
import { useAppStore } from '../../stores/useAppStore';

export interface WifiClient {
  getWifiStatus: () => Promise<WifiStatus>;
  setWifiCredentials: (ssid: string, password: string | null) => Promise<WifiStatus>;
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

const byteLength = (value: string) => new TextEncoder().encode(value).length;

const stateLabel = (state: string) =>
  ({
    CONNECTED: 'Connected',
    CONNECTING: 'Connecting…',
    DISCONNECTED: 'Disconnected',
    DISABLED: 'Wi-Fi off',
    UNKNOWN: 'Unknown',
  })[state] ?? state;

const validationError = (
  ssid: string,
  password: string,
  confirm: string,
): string | null => {
  if (!ssid) return 'Enter the network name.';
  if (byteLength(ssid) > 32) return 'Network names are at most 32 UTF-8 bytes.';
  if (CONTROL_CHARACTERS.test(ssid)) {
    return 'Network names cannot contain line breaks or control characters.';
  }
  if (password) {
    if (byteLength(password) < 8) return 'Wi-Fi passwords are at least 8 characters.';
    if (byteLength(password) > 63) return 'Wi-Fi passwords are at most 63 characters.';
    if (CONTROL_CHARACTERS.test(password)) {
      return 'Wi-Fi passwords cannot contain line breaks or control characters.';
    }
    if (password !== confirm) return 'The two passwords differ.';
  }
  return null;
};

export const WifiSettingsCard = ({ client = tauriClient }: { client?: WifiClient }) => {
  const connection = useAppStore((state) => state.connection);
  const notify = useAppStore((state) => state.notify);
  const [status, setStatus] = useState<WifiStatus | null>(null);
  const [readError, setReadError] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [ssid, setSsid] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState('');
  const [applying, setApplying] = useState(false);
  const loadingRef = useRef(false);

  const enabled = connection.connected && connection.mode === 'device';
  const wifiSession =
    connection.address.startsWith('tcp:') ||
    connection.transport.toLowerCase().startsWith('wi-fi') ||
    connection.transport.toLowerCase().startsWith('network');
  const locked = connection.requiresPassword && !connection.authenticated;
  const available = status?.available ?? false;
  const canChange = enabled && available && !wifiSession && !locked;

  useEffect(() => {
    if (!enabled) {
      setStatus(null);
      setReadError('');
      return;
    }
    let active = true;
    const load = async () => {
      if (loadingRef.current) return;
      loadingRef.current = true;
      try {
        const next = await client.getWifiStatus();
        if (!active) return;
        setStatus(next);
        setReadError('');
      } catch (error) {
        if (active) setReadError(ipcErrorMessage(error));
      } finally {
        loadingRef.current = false;
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 10_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [client, enabled]);

  const openDialog = () => {
    if (!status) return;
    setSsid(status.ssid);
    setPassword('');
    setConfirm('');
    setClearPassword(false);
    setShowPassword(false);
    setFormError('');
    setDialogOpen(true);
  };

  const apply = async () => {
    if (!status) return;
    const problem = validationError(ssid, clearPassword ? '' : password, confirm);
    if (problem) {
      setFormError(problem);
      return;
    }
    setFormError('');
    setApplying(true);
    try {
      // A blank field means "keep the stored password". Clearing is explicit:
      // the open-network option sends the empty string.
      const payload = clearPassword
        ? ''
        : password || (status.password_set ? null : '');
      const next = await client.setWifiCredentials(ssid, payload);
      setStatus(next);
      setDialogOpen(false);
      notify(
        next.state === 'CONNECTED'
          ? 'Wi-Fi settings saved'
          : 'Wi-Fi settings saved; the pedal is connecting…',
        'good',
      );
    } catch (error) {
      setFormError(ipcErrorMessage(error));
    } finally {
      setApplying(false);
    }
  };

  return (
    <>
      <section className="settings-card panel">
        <header className="settings-card__head">
          <div>
            <h2>Wi-Fi network</h2>
            <p className="hint">The network the pedal joins. Managed on the pedal.</p>
          </div>
          <Wifi size={15} />
        </header>

        {!enabled ? (
          <p className="settings-note">Connect to the pedal to manage its Wi-Fi network.</p>
        ) : readError ? (
          <p className="settings-note" role="alert">
            {readError}
          </p>
        ) : !status ? (
          <p className="settings-note">Reading Wi-Fi settings…</p>
        ) : !status.available ? (
          <p className="settings-note">This firmware does not expose Wi-Fi settings.</p>
        ) : (
          <>
            <dl className="settings-meta">
              <div>
                <dt>Network</dt>
                <dd>{status.ssid || '—'}</dd>
              </div>
              <div>
                <dt>State</dt>
                <dd>{stateLabel(status.state)}</dd>
              </div>
              <div>
                <dt>Password</dt>
                <dd>{status.password_set ? 'Password set' : 'Open network'}</dd>
              </div>
            </dl>
            {wifiSession && (
              <p className="settings-note">
                Connect over USB or Bluetooth to change Wi-Fi settings. Applying new
                credentials over the current Wi-Fi session would disconnect the pedal.
              </p>
            )}
            {locked && (
              <p className="settings-note">
                Enter the pedal password before changing Wi-Fi settings.
              </p>
            )}
            <div className="settings-row">
              <div>
                <strong>Change network</strong>
                <span className="hint">Names may contain spaces, punctuation, and accents.</span>
              </div>
              <button
                type="button"
                className="btn btn--sm"
                disabled={!canChange}
                onClick={openDialog}
              >
                Change network…
              </button>
            </div>
          </>
        )}
      </section>

      <Dialog.Root
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!applying) setDialogOpen(open);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog-content" aria-describedby={undefined}>
            <div className="dialog-head">
              <div>
                <Dialog.Title className="dialog-title">Wi-Fi network</Dialog.Title>
                <p className="hint">
                  Use the 2.4 GHz band. The pedal can take a moment to appear after joining.
                </p>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Close Wi-Fi network dialog"
                  disabled={applying}
                >
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>
            <div className="dialog-body">
              <label className="field-label" htmlFor="wifi-ssid">
                Network name
              </label>
              <input
                id="wifi-ssid"
                className="input"
                autoFocus
                value={ssid}
                onChange={(event) => setSsid(event.target.value)}
                disabled={applying}
              />
              <label className="field-label" htmlFor="wifi-password">
                Password
              </label>
              <div className="settings-inline">
                <input
                  id="wifi-password"
                  className="input"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  placeholder={
                    status?.password_set
                      ? 'Leave blank to keep the current password'
                      : 'Empty for an open network'
                  }
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={applying || clearPassword}
                />
                <button
                  type="button"
                  className="btn btn--sm"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((value) => !value)}
                  disabled={applying || clearPassword}
                >
                  {showPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              </div>
              {status?.password_set && (
                <label className="settings-check" htmlFor="wifi-clear-password">
                  <input
                    id="wifi-clear-password"
                    type="checkbox"
                    checked={clearPassword}
                    onChange={(event) => setClearPassword(event.target.checked)}
                    disabled={applying}
                  />
                  Clear password and use an open network
                </label>
              )}
              {password && !clearPassword && (
                <>
                  <label className="field-label" htmlFor="wifi-password-confirm">
                    Repeat password
                  </label>
                  <input
                    id="wifi-password-confirm"
                    className="input"
                    type={showPassword ? 'text' : 'password'}
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                    disabled={applying}
                  />
                </>
              )}
              {formError && (
                <p className="settings-note" role="alert">
                  {formError}
                </p>
              )}
            </div>
            <div className="dialog-foot">
              <Dialog.Close asChild>
                <button type="button" className="btn" disabled={applying}>
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="btn btn--primary"
                disabled={applying}
                onClick={() => void apply()}
              >
                {applying ? 'Saving…' : 'Apply'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
};
