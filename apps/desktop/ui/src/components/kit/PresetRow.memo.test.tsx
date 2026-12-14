// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { presetRowPropsEqual, type PresetRowProps } from './PresetRail';

const props = (overrides: Partial<PresetRowProps> = {}): PresetRowProps => ({
  name: 'Patch A',
  index: 3,
  active: false,
  starred: false,
  onSelect: () => {},
  onToggleFavorite: () => {},
  onRename: () => {},
  onDelete: () => {},
  ...overrides,
});

describe('PresetRow memo boundary', () => {
  it('ignores callback identity but reacts to row state', () => {
    expect(presetRowPropsEqual(props(), props())).toBe(true);
    expect(presetRowPropsEqual(props(), props({ active: true }))).toBe(false);
    expect(presetRowPropsEqual(props(), props({ starred: true }))).toBe(false);
    expect(presetRowPropsEqual(props(), props({ name: 'Patch B' }))).toBe(false);
    expect(presetRowPropsEqual(props(), props({ index: 4 }))).toBe(false);
  });
});
