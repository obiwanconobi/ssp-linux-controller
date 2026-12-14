export interface RafBatcher<T> {
  /** Store the latest value and request one frame when none is pending. */
  schedule(value: T): void;
  /** Commit the latest value now and cancel a pending frame. */
  flush(): void;
  /** Drop the latest value and cancel a pending frame. */
  cancel(): void;
}

/**
 * Coalesce high-frequency updates to one callback per animation frame. Only
 * the latest value is kept; `flush` commits it immediately (for pointer-up)
 * and `cancel` drops it (for unmount).
 */
export function createRafBatcher<T>(
  onFlush: (value: T) => void,
  raf: (callback: FrameRequestCallback) => number = requestAnimationFrame,
  cancelFrame: (handle: number) => void = cancelAnimationFrame,
): RafBatcher<T> {
  let frame: number | null = null;
  let pending: { value: T } | null = null;

  const commit = () => {
    frame = null;
    const next = pending;
    pending = null;
    if (next) onFlush(next.value);
  };

  return {
    schedule(value) {
      pending = { value };
      if (frame === null) frame = raf(commit);
    },
    flush() {
      if (frame !== null) {
        cancelFrame(frame);
        frame = null;
      }
      const next = pending;
      pending = null;
      if (next) onFlush(next.value);
    },
    cancel() {
      if (frame !== null) {
        cancelFrame(frame);
        frame = null;
      }
      pending = null;
    },
  };
}
