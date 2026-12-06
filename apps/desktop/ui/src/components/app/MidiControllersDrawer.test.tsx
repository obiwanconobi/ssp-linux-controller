// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MidiControllersDrawer } from './MidiControllersDrawer';
import { useAppStore } from '../../stores/useAppStore';
import { cloneMidi, DEMO_MIDI } from '../../data/midi';
import type { MidiLink, MidiTarget } from '../../types';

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

const PRESET_CTL1 = 'root\\app\\output\\pst\\ctl1';
const PRESET_CTL2 = 'root\\app\\output\\pst\\ctl2';
const PRESET_PREFIX = 'root\\app\\output\\pst';
const GLOBAL_PREFIX = 'root\\settings\\misc';

const bodyText = (): string => document.body.textContent ?? '';

const cardsByPrefix = (prefix: string): Element[] =>
  Array.from(document.body.querySelectorAll('[data-controller-path]')).filter((el) =>
    el.getAttribute('data-controller-path')?.startsWith(prefix),
  );

const card = (path: string): Element | null =>
  Array.from(document.body.querySelectorAll('[data-controller-path]')).find(
    (el) => el.getAttribute('data-controller-path') === path,
  ) ?? null;

const buttonByText = (text: string): HTMLButtonElement | null =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (button) => button.textContent?.trim() === text,
  ) ?? null;

const click = async (el: Element): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

// Set a controlled range input's value through the native setter and fire the
// `input` event React listens to, so onChange runs exactly as a drag tick would.
const fireRange = (input: HTMLInputElement, value: number): void => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, String(value));
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

const pickerItem = (path: string): Element | null =>
  Array.from(document.body.querySelectorAll('[data-target-path]')).find(
    (el) => el.getAttribute('data-target-path') === path,
  ) ?? null;

const demoTarget = (path: string, block: string, label: string): MidiTarget => ({
  path,
  block,
  label,
  kind: 'float',
  unit: '',
  min: 0,
  max: 10,
  active: true,
  linkable: true,
});

const activeLink = (slot: number, path: string): MidiLink => ({
  slot,
  path,
  target: demoTarget(path, 'Drive', 'Gain'),
  min: 0,
  max: 100,
  state: 'active',
  detail: null,
});

const cleanupFns: Array<() => void> = [];

function renderDrawer() {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanupFns.push(() => root.unmount());
  return { container, root };
}

describe('MidiControllersDrawer', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true);
    useAppStore.setState({
      midi: cloneMidi(DEMO_MIDI),
      midiControllersOpen: true,
      midiScope: undefined,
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

  it('shows three preset controllers and three global controllers', async () => {
    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    expect(cardsByPrefix(PRESET_PREFIX).length).toBe(3);

    await click(buttonByText('Global')!);
    expect(cardsByPrefix(GLOBAL_PREFIX).length).toBe(3);
  });

  it('hides the address stepper and LEARN for a Ctrl source', async () => {
    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    const ctl2 = card(PRESET_CTL2);
    expect(ctl2).toBeTruthy();
    expect(ctl2!.querySelector('input[type="number"]')).toBeNull();
    const learnButton = Array.from(ctl2!.querySelectorAll('button')).find((button) =>
      /learn/i.test(button.textContent ?? ''),
    );
    expect(learnButton).toBeUndefined();
  });

  it('disables Add link on a full controller', async () => {
    const midi = cloneMidi(DEMO_MIDI);
    const ctl1 = midi.controllers.find((controller) => controller.path === PRESET_CTL1)!;
    ctl1.links = [
      activeLink(1, 'root\\app\\drive\\gain'),
      activeLink(2, 'root\\app\\amp\\gain'),
      activeLink(3, 'root\\app\\delay\\mix'),
    ];
    useAppStore.setState({ midi });

    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    const ctl1Card = card(PRESET_CTL1);
    const addLink = Array.from(ctl1Card!.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Add link'),
    ) as HTMLButtonElement | undefined;
    expect(addLink).toBeTruthy();
    expect(addLink!.disabled).toBe(true);
  });

  it('shows "Not in this preset" for an inactive link, not "Missing"', async () => {
    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    await click(buttonByText('Global')!);
    expect(bodyText()).toContain('Not in this preset');
    expect(bodyText()).not.toContain('Missing:');
  });

  it('removing a link writes an empty target for that slot', async () => {
    const setControllerLink = vi.fn();
    useAppStore.setState({ setControllerLink });

    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    const ctl1Card = card(PRESET_CTL1);
    const remove = ctl1Card!.querySelector<HTMLButtonElement>('button[aria-label^="Remove"]');
    expect(remove).toBeTruthy();
    await click(remove!);

    expect(setControllerLink).toHaveBeenCalledWith(PRESET_CTL1, 1, null);
  });

  it('stops learn when closing the drawer', async () => {
    const midi = cloneMidi(DEMO_MIDI);
    midi.controllers.find((controller) => controller.path === PRESET_CTL1)!.learn = true;
    useAppStore.setState({ midi });
    const setControllerLearn = vi.fn();
    useAppStore.setState({ setControllerLearn });

    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    const close = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Close controllers"]',
    );
    expect(close).toBeTruthy();
    await click(close!);

    expect(setControllerLearn).toHaveBeenCalledWith(PRESET_CTL1, false);
  });

  it('stops learn when switching scope tabs', async () => {
    const midi = cloneMidi(DEMO_MIDI);
    midi.controllers.find((controller) => controller.path === PRESET_CTL1)!.learn = true;
    useAppStore.setState({ midi });
    const setControllerLearn = vi.fn();
    useAppStore.setState({ setControllerLearn });

    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    await click(buttonByText('Global')!);

    expect(setControllerLearn).toHaveBeenCalledWith(PRESET_CTL1, false);
  });

  it('shows an empty state when no controllers are exposed', async () => {
    const midi = cloneMidi(DEMO_MIDI);
    midi.controllers = [];
    useAppStore.setState({ midi });

    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    expect(bodyText()).toContain('This firmware does not expose assignable controllers.');
    expect(
      document.body.querySelector('button[aria-label="Close controllers"]'),
    ).toBeTruthy();
  });

  it('commits range changes on release, not on every input', async () => {
    const setControllerRange = vi.fn();
    useAppStore.setState({ setControllerRange });

    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    const minInput = card(PRESET_CTL1)!.querySelector<HTMLInputElement>(
      'input[aria-label$="minimum"]',
    );
    expect(minInput).toBeTruthy();

    await act(async () => {
      fireRange(minInput!, 30);
      fireRange(minInput!, 40);
    });
    expect(setControllerRange).not.toHaveBeenCalled();
    expect(minInput!.value).toBe('40');

    await act(async () => {
      minInput!.dispatchEvent(new Event('pointerup', { bubbles: true }));
    });
    expect(setControllerRange).toHaveBeenCalledTimes(1);
    expect(setControllerRange).toHaveBeenCalledWith(PRESET_CTL1, 1, 40, 100);
  });

  it('commits range changes on keyboard release', async () => {
    const setControllerRange = vi.fn();
    useAppStore.setState({ setControllerRange });

    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    const maxInput = card(PRESET_CTL1)!.querySelector<HTMLInputElement>(
      'input[aria-label$="maximum"]',
    );
    expect(maxInput).toBeTruthy();

    await act(async () => {
      fireRange(maxInput!, 80);
    });
    expect(setControllerRange).not.toHaveBeenCalled();

    await act(async () => {
      maxInput!.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }));
    });
    expect(setControllerRange).toHaveBeenCalledTimes(1);
    expect(setControllerRange).toHaveBeenCalledWith(PRESET_CTL1, 1, 0, 80);
  });

  it('Escape closes the picker, not the drawer, and returns focus', async () => {
    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    const ctl1Card = card(PRESET_CTL1)!;
    const addLink = Array.from(ctl1Card.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Add link'),
    ) as HTMLButtonElement;
    expect(addLink).toBeTruthy();

    addLink.focus();
    await click(addLink);
    expect(document.body.querySelector('.midi-picker-dialog')).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    // Radix FocusScope restores focus in a setTimeout(0); let it drain first.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(document.body.querySelector('.midi-picker-dialog')).toBeNull();
    expect(document.body.querySelector('.midi-drawer')).toBeTruthy();
    expect(document.activeElement).toBe(addLink);
  });

  it('selecting a target writes the first empty slot', async () => {
    const setControllerLink = vi.fn();
    useAppStore.setState({ setControllerLink });

    const { root } = renderDrawer();
    await act(async () => root.render(<MidiControllersDrawer />));

    const ctl1Card = card(PRESET_CTL1)!;
    const addLink = Array.from(ctl1Card.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Add link'),
    ) as HTMLButtonElement;
    expect(addLink).toBeTruthy();
    await click(addLink);

    const target = pickerItem('root\\app\\drive\\level');
    expect(target).toBeTruthy();
    await click(target!);

    expect(setControllerLink).toHaveBeenCalledWith(PRESET_CTL1, 2, 'root\\app\\drive\\level');
  });
});
