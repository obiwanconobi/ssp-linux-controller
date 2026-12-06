import { describe, expect, it } from 'vitest';
import { bankLabel, fallbackCount, slotName } from './midiFormat';

describe('bankLabel', () => {
  it('maps slots to two-digit bank + letter', () => {
    expect(bankLabel(0)).toBe('01A');
    expect(bankLabel(1)).toBe('01B');
    expect(bankLabel(2)).toBe('01C');
    expect(bankLabel(3)).toBe('02A');
    expect(bankLabel(59)).toBe('20C');
  });
});

describe('slotName', () => {
  it('returns the stored name when present', () => {
    expect(slotName(['Dumble Clean'], 0)).toBe('Dumble Clean');
  });

  it('falls back to "Empty slot N" for missing or blank names', () => {
    expect(slotName(['Dumble Clean'], 1)).toBe('Empty slot 1');
    expect(slotName([''], 0)).toBe('Empty slot 0');
    expect(slotName([], 3)).toBe('Empty slot 3');
  });
});

describe('fallbackCount', () => {
  it('returns 0 for a unique identity map', () => {
    expect(fallbackCount([0, 1, 2, 3])).toBe(0);
  });

  it('counts extra PCs that share a preset', () => {
    // Slot 0 appears twice and slot 2 appears three times: 1 + 2 = 3 extras.
    expect(fallbackCount([0, 2, 2, 0, 2])).toBe(3);
  });

  it('returns 0 for an empty array', () => {
    expect(fallbackCount([])).toBe(0);
  });
});
