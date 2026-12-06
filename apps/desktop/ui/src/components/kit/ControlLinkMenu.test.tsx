// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneMidi, DEMO_MIDI } from '../../data/midi';
import { useAppStore } from '../../stores/useAppStore';
import type { Block, Control, MidiLink, MidiTarget } from '../../types';
import { ControlLinkBadge, ControlLinkMenu, resetGlobalLinkConfirmation } from './ControlLinkMenu';
import { Inspector } from './Inspector';

// Radix DropdownMenu portals into document.body and relies on a few browser
// APIs that jsdom does not provide by default. Shim only the missing pieces.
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
const PRESET_CTL3 = 'root\\app\\output\\pst\\ctl3';
const GLOBAL_CTL2 = 'root\\settings\\misc\\ctl4';
const GLOBAL_CTL3 = 'root\\settings\\misc\\ctl5';
const DRIVE_GAIN = 'root\\app\\drive\\gain';
const DRIVE_LEVEL = 'root\\app\\drive\\level';

const bodyText = (): string => document.body.textContent ?? '';

const controllerItem = (path: string): Element | null =>
  Array.from(document.body.querySelectorAll('[data-controller-path]')).find(
    (el) => el.getAttribute('data-controller-path') === path,
  ) ?? null;

const linkItem = (path: string, slot: number): Element | null =>
  Array.from(document.body.querySelectorAll('[data-link-path]')).find(
    (el) =>
      el.getAttribute('data-link-path') === path &&
      el.getAttribute('data-link-slot') === String(slot),
  ) ?? null;

const menuItemByText = (text: string): Element | null =>
  Array.from(document.body.querySelectorAll('.menu__item')).find((el) =>
    el.textContent?.includes(text),
  ) ?? null;

const click = async (el: Element): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

const pointerDown = async (el: Element): Promise<void> => {
  await act(async () => {
    const Ctor =
      (typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent) as typeof MouseEvent;
    el.dispatchEvent(new Ctor('pointerdown', { bubbles: true, button: 0, ctrlKey: false }));
  });
};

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

const activeLink = (slot: number, path: string, min = 0, max = 100): MidiLink => ({
  slot,
  path,
  target: demoTarget(path, 'Drive', 'Gain'),
  min,
  max,
  state: 'active',
  detail: null,
});

const emptyLink = (slot: number): MidiLink => ({
  slot,
  path: null,
  target: null,
  min: 0,
  max: 100,
  state: null,
  detail: null,
});

const control = (overrides: Partial<Control> = {}): Control => ({
  id: DRIVE_LEVEL,
  name: 'level',
  label: 'Level',
  kind: 'float',
  value: 5,
  min: 0,
  max: 10,
  ...overrides,
});

const block = (overrides: Partial<Block>): Block => ({
  id: 'drive',
  label: 'Drive',
  shortName: 'DRIVE',
  family: 'drive',
  on: true,
  fixed: false,
  link: 'series',
  model: 'Klone',
  footswitch: 1,
  controls: [],
  groups: [],
  ...overrides,
});

const cleanupFns: Array<() => void> = [];

const renderMenu = async (ctrl: Control) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanupFns.push(() => root.unmount());
  await act(async () => root.render(<ControlLinkMenu control={ctrl} />));
  const trigger = container.querySelector<HTMLButtonElement>('.control-link-menu');
  return { container, root, trigger };
};

const openMenu = async (ctrl: Control) => {
  const { container, root, trigger } = await renderMenu(ctrl);
  if (trigger) await pointerDown(trigger);
  return { container, root, trigger };
};

const renderBadge = async (ctrl: Control) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanupFns.push(() => root.unmount());
  await act(async () => root.render(<ControlLinkBadge control={ctrl} />));
  return { container, root };
};

const renderInspector = async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanupFns.push(() => root.unmount());
  await act(async () => root.render(<Inspector />));
  return { container, root };
};

describe('ControlLinkMenu', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true);
    resetGlobalLinkConfirmation();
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

  it('lists six controllers with scope labels and n/3 usage', async () => {
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI) });
    await openMenu(control({ id: DRIVE_LEVEL }));

    expect(document.body.querySelectorAll('[data-controller-path]').length).toBe(6);
    expect(bodyText()).toContain('Controller 1');
    expect(bodyText()).toContain('Global Controller 1');
    expect(bodyText()).toContain('1 / 3 links used');
    expect(bodyText()).toContain('Manage controllers');
  });

  it('disables a controller at 3/3 links', async () => {
    const midi = cloneMidi(DEMO_MIDI);
    const ctl1 = midi.controllers.find((c) => c.path === PRESET_CTL1)!;
    ctl1.links = [
      activeLink(1, DRIVE_GAIN),
      activeLink(2, 'root\\app\\amp\\gain'),
      activeLink(3, 'root\\app\\delay\\mix'),
    ];
    useAppStore.setState({ midi });
    await openMenu(control({ id: DRIVE_LEVEL }));

    const item = controllerItem(PRESET_CTL1);
    expect(item).toBeTruthy();
    expect(item!.getAttribute('aria-disabled')).toBe('true');
    expect(item!.textContent).toContain('full');
  });

  it('shows Remove for an existing active link and removes it', async () => {
    const setControllerLink = vi.fn();
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI), setControllerLink });
    await openMenu(control({ id: DRIVE_GAIN }));

    const item = linkItem(PRESET_CTL1, 1);
    expect(item).toBeTruthy();
    expect(item!.textContent).toContain('Remove');
    // The already-linked controller cannot be linked again in the "Link to" section.
    expect(controllerItem(PRESET_CTL1)!.getAttribute('aria-disabled')).toBe('true');

    await click(item!);
    expect(setControllerLink).toHaveBeenCalledWith(PRESET_CTL1, 1, null);
  });

  it('links to the first empty slot of the chosen controller', async () => {
    const setControllerLink = vi.fn();
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI), setControllerLink });
    await openMenu(control({ id: DRIVE_LEVEL }));

    const item = controllerItem(PRESET_CTL3);
    expect(item).toBeTruthy();
    await click(item!);

    expect(setControllerLink).toHaveBeenCalledWith(PRESET_CTL3, 1, DRIVE_LEVEL);
  });

  it('opens the controllers drawer from the Manage controllers item', async () => {
    const openMidiControllers = vi.fn();
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI), openMidiControllers });
    const { trigger } = await openMenu(control({ id: DRIVE_LEVEL }));

    const manage = Array.from(document.body.querySelectorAll('.menu__item')).find((el) =>
      el.textContent?.includes('Manage controllers'),
    );
    expect(manage).toBeTruthy();
    await click(manage!);

    // The menu item unmounts with the menu; focus must return to the stable
    // link-menu trigger instead.
    expect(openMidiControllers).toHaveBeenCalledWith(undefined, trigger);
  });

  it('recognizes an existing link by a short demo control id', async () => {
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI) });
    await openMenu(control({ id: 'drive.gain' }));

    // The already-linked controller is disabled in the "Link to" section, and
    // the active link shows a Remove action.
    expect(controllerItem(PRESET_CTL1)!.getAttribute('aria-disabled')).toBe('true');
    const remove = linkItem(PRESET_CTL1, 1);
    expect(remove).toBeTruthy();
    expect(remove!.textContent).toContain('Remove');
  });

  it('confirms the first global link once, then links subsequent globals directly', async () => {
    const setControllerLink = vi.fn();
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI), setControllerLink });

    // First global link requires confirmation and does not write yet.
    const first = await openMenu(control({ id: DRIVE_LEVEL }));
    await click(controllerItem(GLOBAL_CTL2)!);
    expect(bodyText()).toContain('Global links apply to every preset');
    expect(bodyText()).toContain('Link globally');
    expect(setControllerLink).not.toHaveBeenCalled();

    await click(menuItemByText('Link globally')!);
    expect(setControllerLink).toHaveBeenCalledWith(GLOBAL_CTL2, 1, DRIVE_LEVEL);
    await act(async () => first.root.unmount());

    // A later global link links immediately, with no warning.
    const second = await openMenu(control({ id: DRIVE_LEVEL }));
    await click(controllerItem(GLOBAL_CTL3)!);
    expect(bodyText()).not.toContain('Global links apply to every preset');
    expect(setControllerLink).toHaveBeenCalledWith(GLOBAL_CTL3, 1, DRIVE_LEVEL);
    await act(async () => second.root.unmount());
  });
});

describe('ControlLinkBadge', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true);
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

  it('renders C1 for a single preset active link', async () => {
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI) });
    const { container } = await renderBadge(control({ id: DRIVE_GAIN }));

    const badge = container.querySelector('.control-link-badge');
    expect(badge).toBeTruthy();
    expect(badge!.textContent).toBe('C1');
    expect(badge!.getAttribute('title')).toContain('Controller 1');
  });

  it('renders G2 for a single global active link', async () => {
    const midi = cloneMidi(DEMO_MIDI);
    const gctl2 = midi.controllers.find((c) => c.path === GLOBAL_CTL2)!;
    gctl2.links = [activeLink(1, DRIVE_LEVEL), emptyLink(2), emptyLink(3)];
    useAppStore.setState({ midi });

    const { container } = await renderBadge(control({ id: DRIVE_LEVEL }));
    expect(container.querySelector('.control-link-badge')!.textContent).toBe('G2');
  });

  it('renders C1 +1 when linked to multiple controllers', async () => {
    const midi = cloneMidi(DEMO_MIDI);
    const gctl2 = midi.controllers.find((c) => c.path === GLOBAL_CTL2)!;
    gctl2.links = [activeLink(1, DRIVE_GAIN, 20, 80), emptyLink(2), emptyLink(3)];
    useAppStore.setState({ midi });

    const { container } = await renderBadge(control({ id: DRIVE_GAIN }));
    const badge = container.querySelector('.control-link-badge')!;
    expect(badge.textContent).toBe('C1 +1');
    expect(badge.getAttribute('title')).toContain('Controller 1');
    expect(badge.getAttribute('title')).toContain('Global Controller 2');
  });

  it('renders a badge for a short demo control id', async () => {
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI) });
    const { container } = await renderBadge(control({ id: 'drive.gain' }));

    const badge = container.querySelector('.control-link-badge');
    expect(badge).toBeTruthy();
    expect(badge!.textContent).toBe('C1');
    expect(badge!.getAttribute('title')).toContain('Controller 1');
  });
});

describe('Inspector link menu eligibility', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true);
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

  it('renders the menu for a continuous control', async () => {
    const b = block({
      controls: [
        { id: 'drive.gain', name: 'gain', label: 'Gain', kind: 'float', value: 5, min: 0, max: 10 },
      ],
    });
    useAppStore.setState({ blocks: [b], selectedBlockId: b.id, midi: cloneMidi(DEMO_MIDI) });

    const { container } = await renderInspector();
    expect(container.querySelector('.control-link-menu')).toBeTruthy();
  });

  it('has no menu for a pfloat option switch', async () => {
    const b = block({
      controls: [
        {
          id: 'drive.switch',
          name: 'switch',
          label: 'Cabinet',
          kind: 'pfloat',
          value: 0,
          min: 0,
          max: 1,
          options: ['A', 'B'],
        },
      ],
    });
    useAppStore.setState({ blocks: [b], selectedBlockId: b.id, midi: cloneMidi(DEMO_MIDI) });

    const { container } = await renderInspector();
    expect(container.querySelector('.control-link-menu')).toBeNull();
    expect(container.querySelector('.control-link-badge')).toBeNull();
  });

  it('has no menu for a parametric EQ control', async () => {
    const b = block({
      id: 'root\\app\\parametric_eq',
      shortName: 'PEQ',
      family: 'utility',
      controls: [
        {
          id: 'root\\app\\parametric_eq\\mix',
          name: 'mix',
          label: 'Mix',
          kind: 'float',
          value: 50,
          min: 0,
          max: 100,
        },
      ],
    });
    useAppStore.setState({ blocks: [b], selectedBlockId: b.id, midi: cloneMidi(DEMO_MIDI) });

    const { container } = await renderInspector();
    expect(container.querySelector('.control-link-menu')).toBeNull();
    expect(container.querySelector('.control-link-badge')).toBeNull();
  });
});
