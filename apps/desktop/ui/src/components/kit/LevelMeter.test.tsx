// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LevelMeter } from './LevelMeter';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const clipIndicators = () =>
  Array.from(container.querySelectorAll<HTMLElement>('.level-meter__clip'));

const isLit = (indicator: HTMLElement) =>
  indicator.classList.contains('level-meter__clip--on');

describe('LevelMeter clip indicators', () => {
  it('lights the row whose signal reaches unity', async () => {
    await act(async () =>
      root.render(<LevelMeter input={[-12, -12]} output={[0.4, -6]} />),
    );

    const [inputClip, outputClip] = clipIndicators();
    expect(isLit(inputClip)).toBe(false);
    expect(isLit(outputClip)).toBe(true);
  });

  it('keeps the indicator lit for three seconds after clipping stops', async () => {
    await act(async () =>
      root.render(<LevelMeter input={[-12, -12]} output={[1, -6]} />),
    );

    const outputClip = clipIndicators()[1];
    expect(isLit(outputClip)).toBe(true);

    await act(async () =>
      root.render(<LevelMeter input={[-12, -12]} output={[-6, -6]} />),
    );
    expect(isLit(outputClip)).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(2999);
    });
    expect(isLit(outputClip)).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(isLit(outputClip)).toBe(false);
  });

  it('clears the indicator when the meters go inactive', async () => {
    await act(async () =>
      root.render(<LevelMeter input={[1, -12]} output={[-6, -6]} />),
    );

    const inputClip = clipIndicators()[0];
    expect(isLit(inputClip)).toBe(true);

    await act(async () =>
      root.render(<LevelMeter input={[1, -12]} output={[-6, -6]} active={false} />),
    );
    expect(isLit(inputClip)).toBe(false);
  });
});
