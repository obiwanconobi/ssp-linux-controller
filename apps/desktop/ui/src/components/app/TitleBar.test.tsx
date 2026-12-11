// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { TitleBar } from './TitleBar';
import { useAppStore } from '../../stores/useAppStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('TitleBar Save As', () => {
  it('disables Save As without a patch and opens the shared dialog with one', async () => {
    useAppStore.setState({
      preset: { current: '', index: 0, names: ['', ''], favorites: [], recent: [] },
      save: { ...useAppStore.getState().save, saving: false, edited: false },
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => root.render(<TitleBar />));
    const button = container.querySelector('[aria-label="Save As"]') as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.disabled).toBe(true);

    await act(async () => {
      useAppStore.setState({
        preset: { current: 'Patch A', index: 0, names: ['Patch A'], favorites: [], recent: [] },
      });
    });
    expect(button.disabled).toBe(false);

    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.querySelector('#preset-name')).not.toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });
});
