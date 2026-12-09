// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { PresetColorPicker } from './PresetColorPicker';

describe('PresetColorPicker', () => {
  it('shows the current colour and emits normalized hex', async () => {
    const onChange = vi.fn();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () =>
      root.render(<PresetColorPicker value="00aa00" onChange={onChange} />),
    );

    const swatch = container.querySelector('.preset-color__swatch') as HTMLElement;
    expect(swatch.style.getPropertyValue('--preset-color')).toBe('#00aa00');

    const input = container.querySelector('input[type="color"]') as HTMLInputElement;
    expect(input.value).toBe('#00aa00');

    await act(async () => {
      input.value = '#FF0000';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledWith('ff0000');
    await act(async () => root.unmount());
    container.remove();
  });
});
