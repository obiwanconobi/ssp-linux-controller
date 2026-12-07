import type { Control } from '../../../types';
import { formatPan } from '../../../lib/dualBlockLayout';
import { ControlField } from '../ControlField';

const isContinuous = (control: Control): boolean =>
  control.kind === 'float' || control.kind === 'pfloat' || control.kind === 'number';

const formatControlValue = (control: Control): string => {
  const raw = Number(control.value);
  if (!Number.isFinite(raw)) return '—';
  const decimals = control.decimals ?? (Math.abs(control.step ?? 1) < 1 ? 1 : 0);
  if (control.kind === 'pfloat') {
    const displayMin = control.displayMin ?? 0;
    const displayMax = control.displayMax ?? 1;
    const rawMin = control.min ?? 0;
    const rawMax = control.max ?? 1;
    const fraction = rawMax === rawMin ? 0 : (raw - rawMin) / (rawMax - rawMin);
    const display = displayMin + fraction * (displayMax - displayMin);
    return `${display.toFixed(decimals)}${control.unit ? ` ${control.unit}` : ''}`;
  }
  return `${raw.toFixed(decimals)}${control.unit ? ` ${control.unit}` : ''}`;
};

const SharedRow = ({
  control,
  pending,
  linkable,
  onControl,
}: {
  control: Control;
  pending: Set<string>;
  linkable: boolean;
  onControl: (id: string, value: number | string | boolean) => void;
}) => {
  if (!isContinuous(control)) {
    return (
      <ControlField
        control={control}
        pending={pending.has(control.id)}
        linkable={linkable}
        onChange={(value) => onControl(control.id, value)}
        size="sm"
      />
    );
  }
  return (
    <label className="shared-row">
      <span className="shared-row__label">{control.label}</span>
      <input
        type="range"
        className="shared-row__range"
        min={control.min ?? 0}
        max={control.max ?? 1}
        step={control.step ?? 0.1}
        value={Number(control.value)}
        aria-label={control.label}
        disabled={pending.has(control.id)}
        onChange={(event) => onControl(control.id, Number(event.target.value))}
      />
      <span className="shared-row__value mono">{formatControlValue(control)}</span>
    </label>
  );
};

const PanRow = ({
  lane,
  name,
  control,
  pending,
  onControl,
}: {
  lane: 'A' | 'B';
  name: string;
  control?: Control;
  pending: Set<string>;
  onControl: (id: string, value: number | string | boolean) => void;
}) => {
  const value = control ? Number(control.value) : 0;
  const disabled = !control || (control ? pending.has(control.id) : false);
  return (
    <div className="stereo-strip__row">
      <span className={`stereo-strip__badge stereo-strip__badge--${lane.toLowerCase()}`}>
        {lane}
      </span>
      <span className="stereo-strip__name">{name}</span>
      <div className="stereo-strip__slider">
        <span aria-hidden="true">L</span>
        <input
          type="range"
          className="stereo-strip__range"
          min={control?.min ?? -100}
          max={control?.max ?? 100}
          step={control?.step ?? 1}
          value={value}
          aria-label={`${name} pan`}
          disabled={disabled}
          onChange={(event) => control && onControl(control.id, Number(event.target.value))}
        />
        <span aria-hidden="true">R</span>
      </div>
      <span className="stereo-strip__value mono">
        {control ? formatPan(Number(control.value)) : '—'}
      </span>
    </div>
  );
};

export const StereoStrip = ({
  family,
  shared,
  panA,
  panB,
  pending,
  linkable,
  onControl,
}: {
  family: 'amp' | 'cab';
  shared: Control[];
  panA?: Control;
  panB?: Control;
  pending: Set<string>;
  linkable: boolean;
  onControl: (id: string, value: number | string | boolean) => void;
}) => {
  const laneName = family === 'amp' ? 'Amp' : 'IR';
  const both = family === 'amp' ? 'lanes' : 'IRs';

  if (shared.length === 0 && !panA && !panB) return null;

  return (
    <div
      className={`dual-block__footer${shared.length > 0 ? '' : ' dual-block__footer--single'}`}
    >
      {shared.length > 0 && (
        <section className="dual-block__shared" aria-label="Shared controls">
          <header className="dual-block__shared-head">
            <span className="section-title">Shared</span>
            <span className="chip chip--good">affects both {both}</span>
          </header>
          <div className="dual-block__shared-controls">
            {shared.map((control) => (
              <SharedRow
                key={control.id}
                control={control}
                pending={pending}
                linkable={linkable}
                onControl={onControl}
              />
            ))}
          </div>
        </section>
      )}

      {(panA || panB) && (
        <section className="stereo-strip" aria-label="Stereo image">
          <header className="stereo-strip__head">
            <span className="section-title">Stereo image</span>
            <span className="chip">affects both {both}</span>
          </header>
          <div className="stereo-strip__rows">
            <PanRow
              lane="A"
              name={`${laneName} A`}
              control={panA}
              pending={pending}
              onControl={onControl}
            />
            <PanRow
              lane="B"
              name={`${laneName} B`}
              control={panB}
              pending={pending}
              onControl={onControl}
            />
          </div>
        </section>
      )}
    </div>
  );
};
