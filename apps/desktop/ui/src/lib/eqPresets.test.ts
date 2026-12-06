import { describe, expect, it } from 'vitest';
import { INITIAL_EQ } from '../data/demoDevice';
import { captureEqPreset, prepareEqPreset } from './eqPresets';

const bands = () => INITIAL_EQ.map((band) => ({ ...band }));

describe('Global EQ presets', () => {
  it('captures every band field and restores it', () => {
    const preset = captureEqPreset(bands(), 'Studio curve');
    expect(preset.blockKey).toBe('global_eq');
    expect(preset.values['band.1.type']).toBe('LPS');
    expect(preset.values['band.2.frequency']).toBe(640);
    expect(preset.values['band.3.gain']).toBe(-2);

    const changed = bands().map((band) =>
      band.index === 2 ? { ...band, gain: 8, frequency: 400 } : band,
    );
    const prepared = prepareEqPreset(changed, preset);

    expect(prepared.changes).toHaveLength(1);
    expect(prepared.changes[0]).toMatchObject({
      index: 2,
      before: { gain: 8, frequency: 400 },
      after: { gain: 2.5, frequency: 640 },
    });
    expect(prepared.bands.find((band) => band.index === 2)).toMatchObject({
      gain: 2.5,
      frequency: 640,
    });
  });

  it('clamps malformed values and ignores unknown band types', () => {
    const preset = captureEqPreset(bands(), 'Edge case');
    preset.values['band.1.frequency'] = 1;
    preset.values['band.1.gain'] = 99;
    preset.values['band.1.q'] = -4;
    preset.values['band.1.type'] = 'NOPE';

    const prepared = prepareEqPreset(bands(), preset);

    expect(prepared.bands[0]).toMatchObject({
      type: 'LPS',
      frequency: 20,
      gain: 15,
      q: 0.1,
    });
  });

  it('reports an empty change set when the preset already matches', () => {
    const preset = captureEqPreset(bands(), 'No change');
    expect(prepareEqPreset(bands(), preset).changes).toEqual([]);
  });
});
