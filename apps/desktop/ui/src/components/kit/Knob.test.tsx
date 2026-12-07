import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Control } from '../../types';
import { Knob } from './Knob';

const control = (overrides: Partial<Control> = {}): Control => ({
  id: 'gate.thresh',
  name: 'thresh',
  label: 'Threshold',
  kind: 'float',
  value: -18,
  min: -60,
  max: 0,
  step: 0.1,
  unit: 'dB',
  ...overrides,
});

const render = (value: Control) =>
  renderToStaticMarkup(<Knob control={value} onChange={() => {}} />);

describe('Knob readout', () => {
  it('exposes an accessible label that identifies the control', () => {
    const markup = render(control());
    const readout = markup.match(/<button[^>]*class="knob__readout"[^>]*>/)?.[0] ?? '';
    expect(readout).toContain('aria-label="Threshold: -18.0 dB. Type a value."');
  });

  it('uses a supplied label in the readout label', () => {
    const markup = render(control({ id: 'comp.thresh', label: 'Comp Threshold' }));
    expect(markup).toContain('aria-label="Comp Threshold: -18.0 dB. Type a value."');
  });
});
