import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ModelPicker, filterModelOptions } from './ModelPicker';

describe('filterModelOptions', () => {
  const options = ['Match Brave Hi D 3', '64 Vibroverb D 2', 'Dumble Pack A'];

  it('filters case-insensitively by substring', () => {
    expect(filterModelOptions(options, 'vibro')).toEqual(['64 Vibroverb D 2']);
    expect(filterModelOptions(options, 'MATCH')).toEqual(['Match Brave Hi D 3']);
  });

  it('returns all options for an empty query', () => {
    expect(filterModelOptions(options, '   ')).toEqual(options);
  });
});

describe('ModelPicker', () => {
  it('renders a compact trigger with the current value and lane label', () => {
    const markup = renderToStaticMarkup(
      <ModelPicker
        family="amp"
        lane="A"
        label="Model"
        value="Match Brave Hi D 3"
        options={['Match Brave Hi D 3', '64 Vibroverb D 2']}
        tag="NAM"
        onChange={() => {}}
      />,
    );

    expect(markup).toContain('Match Brave Hi D 3');
    expect(markup).toContain('aria-label="Model for lane A"');
    expect(markup).toContain('>NAM<');
  });

  it('shows the IR label and a disabled trigger while pending', () => {
    const markup = renderToStaticMarkup(
      <ModelPicker
        family="cab"
        lane="B"
        label="IR"
        value="TJ3 57"
        options={['TJ3 58BND310', 'TJ3 57']}
        pending
        onChange={() => {}}
      />,
    );

    expect(markup).toContain('TJ3 57');
    expect(markup).toContain('aria-label="IR for lane B"');
    expect(markup).toContain('disabled');
  });
});
