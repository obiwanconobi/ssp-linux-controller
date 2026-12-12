// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INITIAL_LISTS } from '../../data/demoDevice';
import type { Tone3000Download, Tone3000Tone } from '../../data/tone3000';
import type { Tone3000FlowEvent } from '../../ipc/client';
import { clearTone3000Cache } from '../../lib/tone3000Cache';

const liveTone: Tone3000Tone = {
  id: 'live-1',
  rank: 1,
  title: 'Amber Live',
  creator: 'Live Creator',
  creatorHandle: '@live',
  gear: 'amp-cab',
  format: 'nam',
  architecture: 'A2',
  description: 'A live TONE3000 tone.',
  toneUrl: 'https://www.tone3000.com/tones/live-1',
  imageUrl: 'https://assets.tone3000.com/tones/live-1.jpg',
  creatorAvatarUrl: 'https://assets.tone3000.com/avatars/live.png',
  license: 'T3K',
  models: [],
  modelsCount: 2,
  sizeBytes: 294425,
  addedAt: '2026-12-05T00:00:00Z',
  palette: 'orange',
};

const status = {
  configured: true,
  connected: true,
  account: '@live',
  message: null,
};
let statusValue = status;

const list = vi.fn(async () => [liveTone]);
const listDownloads = vi.fn(async () => [] as Tone3000Download[]);
const deleteDownload = vi.fn(async () => true);
const beginSelect = vi.fn(async () => undefined);
const cancelFlow = vi.fn(async () => undefined);
const takeFlow = vi.fn(async () => null as Tone3000FlowEvent | null);
const reconnect = vi.fn(async () => statusValue);
const downloadSettings = vi.fn(async () => ({
  downloadsDir: '/home/test/StompStation/tone3000',
  defaultDownloadsDir: '/home/test/.local/share/StompStation/tone3000',
}));
const setDownloadsDir = vi.fn(async (directory: string) => ({
  downloadsDir: directory,
  defaultDownloadsDir: '/home/test/.local/share/StompStation/tone3000',
}));
const getTone = vi.fn(async () => ({
  ...liveTone,
  models: [
    {
      id: 'model-1',
      name: 'Amber Live · Standard',
      format: 'nam' as const,
      architecture: 'A2' as const,
      sizeBytes: 294425,
    },
  ],
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => undefined),
}));

vi.mock('../../ipc/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ipc/client')>();
  return {
    ...actual,
    isTauriRuntime: () => true,
    tauriClient: {
      ...actual.tauriClient,
      tone3000Status: vi.fn(async () => statusValue),
      tone3000Reconnect: reconnect,
      tone3000DownloadSettings: downloadSettings,
      tone3000SetDownloadsDir: setDownloadsDir,
      tone3000List: list,
      tone3000ListDownloads: listDownloads,
      tone3000DeleteDownload: deleteDownload,
      tone3000GetTone: getTone,
      tone3000BeginSelect: beginSelect,
      tone3000CancelFlow: cancelFlow,
      tone3000TakeFlow: takeFlow,
    },
  };
});

const { Tone3000View } = await import('./Tone3000View');
const { useAppStore } = await import('../../stores/useAppStore');

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

describe('Tone3000View live client', () => {
  beforeEach(() => {
    statusValue = status;
    clearTone3000Cache();
    list.mockClear();
    listDownloads.mockClear();
    deleteDownload.mockClear();
    getTone.mockClear();
    beginSelect.mockClear();
    cancelFlow.mockClear();
    takeFlow.mockClear();
    reconnect.mockClear();
    downloadSettings.mockClear();
    setDownloadsDir.mockClear();
    takeFlow.mockResolvedValue(null);
    reconnect.mockImplementation(async () => statusValue);
    useAppStore.setState({
      lists: INITIAL_LISTS.map((item) => ({
        ...item,
        slots: item.slots.map((slot) => ({ ...slot })),
      })),
      uploads: [],
      connection: {
        ...useAppStore.getState().connection,
        mode: 'demo',
        connected: true,
      },
    });
  });

  it('loads the live trending list after the status check', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    expect(container.textContent).toContain('Amber Live');
    expect(container.textContent).toContain('Connected');
    expect(container.querySelector('img.tone3000-card__image')?.getAttribute('src')).toBe(
      'https://assets.tone3000.com/tones/live-1.jpg',
    );
    expect(list).toHaveBeenCalledWith('trending');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('shows a loading indicator and Connected session while the native list loads', async () => {
    let resolveList!: (tones: Tone3000Tone[]) => void;
    list.mockImplementationOnce(
      () =>
        new Promise<Tone3000Tone[]>((resolve) => {
          resolveList = resolve;
        }),
    );

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    expect(container.textContent).toContain('Loading tones…');
    expect(container.textContent).toContain('Connected');
    expect(container.textContent).not.toContain('Disconnected');

    await act(async () => {
      resolveList([liveTone]);
    });
    await flush();

    expect(container.textContent).toContain('Amber Live');
    expect(container.textContent).not.toContain('Loading tones…');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('shows the download count before the downloads tab is opened', async () => {
    listDownloads.mockResolvedValueOnce([
      {
        id: 'download-1',
        toneId: 'live-1',
        modelId: 'model-1',
        toneTitle: 'Amber Live',
        modelName: 'Amber Live · Standard',
        creatorHandle: '@live',
        format: 'nam',
        target: null,
        slot: null,
        downloadedAt: '2026-12-05T00:00:00Z',
      },
    ]);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    expect(listDownloads).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('My downloads · 1');
    expect(container.textContent).toContain('1 models');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('shows the connected account without a placeholder avatar', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    const session = container.querySelector('.tone3000-session');
    expect(session?.textContent).toContain('@live');
    expect(session?.querySelector('.tone3000-avatar')).toBeNull();

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('reuses the initial catalog cache on remount', async () => {
    const firstContainer = document.createElement('div');
    document.body.append(firstContainer);
    const firstRoot = createRoot(firstContainer);
    await act(async () => firstRoot.render(<Tone3000View />));
    await flush();
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => firstRoot.unmount());
    firstContainer.remove();

    const secondContainer = document.createElement('div');
    document.body.append(secondContainer);
    const secondRoot = createRoot(secondContainer);
    await act(async () => secondRoot.render(<Tone3000View />));
    await flush();
    expect(list).toHaveBeenCalledTimes(1);
    expect(secondContainer.textContent).toContain('Amber Live');

    await act(async () => secondRoot.unmount());
    secondContainer.remove();
    document.body.innerHTML = '';
  });

  it('shows the connect panel when the session is not authenticated', async () => {
    statusValue = { ...status, connected: false };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    expect(container.textContent).toContain('Connect TONE3000');
    const connect = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Continue to browser'),
    );
    await act(async () => {
      connect?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(beginSelect).toHaveBeenCalledWith(null, null, null);

    beginSelect.mockClear();
    const browse = [...container.querySelectorAll('button')]
      .filter((button) => button.textContent?.includes('Browse full catalog'))
      .at(-1);
    await act(async () => {
      browse?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(beginSelect).toHaveBeenCalledWith(null, null, 'select_tone');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('refreshes the session when Android resumes the app', async () => {
    statusValue = { ...status, connected: false };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    const connect = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Continue to browser'),
    );
    await act(async () => {
      connect?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    // The browser finished sign-in while the WebView was paused, so the
    // completion event was missed. The native resume bridge must re-sync.
    statusValue = status;
    await act(async () => {
      window.dispatchEvent(new Event('stomp:app-resume'));
    });
    await flush();

    expect(container.textContent).toContain('Connected');
    expect(container.textContent).toContain('@live');
    expect(container.textContent).not.toContain('Continue to browser');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('retries opening the selected tone while the network recovers', async () => {
    takeFlow.mockResolvedValueOnce({
      status: 'complete',
      toneId: 'live-1',
      message: null,
    });
    getTone.mockRejectedValueOnce({
      message: 'temporary network failure',
      retryable: true,
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));

    await vi.waitFor(() => expect(getTone).toHaveBeenCalledTimes(2), { timeout: 2_500 });
    await flush();
    expect(container.textContent).toContain('Amber Live · Standard');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('reads a saved tone on resume even when the view was remounted', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    // The view mounted while Chrome was open. The callback arrived after that,
    // so the local pending flag is gone; resume must still read Rust's copy.
    takeFlow.mockResolvedValueOnce({
      status: 'complete',
      toneId: 'live-1',
      message: null,
    });
    await act(async () => {
      window.dispatchEvent(new Event('stomp:app-resume'));
    });
    await flush();
    await flush();

    expect(getTone).toHaveBeenCalledWith('live-1');
    expect(container.textContent).toContain('Amber Live · Standard');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('opens the saved tone when the view mounts after a WebView reload', async () => {
    takeFlow.mockResolvedValueOnce({
      status: 'complete',
      toneId: 'live-1',
      message: null,
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();
    await flush();

    expect(getTone).toHaveBeenCalledWith('live-1');
    expect(container.textContent).toContain('Amber Live · Standard');
    expect(container.textContent).toContain('Back to TONE3000');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('opens the selected tone when Android resumes after a missed catalog callback', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    const browse = [...container.querySelectorAll('button')]
      .filter((button) => button.textContent?.includes('Browse full catalog'))
      .at(-1);
    await act(async () => {
      browse?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    expect(beginSelect).toHaveBeenCalledWith(null, null, 'select_tone');

    // The browser delivered the callback while the WebView was paused, so the
    // event was lost. Rust keeps the last flow result for the resume bridge.
    takeFlow.mockResolvedValueOnce({
      status: 'complete',
      toneId: 'live-1',
      message: null,
    });
    await act(async () => {
      window.dispatchEvent(new Event('stomp:app-resume'));
    });
    await flush();
    await flush();

    expect(getTone).toHaveBeenCalledWith('live-1');
    expect(container.textContent).toContain('Amber Live · Standard');
    expect(container.textContent).toContain('Back to TONE3000');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('clears the browser-open chip when it is clicked', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    const browse = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Browse full catalog'),
    );
    await act(async () => {
      browse?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    const chip = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Browser open'),
    );
    expect(chip).toBeTruthy();

    await act(async () => {
      chip?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(cancelFlow).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain('Browser open');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('checks for a saved catalog result when the app regains focus', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    const browse = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Browse full catalog'),
    );
    await act(async () => {
      browse?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    expect(container.textContent).toContain('Browser open');

    takeFlow.mockResolvedValueOnce({
      status: 'complete',
      toneId: 'live-1',
      message: null,
    });
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await flush();
    await flush();

    expect(cancelFlow).not.toHaveBeenCalled();
    expect(takeFlow).toHaveBeenCalled();
    expect(getTone).toHaveBeenCalledWith('live-1');
    expect(container.textContent).not.toContain('Browser open');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('fetches model details from the live API before opening the slot picker', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    const card = [...container.querySelectorAll('.tone3000-card')].find((item) =>
      item.textContent?.includes('Amber Live'),
    );
    const view = card
      ? [...card.querySelectorAll('button')].find((button) => button.textContent?.includes('View'))
      : undefined;
    await act(async () => {
      view?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(getTone).toHaveBeenCalledWith('live-1');
    expect(container.textContent).toContain('Amber Live · Standard');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('starts the download flow from a live list card', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    const card = [...container.querySelectorAll('.tone3000-card')].find((item) =>
      item.textContent?.includes('Amber Live'),
    );
    const download = card
      ? [...card.querySelectorAll('button')].find((button) =>
          button.textContent?.includes('Download'),
        )
      : undefined;
    await act(async () => {
      download?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(getTone).toHaveBeenCalledWith('live-1');
    expect(document.body.textContent).toContain('Download NAM capture');
    expect(document.body.textContent).toContain('Amp models');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('loads the created tones list from My T3K tones', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    const tab = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('My T3K tones'),
    );
    await act(async () => {
      tab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(list).toHaveBeenLastCalledWith('created');
    expect(container.textContent).toContain('Amber Live');
    expect(container.textContent).toContain('uploaded by you');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('reconnects the account from the session card', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    const button = [...container.querySelectorAll('button')].find(
      (item) => item.textContent === 'Reconnect',
    );
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('@live');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('deletes a downloaded tone after inline confirmation', async () => {
    const download: Tone3000Download = {
      id: 'download-1',
      toneId: 'live-1',
      modelId: 'model-1',
      toneTitle: 'Amber Live',
      modelName: 'Amber Live · Standard',
      creatorHandle: '@live',
      format: 'nam',
      target: null,
      slot: null,
      downloadedAt: '2026-12-05T00:00:00Z',
    };
    listDownloads.mockResolvedValueOnce([download]);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Tone3000View />));
    await flush();

    const tab = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('My downloads'),
    );
    await act(async () => {
      tab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const remove = container.querySelector(
      'button[aria-label="Delete Amber Live · Standard"]',
    );
    await act(async () => {
      remove?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const confirm = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Delete',
    );
    await act(async () => {
      confirm?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(deleteDownload).toHaveBeenCalledWith('download-1');
    expect(container.textContent).not.toContain('Amber Live · Standard');

    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });
});
