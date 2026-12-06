// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const latestRelease = {
  tag: 'v9.9.9',
  version: '9.9.9',
  name: 'StompStation v9.9.9',
  url: 'https://github.com/obiwanconobi/ssp-linux-controller/releases/tag/v9.9.9',
  publishedAt: '2026-12-01T10:00:00Z',
};

vi.mock('../../lib/updates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/updates')>();
  return {
    ...actual,
    fetchLatestRelease: vi.fn(async () => latestRelease),
  };
});

const { SettingsView } = await import('./SettingsView');
const { useAppStore } = await import('../../stores/useAppStore');

const click = async (element: Element | undefined) => {
  await act(async () => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

describe('SettingsView updates card', () => {
  beforeEach(() => {
    useAppStore.setState({ appVersion: '0.6.1' });
  });

  const renderAbout = async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<SettingsView />));

    const about = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('About'),
    );
    await click(about);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return { container, root };
  };

  it('announces a newer published release when About opens', async () => {
    const { container, root } = await renderAbout();

    expect(container.textContent).toContain('Update available');
    expect(container.textContent).toContain('v9.9.9 is available');
    expect(container.textContent).toContain('Installedv0.6.1');
    expect(container.textContent).toContain('Latest releasev9.9.9');

    await act(async () => root.unmount());
    container.remove();
  });

  it('opens the issue tracker from the Report Bug button', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { container, root } = await renderAbout();

    const report = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Report Bug'),
    );
    expect(report).toBeTruthy();
    await click(report);

    expect(open).toHaveBeenCalledWith(
      'https://github.com/obiwanconobi/ssp-linux-controller/issues',
      '_blank',
      'noopener,noreferrer',
    );

    open.mockRestore();
    await act(async () => root.unmount());
    container.remove();
  });

  it('keeps Report Bug visible when the update check fails', async () => {
    const { fetchLatestRelease } = await import('../../lib/updates');
    vi.mocked(fetchLatestRelease).mockRejectedValueOnce(new Error('offline'));
    const { container, root } = await renderAbout();

    expect(container.textContent).toContain('Check failed');
    expect(container.textContent).toContain('Report Bug');

    await act(async () => root.unmount());
    container.remove();
  });
});

describe('SettingsView connection transport default', () => {
  const renderConnection = async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<SettingsView />));
    return { container, root };
  };

  const pressedTransport = (container: HTMLElement) =>
    [...container.querySelectorAll('.settings-transport button')]
      .filter((button) => button.getAttribute('aria-pressed') === 'true')
      .map((button) => button.textContent ?? '')
      .join(' ');

  it('selects the transport currently in use', async () => {
    const current = useAppStore.getState().connection;
    useAppStore.setState({
      connection: {
        ...current,
        mode: 'device',
        connected: true,
        transport: 'BLE · Pedal',
        address: 'ble:AA:BB:CC:DD:EE:FF',
      },
    });
    const { container, root } = await renderConnection();

    expect(pressedTransport(container)).toContain('Bluetooth');

    await act(async () => root.unmount());
    container.remove();
  });

  it('shows the Wi-Fi network card in Connection', async () => {
    const { container, root } = await renderConnection();

    expect(
      [...container.querySelectorAll('.settings-card h2')].some(
        (heading) => heading.textContent === 'Wi-Fi network',
      ),
    ).toBe(true);

    await act(async () => root.unmount());
    container.remove();
  });

  it('shows the first transport when there is no connection', async () => {
    const current = useAppStore.getState().connection;
    useAppStore.setState({
      connection: {
        ...current,
        mode: 'device',
        connected: false,
        transport: 'Not connected',
        address: '',
      },
    });
    const { container, root } = await renderConnection();

    expect(pressedTransport(container)).toContain('USB');

    await act(async () => root.unmount());
    container.remove();
  });
});
