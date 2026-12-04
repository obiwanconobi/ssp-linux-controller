import { describe, expect, it } from 'vitest';
import {
  bandResponseDb,
  clientPointToViewBox,
  combinedResponseDb,
  EQ_GRID_FREQUENCIES,
  frequencyFromLog,
  logFrequency,
  responseCurve,
} from './eq';
import type { EqBand } from '../types';

const band = (patch: Partial<EqBand> = {}): EqBand => ({
  index: 1,
  enabled: true,
  type: 'BP',
  frequency: 640,
  gain: 2.5,
  q: 1.2,
  ...patch,
});

describe('EQ response', () => {
  it('matches the gain at a bell centre frequency', () => {
    expect(bandResponseDb(band(), 640)).toBeCloseTo(2.5, 6);
  });

  it('sums enabled bands only', () => {
    const bands = [
      band({ index: 1, type: 'LPS', frequency: 90, gain: 4, q: 0.7 }),
      band({ index: 2, gain: 2.5 }),
      band({ index: 3, enabled: false, frequency: 3200, gain: -20 }),
    ];
    const expected =
      bandResponseDb(bands[0], 1000) + bandResponseDb(bands[1], 1000);
    expect(combinedResponseDb(bands, 1000)).toBeCloseTo(expected, 9);
  });

  it('round-trips the logarithmic frequency axis', () => {
    for (const frequency of EQ_GRID_FREQUENCIES) {
      expect(frequencyFromLog(logFrequency(frequency))).toBeCloseTo(frequency, 6);
    }
  });

  it('builds a 20 Hz to 20 kHz response curve', () => {
    const curve = responseCurve([band()], 5);
    expect(curve).toHaveLength(5);
    expect(curve[0].frequency).toBeCloseTo(20, 6);
    expect(curve[4].frequency).toBeCloseTo(20000, 2);
  });
});

describe('EQ graph pointer mapping', () => {
  // The graph is a 1000x360 viewBox rendered into a wider, shorter box, so the
  // SVG letterboxes the content and centres it. Pointer coordinates must be
  // mapped through that same fit, not stretched across the element's box.
  const letterboxed = { left: 16, top: 216, width: 1408, height: 297 };

  it('maps the top-left of the rendered graph to the viewBox origin', () => {
    const point = clientPointToViewBox(16 + 291.5, 216, letterboxed, 1000, 360);
    expect(point.x).toBeCloseTo(0, 6);
    expect(point.y).toBeCloseTo(0, 6);
  });

  it('keeps a band handle under the pointer after a letterboxed drag', () => {
    const point = clientPointToViewBox(737.808, 332.6, letterboxed, 1000, 360);
    expect(point.x).toBeCloseTo(521.586, 2);
    expect(point.y).toBeCloseTo(141.333, 2);
  });

  it('maps 1:1 when the element matches the viewBox aspect ratio', () => {
    const point = clientPointToViewBox(
      260,
      110,
      { left: 10, top: 20, width: 1000, height: 360 },
      1000,
      360,
    );
    expect(point.x).toBeCloseTo(250, 6);
    expect(point.y).toBeCloseTo(90, 6);
  });
});
