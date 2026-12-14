// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Knob } from './Knob';
import type { Control } from '../../types';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const control = (value = -18): Control => ({
  id: 'gate.thresh',
  name: 'thresh',
  label: 'Threshold',
  kind: 'float',
  value,
  min: -60,
  max: 0,
  step: 0.1,
  unit: 'dB',
});

describe('Knob memo boundary', () => {
  it('skips a render when the control content is unchanged', async () => {
    let formats = 0;
    const format = (value: number) => {
      formats += 1;
      return `${value.toFixed(1)} dB`;
    };
    const renderKnob = (next: Control, onChange: (value: number) => void) =>
      root.render(<Knob control={next} format={format} onChange={onChange} />);

    await act(async () => renderKnob(control(), () => {}));
    expect(formats).toBe(1);

    await act(async () => renderKnob({ ...control() }, () => {}));
    expect(formats).toBe(1);

    await act(async () => renderKnob(control(-12), () => {}));
    expect(formats).toBe(2);

    await act(async () =>
      renderKnob({ ...control(-12), options: ['A', 'B'] }, () => {}),
    );
    expect(formats).toBe(3);
  });
});
