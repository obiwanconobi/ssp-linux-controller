// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { MasterStrip } from './MasterStrip';
import { useAppStore } from '../../stores/useAppStore';
import type { MasterState } from '../../types';

const master = (patch: Partial<MasterState>): MasterState => ({
  ...useAppStore.getState().master,
  ...patch,
});

describe('MasterStrip preset LED colour', () => {
  beforeEach(() => {
    useAppStore.setState({
      master: master({ presetColor: undefined, presetColorId: undefined }),
    });
  });

  it('hides the picker when firmware does not expose a preset colour', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => root.render(<MasterStrip />));

    expect(container.querySelector('.preset-color')).toBeNull();
    await act(async () => root.unmount());
    container.remove();
  });

  it('shows the current preset colour in the picker', async () => {
    useAppStore.setState({
      master: master({
        presetColor: '001cff',
        presetColorId: 'root\\app\\output\\pst\\color',
      }),
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => root.render(<MasterStrip />));

    const input = container.querySelector('input[type="color"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.value).toBe('#001cff');
    await act(async () => root.unmount());
    container.remove();
  });
});
