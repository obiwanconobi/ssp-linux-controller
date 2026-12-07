import type { Control } from '../../../types';
import { formatPan } from '../../../lib/dualBlockLayout';
import { ControlField } from '../ControlField';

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
              <ControlField
                key={control.id}
                control={control}
                pending={pending.has(control.id)}
                linkable={linkable}
                size="md"
                onChange={(value) => onControl(control.id, value)}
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
