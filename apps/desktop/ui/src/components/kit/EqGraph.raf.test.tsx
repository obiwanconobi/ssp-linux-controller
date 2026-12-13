// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EqGraph } from './EqGraph';
import type { EqBand } from '../../types';

let container: HTMLDivElement;
let root: Root;
let frame: FrameRequestCallback | null;

const bands: EqBand[] = [
  { index: 1, enabled: true, type: 'LPS', frequency: 80, gain: 0, q: 0.7 },
  { index: 2, enabled: true, type: 'BP', frequency: 500, gain: 0, q: 1 },
  { index: 3, enabled: true, type: 'BP', frequency: 2000, gain: 0, q: 1 },
  { index: 4, enabled: true, type: 'HPS', frequency: 8000, gain: 0, q: 0.7 },
];

const pointer = (type: string, options: Record<string, number>) =>
  new (typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent)(type, {
    bubbles: true,
    ...options,
  });

beforeEach(() => {
  frame = null;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  Element.prototype.setPointerCapture ??= () => undefined;
  SVGSVGElement.prototype.getScreenCTM ??= () => null;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('EqGraph rAF batching', () => {
  it('coalesces pointer moves and flushes the final value on pointer up', async () => {
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        <EqGraph
          bands={bands}
          selected={1}
          onSelect={() => {}}
          onChange={onChange}
          ariaLabel="Test EQ"
        />,
      ),
    );

    const svg = container.querySelector('.eq-graph__svg') as SVGSVGElement;
    svg.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1000, height: 360 } as DOMRect);
    const handle = container.querySelector('.eq-graph__handle') as SVGCircleElement;

    await act(async () => {
      handle.dispatchEvent(pointer('pointerdown', { clientX: 300, clientY: 180, pointerId: 1 }));
      for (let index = 0; index < 3; index += 1) {
        svg.dispatchEvent(
          pointer('pointermove', { clientX: 300 + index, clientY: 180, pointerId: 1 }),
        );
      }
    });
    expect(onChange).not.toHaveBeenCalled();

    await act(async () => frame?.(0));
    expect(onChange).toHaveBeenCalledTimes(1);

    await act(async () => {
      svg.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: 170, pointerId: 1 }));
      svg.dispatchEvent(pointer('pointerup', { clientX: 400, clientY: 170, pointerId: 1 }));
    });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('accumulates relative wheel steps within one frame', async () => {
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        <EqGraph
          bands={bands}
          selected={1}
          onSelect={() => {}}
          onChange={onChange}
          ariaLabel="Test EQ"
        />,
      ),
    );
    const graph = container.querySelector('.eq-graph') as HTMLDivElement;
    await act(async () => {
      for (let index = 0; index < 3; index += 1) {
        graph.dispatchEvent(
          new WheelEvent('wheel', { deltaY: -1, bubbles: true, cancelable: true }),
        );
      }
    });
    await act(async () => frame?.(0));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][1]).toMatchObject({ q: 0.85 });
  });
});
