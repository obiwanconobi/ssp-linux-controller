import { describe, expect, it, vi } from 'vitest';
import { createRafBatcher } from './rafBatch';

describe('createRafBatcher', () => {
  it('flushes only the latest value once per frame', () => {
    let callback: FrameRequestCallback | null = null;
    const raf = (next: FrameRequestCallback) => {
      callback = next;
      return 1;
    };
    const seen: number[] = [];
    const batch = createRafBatcher<number>((value) => seen.push(value), raf, vi.fn());

    for (let value = 0; value < 10; value += 1) batch.schedule(value);
    expect(seen).toEqual([]);

    callback!(0);
    expect(seen).toEqual([9]);
  });

  it('flush commits the pending value immediately and cancels the frame', () => {
    let callback: FrameRequestCallback | null = null;
    const raf = (next: FrameRequestCallback) => {
      callback = next;
      return 7;
    };
    const cancel = vi.fn();
    const seen: number[] = [];
    const batch = createRafBatcher<number>((value) => seen.push(value), raf, cancel);

    batch.schedule(1);
    batch.flush();

    expect(seen).toEqual([1]);
    expect(cancel).toHaveBeenCalledWith(7);
    (callback as FrameRequestCallback | null)?.(0);
    expect(seen).toEqual([1]);
  });

  it('cancel drops a pending value without flushing it', () => {
    const raf = () => 3;
    const cancel = vi.fn();
    const flush = vi.fn();
    const batch = createRafBatcher<number>(flush, raf, cancel);

    batch.schedule(1);
    batch.cancel();

    expect(flush).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledWith(3);
  });
});
