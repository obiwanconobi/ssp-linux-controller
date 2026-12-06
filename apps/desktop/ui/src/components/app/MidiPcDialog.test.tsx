// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MidiPcDialog } from './MidiPcDialog';
import { useAppStore } from '../../stores/useAppStore';
import { cloneMidi, DEMO_MIDI } from '../../data/midi';
import type { RustSnapshot } from '../../ipc/client';

// Radix Dialog portals into document.body and relies on a few browser APIs that
// jsdom does not provide by default. Shim only the missing pieces.
const noop = () => undefined;
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: noop,
    removeListener: noop,
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = noop as unknown as () => void;
}

const SNAPSHOT = {} as RustSnapshot;

const bodyText = (): string => document.body.textContent ?? '';

const cell = (pc: number): HTMLButtonElement | null =>
  document.body.querySelector<HTMLButtonElement>(`[data-pc="${pc}"]`);

const cells = (): HTMLButtonElement[] =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>('[data-pc]'));

const buttonByText = (text: string): HTMLButtonElement | null =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (button) => button.textContent?.trim() === text,
  ) ?? null;

const click = async (el: Element | null): Promise<void> => {
  expect(el).toBeTruthy();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

/** Drain microtasks and a macrotask so async apply/seed effects settle. */
const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const cleanupFns: Array<() => void> = [];

function renderDialog() {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanupFns.push(() => root.unmount());
  void root.render(<MidiPcDialog />);
  return { container, root };
}

const DETERMINISTIC_NAMES = Array.from(
  { length: 60 },
  (_, index) => (index < 52 ? `Preset ${index}` : ''),
);

describe('MidiPcDialog', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true);
    useAppStore.setState({
      midi: cloneMidi(DEMO_MIDI),
      preset: { ...useAppStore.getState().preset, names: DETERMINISTIC_NAMES },
      midiPcOpen: true,
    });
  });

  afterEach(() => {
    for (const cleanup of cleanupFns) {
      try {
        cleanup();
      } catch {
        /* unmount already happened */
      }
    }
    cleanupFns.length = 0;
    document.body.innerHTML = '';
  });

  it('renders 60 cells with labelled banks', async () => {
    renderDialog();
    await flush();

    expect(cells().length).toBe(60);
    expect(cell(0)?.getAttribute('aria-label')).toContain('PC 0');
    expect(cell(0)?.getAttribute('aria-label')).toContain('01A');
    expect(cell(59)?.getAttribute('aria-label')).toContain('PC 59');
    expect(cell(59)?.getAttribute('aria-label')).toContain('20C');
  });

  it('changing a cell creates a draft and Apply sends one 60-entry array', async () => {
    const applyMidiPcMap = vi.fn().mockResolvedValue(null);
    useAppStore.setState({ applyMidiPcMap });
    renderDialog();
    await flush();

    await click(cell(0));
    await flush();
    await click(document.body.querySelector('[data-slot="5"]'));
    await flush();

    // The cell now shows the chosen preset; the draft is dirty.
    expect(cell(0)!.querySelector('.midi-pc__name')?.textContent).toBe('Preset 5');

    const applyButton = buttonByText('Apply map');
    expect(applyButton?.disabled).toBe(false);
    await click(applyButton);
    await flush();

    expect(applyMidiPcMap).toHaveBeenCalledTimes(1);
    const [entries, base] = applyMidiPcMap.mock.calls[0];
    expect(entries).toHaveLength(60);
    expect(entries[0]).toBe(5);
    expect(base).toHaveLength(60);
  });

  it('Reset to slot order fills 0..59', async () => {
    const midi = cloneMidi(DEMO_MIDI);
    midi.pcMap!.entries[0] = 5;
    useAppStore.setState({ midi });

    const applyMidiPcMap = vi.fn().mockResolvedValue(null);
    useAppStore.setState({ applyMidiPcMap });
    renderDialog();
    await flush();

    await click(buttonByText('Reset to slot order'));
    await flush();
    await click(buttonByText('Apply map'));
    await flush();

    expect(applyMidiPcMap).toHaveBeenCalledTimes(1);
    const [entries] = applyMidiPcMap.mock.calls[0];
    expect(entries).toEqual(Array.from({ length: 60 }, (_, index) => index));
  });

  it('a conflict shows Reload/Overwrite and does not clear the draft', async () => {
    const current = Array.from({ length: 60 }, (_, index) => (index === 0 ? 7 : index));
    const applyMidiPcMap = vi.fn().mockResolvedValue({
      status: 'conflict',
      current,
      snapshot: SNAPSHOT,
    });
    useAppStore.setState({ applyMidiPcMap });
    renderDialog();
    await flush();

    await click(cell(0));
    await flush();
    await click(document.body.querySelector('[data-slot="5"]'));
    await flush();
    await click(buttonByText('Apply map'));
    await flush();

    expect(bodyText()).toContain('The PC map changed on the pedal');
    expect(buttonByText('Reload from pedal')).toBeTruthy();
    expect(buttonByText('Overwrite')).toBeTruthy();

    // The local draft is preserved: the cell still shows the chosen preset.
    expect(cell(0)!.querySelector('.midi-pc__name')?.textContent).toBe('Preset 5');
  });

  it('a rejected apply keeps the draft and the dialog open', async () => {
    const applyMidiPcMap = vi.fn().mockRejectedValue(new Error('the write failed'));
    useAppStore.setState({ applyMidiPcMap });
    renderDialog();
    await flush();

    await click(cell(0));
    await flush();
    await click(document.body.querySelector('[data-slot="5"]'));
    await flush();
    await click(buttonByText('Apply map'));
    await flush();

    expect(applyMidiPcMap).toHaveBeenCalledTimes(1);
    // A failed write must not be treated like the demo-success `null` result.
    expect(cell(0)!.querySelector('.midi-pc__name')?.textContent).toBe('Preset 5');
    expect(buttonByText('Apply map')?.disabled).toBe(false);
    expect(useAppStore.getState().midiPcOpen).toBe(true);
    expect(bodyText()).not.toContain('The PC map changed on the pedal');
  });

  it('labels an empty preset slot as "Empty slot N"', async () => {
    renderDialog();
    await flush();

    // DETERMINISTIC_NAMES has empty entries from slot 52 onward; PC 52 maps to slot 52.
    expect(bodyText()).toContain('Empty slot 52');
    expect(cell(52)?.getAttribute('aria-label')).toContain('Empty slot 52');
  });

  it('a dirty close asks before discarding', async () => {
    renderDialog();
    await flush();

    await click(cell(0));
    await flush();
    await click(document.body.querySelector('[data-slot="5"]'));
    await flush();

    await click(document.body.querySelector('button[aria-label="Close program change map"]'));
    await flush();

    expect(bodyText()).toContain('Discard change to the PC map?');
    expect(useAppStore.getState().midiPcOpen).toBe(true);

    await click(buttonByText('Discard change'));
    await flush();
    expect(useAppStore.getState().midiPcOpen).toBe(false);
  });
});
