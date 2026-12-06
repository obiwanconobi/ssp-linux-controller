import { blockPresetNameError } from './blockPresets';
import type { BlockPreset, EqBand, EqBandType } from '../types';

export const EQ_PRESET_BLOCK_KEY = 'global_eq';
export const EQ_PRESET_BLOCK_PATH = 'root\\app\\output\\global_eq';
export const EQ_PRESET_BLOCK_LABEL = 'Global EQ';

const EQ_BAND_TYPES: EqBandType[] = ['LPS', 'BP', 'HPS', 'LP', 'HP'];

const bandValueKey = (index: number, field: string): string => `band.${index}.${field}`;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const numericValue = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export const eqPresetNameError = blockPresetNameError;

export const captureEqPreset = (bands: EqBand[], name: string): BlockPreset => {
  const values: BlockPreset['values'] = {};
  for (const band of bands) {
    values[bandValueKey(band.index, 'type')] = band.type;
    values[bandValueKey(band.index, 'frequency')] = band.frequency;
    values[bandValueKey(band.index, 'gain')] = band.gain;
    values[bandValueKey(band.index, 'q')] = band.q;
  }
  return {
    version: 1,
    name: name.trim(),
    blockKey: EQ_PRESET_BLOCK_KEY,
    blockPath: EQ_PRESET_BLOCK_PATH,
    blockLabel: EQ_PRESET_BLOCK_LABEL,
    family: 'utility',
    savedAt: new Date().toISOString(),
    values,
  };
};

export interface EqPresetChange {
  index: number;
  deviceIndex: number;
  before: Partial<EqBand>;
  after: Partial<EqBand>;
}

export interface PreparedEqPreset {
  bands: EqBand[];
  changes: EqPresetChange[];
}

export const prepareEqPreset = (
  bands: EqBand[],
  preset: BlockPreset,
): PreparedEqPreset => {
  if (preset.blockKey !== EQ_PRESET_BLOCK_KEY) {
    return { bands, changes: [] };
  }

  const changes: EqPresetChange[] = [];
  const nextBands = bands.map((band) => {
    const patch: Partial<EqBand> = {};

    const typeValue = preset.values[bandValueKey(band.index, 'type')];
    if (typeof typeValue === 'string' && EQ_BAND_TYPES.includes(typeValue as EqBandType)) {
      patch.type = typeValue as EqBandType;
    }

    const frequency = numericValue(preset.values[bandValueKey(band.index, 'frequency')]);
    if (frequency != null) patch.frequency = Math.round(clamp(frequency, 20, 20_000));

    const gain = numericValue(preset.values[bandValueKey(band.index, 'gain')]);
    if (gain != null) patch.gain = Math.round(clamp(gain, -15, 15) * 100) / 100;

    const q = numericValue(preset.values[bandValueKey(band.index, 'q')]);
    if (q != null) patch.q = Math.round(clamp(q, 0.1, 10) * 100) / 100;

    const before: Partial<EqBand> = {};
    const after: Partial<EqBand> = {};
    for (const field of ['type', 'frequency', 'gain', 'q'] as const) {
      const value = patch[field];
      if (value == null) continue;
      const current = band[field];
      const changed =
        typeof value === 'number' && typeof current === 'number'
          ? Math.abs(value - current) > 1e-9
          : value !== current;
      if (!changed) continue;
      (before as Record<string, unknown>)[field] = current;
      (after as Record<string, unknown>)[field] = value;
    }

    if (Object.keys(after).length === 0) return band;
    changes.push({
      index: band.index,
      deviceIndex: band.deviceIndex ?? band.index,
      before,
      after,
    });
    return { ...band, ...patch };
  });

  return { bands: nextBands, changes };
};
