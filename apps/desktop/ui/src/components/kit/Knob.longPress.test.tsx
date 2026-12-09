// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Control } from '../../types';
import { Knob } from './Knob';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const control = (overrides: Partial<Control> = {}): Control => ({
  id: 'amp.gain',
  name: 'gain',
  label: 'Gain',
  kind: 'float',
  value: 5,
  min: 0,
  max: 10,
  step: 0.1,
  ...overrides,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const dial = () => container.querySelector<HTMLElement>('.knob__dial')!;

const pointer = (type: string, init: MouseEventInit = {}) => {
  const Ctor =
    (typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent) as typeof MouseEvent;
  return new Ctor(type, { bubbles: true, button: 0, ...init });
};

const hold = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
};

describe('Knob long press', () => {
  it('calls onLongPress after a stationary hold', async () => {
    const onLongPress = vi.fn();
    await act(async () =>
      root.render(<Knob control={control()} onChange={() => undefined} onLongPress={onLongPress} />),
    );

    await act(async () => {
      dial().dispatchEvent(pointer('pointerdown', { clientX: 20, clientY: 20 }));
    });
    await hold(499);
    expect(onLongPress).not.toHaveBeenCalled();

    await hold(1);
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it('does not fire when the pointer is released early', async () => {
    const onLongPress = vi.fn();
    await act(async () =>
      root.render(<Knob control={control()} onChange={() => undefined} onLongPress={onLongPress} />),
    );

    await act(async () => {
      dial().dispatchEvent(pointer('pointerdown', { clientX: 20, clientY: 20 }));
    });
    await hold(200);
    await act(async () => {
      dial().dispatchEvent(pointer('pointerup', { clientX: 20, clientY: 20 }));
    });
    await hold(400);

    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('cancels the hold once the knob starts dragging', async () => {
    const onLongPress = vi.fn();
    await act(async () =>
      root.render(<Knob control={control()} onChange={() => undefined} onLongPress={onLongPress} />),
    );

    await act(async () => {
      dial().dispatchEvent(pointer('pointerdown', { clientX: 20, clientY: 20 }));
    });
    await hold(150);
    await act(async () => {
      dial().dispatchEvent(pointer('pointermove', { clientX: 20, clientY: 34 }));
    });
    await hold(400);

    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('still changes the value when dragged', async () => {
    const onChange = vi.fn();
    await act(async () =>
      root.render(<Knob control={control()} onChange={onChange} onLongPress={() => undefined} />),
    );

    await act(async () => {
      dial().dispatchEvent(pointer('pointerdown', { clientX: 20, clientY: 100 }));
    });
    await act(async () => {
      dial().dispatchEvent(pointer('pointermove', { clientX: 20, clientY: 84 }));
    });
    await act(async () => {
      dial().dispatchEvent(pointer('pointerup', { clientX: 20, clientY: 84 }));
    });
    await hold(600);

    expect(onChange).toHaveBeenCalled();
    expect(onChange.mock.calls.at(-1)?.[0]).toBe(6);
  });
});
