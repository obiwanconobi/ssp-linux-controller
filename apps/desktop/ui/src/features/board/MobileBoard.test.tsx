// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { MobileBoard } from './MobileBoard';
import { useAppStore } from '../../stores/useAppStore';
import type { Block } from '../../types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const block = (overrides: Partial<Block> = {}): Block => ({
  id: 'root\\app\\amp',
  label: 'Amp',
  shortName: 'AMP',
  family: 'amp',
  on: true,
  fixed: false,
  link: 'series',
  model: 'Marshall Plexi',
  controls: [],
  groups: [],
  footswitch: 0,
  ...overrides,
});

beforeEach(() => {
  useAppStore.setState({
    blocks: [block()],
    selectedBlockId: null,
    mobileBoardPane: 'chain',
  });
});

describe('MobileBoard amp cards', () => {
  it('renders a maker cabinet chip on amp cards only', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => root.render(<MobileBoard />));
    const chip = container.querySelector('.mobile-block-card__cabinet');
    expect(chip?.getAttribute('data-amp-skin')).toBe('marshall');
    expect(chip?.getAttribute('aria-hidden')).toBe('true');
    expect(chip?.textContent?.toLowerCase()).toContain('marshall');

    useAppStore.setState({
      blocks: [block({ family: 'drive', label: 'Drive', model: 'Klone' })],
    });
    await act(async () => root.render(<MobileBoard />));
    expect(container.querySelector('.mobile-block-card__cabinet')).toBeNull();

    useAppStore.setState({
      blocks: [block({ family: 'amp', label: 'Amp', model: '' })],
    });
    await act(async () => root.render(<MobileBoard />));
    expect(container.querySelector('.mobile-block-card__cabinet')).toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });
});
