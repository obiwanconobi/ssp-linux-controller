import type { DualLaneLayout } from '../../../lib/dualBlockLayout';
import type { Control } from '../../../types';
import { ControlField } from '../ControlField';
import { ModelPicker } from './ModelPicker';

const typeLabel = (option: string): string =>
  option === 'Parametric NAM' ? 'P-NAM' : option;

export const LaneCard = ({
  lane,
  family,
  pending,
  linkable,
  onControl,
  onModel,
  onToggle,
  panelId,
}: {
  lane: DualLaneLayout;
  family: 'amp' | 'cab';
  pending: Set<string>;
  linkable: boolean;
  onControl: (id: string, value: number | string | boolean) => void;
  onModel: (model: string) => void;
  onToggle?: (enabled: boolean) => void;
  panelId?: string;
}) => {
  const typeControl = lane.typeControl;
  const typeOptions = typeControl?.options ?? [];
  const tag = typeControl
    ? typeLabel(String(typeControl.value))
    : family === 'cab'
      ? 'IR'
      : undefined;

  return (
    <section
      id={panelId}
      className={`lane-card lane-card--${lane.role.toLowerCase()}${lane.enabled ? '' : ' lane-card--off'}`}
      data-lane={lane.role}
      role={panelId ? 'tabpanel' : undefined}
      aria-labelledby={panelId ? `${panelId}-tab` : undefined}
      aria-label={panelId ? undefined : lane.title}
    >
      <header className="lane-card__head">
        <span className={`lane-card__badge lane-card__badge--${lane.role.toLowerCase()}`}>
          {lane.role}
        </span>
        <span className="lane-card__title">{lane.title}</span>
        {typeControl && typeOptions.length > 1 && (
          <div
            className="lane-card__type"
            role="group"
            aria-label={`${lane.title} type`}
          >
            {typeOptions.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={String(typeControl.value) === option}
                disabled={pending.has(typeControl.id)}
                title={option}
                onClick={() => onControl(typeControl.id, option)}
              >
                {typeLabel(option)}
              </button>
            ))}
          </div>
        )}
        {lane.canToggle && (
          <button
            type="button"
            role="switch"
            className="switch lane-card__switch"
            aria-checked={lane.enabled}
            onClick={() => onToggle?.(!lane.enabled)}
          >
            <span className="switch__track">
              <span className="switch__thumb" />
            </span>
            <span>{lane.enabled ? 'On' : 'Off'}</span>
          </button>
        )}
      </header>

      <ModelPicker
        family={family}
        lane={lane.role}
        label={family === 'amp' ? 'Model' : 'IR'}
        value={lane.model}
        options={lane.modelOptions}
        tag={tag}
        pending={Boolean(lane.modelControlId && pending.has(lane.modelControlId))}
        onChange={onModel}
      />

      <div className="lane-card__controls">
        {lane.controls.map((control: Control) => (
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
  );
};
