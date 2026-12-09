// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { PresetRail } from './PresetRail';
import { useAppStore } from '../../stores/useAppStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('PresetRail footer', () => {
  it('shows the slot without the redundant synced LED or label', async () => {
    useAppStore.setState({
      preset: {
        current: 'Patch A',
        index: 3,
        names: Array.from({ length: 60 }, (_, index) =>
          index === 3 ? 'Patch A' : `Patch ${index + 1}`,
        ),
        favorites: [],
        recent: [],
      },
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => root.render(<PresetRail />));

    const footer = container.querySelector('.preset-rail__foot') as HTMLElement;
    expect(footer.textContent).toContain('slot 4 / 60');
    expect(footer.textContent).not.toContain('Synced');
    expect(footer.querySelector('.led')).toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });
});
