/**
 * Shared MIDI formatting helpers for the program-change map and controller
 * surfaces. `bankLabel`, `slotName`, and `fallbackCount` are used by both the
 * PC-map dialog and the Settings → MIDI overview so the bank/letter mapping and
 * the fallback rule cannot drift between the two.
 */

const CELLS_PER_BANK = 3;
const LETTERS = ['A', 'B', 'C'] as const;

/** Human bank/letter label for a preset slot, e.g. slot 0 → "01A", slot 59 → "20C". */
export const bankLabel = (slot: number): string =>
  `${String(Math.floor(slot / CELLS_PER_BANK) + 1).padStart(2, '0')}${
    LETTERS[slot % CELLS_PER_BANK]
  }`;

/** Resolved preset name for a slot, falling back to "Empty slot N". */
export const slotName = (names: string[], slot: number): string => {
  const name = slot < names.length ? names[slot] : '';
  return name && name.trim() ? name : `Empty slot ${slot}`;
};

/**
 * Number of program changes that "fall back" to a preset already used by
 * another PC. For every slot mapped by more than one PC, count the extras
 * (total occurrences minus one).
 */
export const fallbackCount = (entries: number[]): number => {
  const counts = new Map<number, number>();
  entries.forEach((slot) => counts.set(slot, (counts.get(slot) ?? 0) + 1));
  let fallback = 0;
  counts.forEach((count) => {
    if (count > 1) fallback += count - 1;
  });
  return fallback;
};
