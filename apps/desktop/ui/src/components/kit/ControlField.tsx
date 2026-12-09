import { useState } from 'react';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { Knob } from './Knob';
import {
  ControlLinkBadge,
  ControlLinkMenu,
  isLinkableControl,
} from './ControlLinkMenu';
import type { Control } from '../../types';

export const Continuous = ({
  control,
  pending,
  onChange,
  size = 'lg',
  linkable = false,
}: {
  control: Control;
  pending: boolean;
  onChange: (value: number) => void;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  linkable?: boolean;
}) => {
  const coarsePointer = useMediaQuery('(hover: none), (pointer: coarse)');
  const [linkMenuOpen, setLinkMenuOpen] = useState(false);
  const canLink = linkable && isLinkableControl(control);
  const knob = (
    <div className="control-field">
      <Knob
        control={control}
        size={size}
        pending={pending}
        onChange={onChange}
        label={control.label}
        onLongPress={canLink && coarsePointer ? () => setLinkMenuOpen(true) : undefined}
      />
    </div>
  );
  if (!canLink) return knob;
  return (
    <div className="control-field-wrap">
      {knob}
      <ControlLinkBadge control={control} />
      <ControlLinkMenu
        control={control}
        open={linkMenuOpen}
        onOpenChange={setLinkMenuOpen}
      />
    </div>
  );
};

export const ControlField = ({
  control,
  pending,
  onChange,
  linkable = false,
  size = 'lg',
}: {
  control: Control;
  pending: boolean;
  onChange: (value: number | string | boolean) => void;
  linkable?: boolean;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}) => {
  if (control.kind === 'float' || control.kind === 'pfloat' || control.kind === 'number') {
    return (
      <Continuous
        control={control}
        pending={pending}
        linkable={linkable}
        size={size}
        onChange={(value) => onChange(value)}
      />
    );
  }
  if (control.kind === 'enum' || control.kind === 'choice') {
    return (
      <label className="control-select">
        <span className="field-label">{control.label}</span>
        <select
          className="select"
          value={String(control.value)}
          onChange={(event) => onChange(event.target.value)}
        >
          {(control.options ?? []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (control.kind === 'bool') {
    return (
      <button
        type="button"
        role="switch"
        className="switch control-switch"
        aria-checked={Boolean(control.value)}
        onClick={() => onChange(!control.value)}
      >
        <span className="switch__track">
          <span className="switch__thumb" />
        </span>
        <span>{control.label}</span>
      </button>
    );
  }
  return (
    <label className="control-text">
      <span className="field-label">{control.label}</span>
      <input
        className="input"
        value={String(control.value)}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
};
