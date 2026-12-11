// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { PresetSlotList } from './PresetSlotList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('PresetSlotList', () => {
  it('shows handles for named presets and disables dragging in select mode', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const props = {
      names: ['First', '', 'Third'],
      current: 'Third',
      selected: new Set<number>(),
      selectMode: false,
      exporting: null,
      onToggleSelect: vi.fn(),
      onReorder: vi.fn(),
      onExport: vi.fn(),
      onDelete: vi.fn(),
    };

    await act(async () => root.render(<PresetSlotList {...props} />));
    expect(container.querySelectorAll('[aria-label^="Reorder "]').length).toBe(2);
    expect(container.querySelector('[aria-label="Reorder First"]')).not.toBeNull();
    expect(container.textContent).toContain('Current');
    expect(container.textContent).toContain('Empty slot');

    await act(async () => root.render(<PresetSlotList {...props} selectMode />));
    expect(container.querySelectorAll('[aria-label^="Reorder "]').length).toBe(0);
    expect(container.querySelectorAll('input[type="checkbox"]').length).toBe(3);

    await act(async () => root.unmount());
    container.remove();
  });
});
