// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { WifiStatus } from '../../ipc/client';
import { useAppStore } from '../../stores/useAppStore';

import type { WifiClient } from './WifiSettings';
import { WifiSettingsCard } from './WifiSettings';

const connected = (address = 'serial:/dev/ttyACM0', transport = 'USB · Pedal') => {
  const current = useAppStore.getState().connection;
  useAppStore.setState({
    connection: {
      ...current,
      mode: 'device',
      connected: true,
      connecting: false,
      transport,
      address,
      requiresPassword: false,
      authenticated: true,
    },
  });
};

const status: WifiStatus = {
  available: true,
  ssid: 'Conner\'s "5G" \\ café',
  password_set: true,
  state: 'CONNECTED',
};

const fakeClient = (initial: WifiStatus = status): WifiClient & {
  getWifiStatus: ReturnType<typeof vi.fn>;
  setWifiCredentials: ReturnType<typeof vi.fn>;
} => ({
  getWifiStatus: vi.fn(async () => initial),
  setWifiCredentials: vi.fn(async () => initial),
});

const click = async (element: Element | null | undefined) => {
  await act(async () => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

const type = async (input: HTMLInputElement | null, value: string) => {
  if (!input) throw new Error('input not found');
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const check = async (input: HTMLInputElement | null) => {
  if (!input) throw new Error('checkbox not found');
  await act(async () => {
    input.click();
  });
};

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const renderCard = async (client: WifiClient) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<WifiSettingsCard client={client} />));
  await flush();
  return { container, root };
};

const openDialog = async (container: HTMLElement) => {
  const change = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Change network'),
  );
  await click(change);
};

describe('WifiSettingsCard', () => {
  beforeEach(() => {
    connected();
    useAppStore.setState({ pending: [] });
  });

  it('shows the current network and state without exposing the password', async () => {
    const client = fakeClient();
    const { container, root } = await renderCard(client);

    expect(container.textContent).toContain('Conner\'s "5G" \\ café');
    expect(container.textContent).toContain('Connected');
    expect(container.textContent).toContain('Password set');
    expect(container.querySelector('#wifi-password')).toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });

  it('applies a free-text SSID and a new password exactly as entered', async () => {
    const client = fakeClient();
    const { container, root } = await renderCard(client);
    await openDialog(container);

    await type(document.querySelector<HTMLInputElement>('#wifi-ssid'), 'Radio Café + 5G');
    await type(document.querySelector<HTMLInputElement>('#wifi-password'), "p@ss'w0rd #1");
    await type(
      document.querySelector<HTMLInputElement>('#wifi-password-confirm'),
      "p@ss'w0rd #1",
    );

    const apply = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Apply',
    );
    await click(apply);

    expect(client.setWifiCredentials).toHaveBeenCalledWith("Radio Café + 5G", "p@ss'w0rd #1");
    expect(useAppStore.getState().toast?.message).toContain('Wi-Fi settings saved');

    await act(async () => root.unmount());
    container.remove();
  });

  it('keeps the stored password when the password field is left blank', async () => {
    const client = fakeClient();
    const { container, root } = await renderCard(client);
    await openDialog(container);

    await type(document.querySelector<HTMLInputElement>('#wifi-ssid'), 'New Network');
    const apply = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Apply',
    );
    await click(apply);

    expect(client.setWifiCredentials).toHaveBeenCalledWith('New Network', null);

    await act(async () => root.unmount());
    container.remove();
  });

  it('clears a stored password when the open-network option is selected', async () => {
    const client = fakeClient();
    const { container, root } = await renderCard(client);
    await openDialog(container);

    const clear = document.querySelector<HTMLInputElement>('#wifi-clear-password');
    expect(clear).toBeTruthy();
    await check(clear);

    // A stale password typed before toggling the option must not win.
    await type(document.querySelector<HTMLInputElement>('#wifi-password'), 'unused-pass');
    const apply = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Apply',
    );
    await click(apply);

    expect(client.setWifiCredentials).toHaveBeenCalledWith(status.ssid, '');

    await act(async () => root.unmount());
    container.remove();
  });

  it('sends an empty password for an open network when none is stored', async () => {
    const client = fakeClient({
      available: true,
      ssid: 'Cafe Guest',
      password_set: false,
      state: 'DISCONNECTED',
    });
    const { container, root } = await renderCard(client);
    await openDialog(container);

    await type(document.querySelector<HTMLInputElement>('#wifi-ssid'), 'Cafe Guest');
    const apply = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Apply',
    );
    await click(apply);

    expect(client.setWifiCredentials).toHaveBeenCalledWith('Cafe Guest', '');

    await act(async () => root.unmount());
    container.remove();
  });

  it('rejects a password confirmation mismatch before calling the pedal', async () => {
    const client = fakeClient();
    const { container, root } = await renderCard(client);
    await openDialog(container);

    await type(document.querySelector<HTMLInputElement>('#wifi-password'), 'password1');
    await type(document.querySelector<HTMLInputElement>('#wifi-password-confirm'), 'password2');
    const apply = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Apply',
    );
    await click(apply);

    expect(document.body.textContent).toContain('The two passwords differ');
    expect(client.setWifiCredentials).not.toHaveBeenCalled();

    await act(async () => root.unmount());
    container.remove();
  });

  it('rejects an SSID longer than 32 UTF-8 bytes before calling the pedal', async () => {
    const client = fakeClient();
    const { container, root } = await renderCard(client);
    await openDialog(container);

    await type(document.querySelector<HTMLInputElement>('#wifi-ssid'), 'é'.repeat(17));
    const apply = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Apply',
    );
    await click(apply);

    expect(document.body.textContent).toContain('at most 32 UTF-8 bytes');
    expect(client.setWifiCredentials).not.toHaveBeenCalled();

    await act(async () => root.unmount());
    container.remove();
  });

  it('refuses to edit over Wi-Fi so applying cannot cut the current session', async () => {
    connected('tcp:192.168.1.97:8080', 'Wi-Fi');
    const client = fakeClient();
    const { container, root } = await renderCard(client);

    expect(container.textContent).toContain('Connect over USB or Bluetooth');
    const change = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Change network'),
    );
    expect(change?.hasAttribute('disabled')).toBe(true);

    await act(async () => root.unmount());
    container.remove();
  });

  it('reports firmware that does not expose Wi-Fi nodes', async () => {
    const client = fakeClient({
      available: false,
      ssid: '',
      password_set: false,
      state: 'UNKNOWN',
    });
    const { container, root } = await renderCard(client);

    expect(container.textContent).toContain('does not expose Wi-Fi settings');
    expect(
      [...container.querySelectorAll('button')].some((button) =>
        button.textContent?.includes('Change network'),
      ),
    ).toBe(false);

    await act(async () => root.unmount());
    container.remove();
  });
});
