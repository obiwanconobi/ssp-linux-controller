import type { CSSProperties } from 'react';

export interface PresetColorPickerProps {
  value: string;
  pending?: boolean;
  onChange: (color: string) => void;
}

export const PresetColorPicker = ({
  value,
  pending = false,
  onChange,
}: PresetColorPickerProps) => {
  const color = `#${value}`;
  return (
    <label className="preset-color" title={`Preset LED colour ${color}`}>
      <span
        className="preset-color__swatch"
        style={{ '--preset-color': color } as CSSProperties}
        aria-hidden="true"
      />
      <input
        type="color"
        className="preset-color__input"
        value={color}
        disabled={pending}
        aria-label={`Preset LED colour ${color}`}
        onChange={(event) => {
          const next = event.target.value.replace(/^#/, '').toLowerCase();
          if (/^[0-9a-f]{6}$/.test(next)) onChange(next);
        }}
      />
    </label>
  );
};
