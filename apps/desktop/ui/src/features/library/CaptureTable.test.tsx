// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { CaptureTable, captureReorderEnabled, captureRowKey } from './CaptureTable';
import type { LibraryList } from '../../types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeList = (count: number): LibraryList => ({
  id: 'nam_amp',
  label: 'Amp models',
  kind: 'nam',
  slotSize: 65536,
  activeSlot: 0,
  slots: Array.from({ length: count }, (_, index) => ({
    index,
    name: `Capture ${index}`,
    used: true,
    active: index === 0,
    usedBy: [],
  })),
});

const props = (list: LibraryList) => ({
  list,
  query: '',
  recentUpload: null,
  presetNames: ['Preset 1'],
  targetLabel: 'Amps — NAM',
  selectMode: false,
  selected: new Set<number>(),
  onToggleSelect: vi.fn(),
  onDelete: vi.fn(),
  onRename: vi.fn(),
  onDownload: vi.fn(),
  onReorder: vi.fn(),
});

describe('captureReorderEnabled', () => {
  it('requires a full, unfiltered, unselected list of at most 80 rows', () => {
    expect(captureReorderEnabled(makeList(60), '', false)).toBe(true);
    expect(captureReorderEnabled(makeList(81), '', false)).toBe(false);
    expect(captureReorderEnabled(makeList(60), 'capture', false)).toBe(false);
    expect(captureReorderEnabled(makeList(60), '', true)).toBe(false);
    expect(captureReorderEnabled(undefined, '', false)).toBe(false);
  });
});

describe('captureRowKey', () => {
  it('keeps duplicate capture names distinct', () => {
    const list: LibraryList = {
      ...makeList(0),
      slots: [
        { index: 0, name: 'Same', used: true, active: false, usedBy: [] },
        { index: 1, name: 'Same', used: true, active: false, usedBy: [] },
      ],
    };

    expect(captureRowKey(list, list.slots[0])).not.toBe(
      captureRowKey(list, list.slots[1]),
    );
  });
});

describe('CaptureTable', () => {
  it('shows handles on named rows only and disables them while filtering or selecting', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const list = makeList(2);
    list.slots.push({ index: 2, name: '', used: false, active: false, usedBy: [] });

    await act(async () => root.render(<CaptureTable {...props(list)} />));
    expect(container.querySelectorAll('[aria-label^="Reorder "]').length).toBe(2);
    expect(container.textContent).toContain('Empty slot');

    await act(async () =>
      root.render(<CaptureTable {...props(list)} query="Capture 0" />),
    );
    expect(container.querySelectorAll('[aria-label^="Reorder "]').length).toBe(0);

    await act(async () =>
      root.render(<CaptureTable {...props(list)} selectMode />),
    );
    expect(container.querySelectorAll('[aria-label^="Reorder "]').length).toBe(0);
    expect(container.querySelectorAll('input[type="checkbox"]').length).toBe(3);

    await act(async () => root.unmount());
    container.remove();
  });
});
