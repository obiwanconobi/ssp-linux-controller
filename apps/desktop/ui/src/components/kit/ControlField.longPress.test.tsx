// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneMidi, DEMO_MIDI } from '../../data/midi';
import { useAppStore } from '../../stores/useAppStore';
import type { Control } from '../../types';
import { ControlField } from './ControlField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => undefined;

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = noop as unknown as () => void;
}

const originalMatchMedia = window.matchMedia;

const control: Control = {
  id: 'root\\app\\amp\\gain',
  name: 'gain',
  label: 'Gain',
  kind: 'float',
  value: 5,
  min: 0,
  max: 10,
  step: 0.1,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
  useAppStore.setState({ midi: cloneMidi(DEMO_MIDI) });
  window.matchMedia = ((query: string) => ({
    matches: query.includes('pointer: coarse'),
    media: query,
    onchange: null,
    addListener: noop,
    removeListener: noop,
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  window.matchMedia = originalMatchMedia;
  vi.useRealTimers();
});

const pointer = (type: string, init: MouseEventInit = {}) => {
  const Ctor =
    (typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent) as typeof MouseEvent;
  return new Ctor(type, { bubbles: true, button: 0, ...init });
};

describe('ControlField touch linking', () => {
  it('opens the MIDI link menu from a long press on the dial', async () => {
    await act(async () =>
      root.render(
        <ControlField
          control={control}
          pending={false}
          linkable
          onChange={() => undefined}
        />,
      ),
    );

    const dial = container.querySelector<HTMLElement>('.knob__dial')!;
    await act(async () => {
      dial.dispatchEvent(pointer('pointerdown', { clientX: 20, clientY: 20 }));
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });

    expect(document.body.querySelector('.menu--link')).toBeTruthy();
  });
});
