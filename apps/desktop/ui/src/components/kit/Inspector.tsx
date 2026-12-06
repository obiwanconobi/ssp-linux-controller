import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  ArrowLeftRight,
  Boxes,
  ChevronLeft,
  MoreHorizontal,
  Replace,
  Trash2,
  Unlock,
} from 'lucide-react';
import { isMobileRuntime } from '../../ipc/client';
import { parametricEqModel } from '../../lib/parametricEq';
import { useAppStore } from '../../stores/useAppStore';
import type { Block, Control, ControlGroup } from '../../types';
import { BlockPresetsMenu } from './BlockPresetsMenu';
import { ControlLinkBadge, ControlLinkMenu, isLinkableControl } from './ControlLinkMenu';
import { Knob } from './Knob';
import { ParametricEqPanel } from './ParametricEqPanel';

/** Parametric EQ bands are rendered by `ParametricEqPanel`, never as linkable rows. */
const isParametricEqBlock = (block: Block): boolean => {
  const name = block.id.split('\\').pop() ?? block.id;
  return name === 'parametric_eq' || name.startsWith('parametric_eq-');
};

const familyLabel: Record<Block['family'], string> = {
  gate: 'Gate',
  pitch: 'Pitch',
  comp: 'Comp',
  drive: 'Drive',
  amp: 'Amp',
  cab: 'Cab',
  mod: 'Mod',
  delay: 'Delay',
  reverb: 'Verb',
  vxamp: 'VXAMP',
  utility: 'Utility',
};

const Continuous = ({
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
  const knob = (
    <div className="control-field">
      <Knob
        control={control}
        size={size}
        pending={pending}
        onChange={onChange}
        label={control.label}
      />
    </div>
  );
  if (!linkable || !isLinkableControl(control)) return knob;
  return (
    <div className="control-field-wrap">
      {knob}
      <ControlLinkBadge control={control} />
      <ControlLinkMenu control={control} />
    </div>
  );
};

const Segmented = ({
  label,
  value,
  options,
  pending,
  onChange,
  className = '',
}: {
  label: string;
  value: string;
  options: string[];
  pending: boolean;
  onChange: (value: string) => void;
  className?: string;
}) => (
  <div className={`inspector__type${className ? ` ${className}` : ''}`}>
    <span className="field-label">{label}</span>
    <div className="segmented segmented--fill" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === value}
          disabled={pending}
          onClick={() => {
            if (option !== value) onChange(option);
          }}
        >
          {option}
        </button>
      ))}
    </div>
  </div>
);

const ControlField = ({
  control,
  pending,
  onChange,
  linkable = false,
}: {
  control: Control;
  pending: boolean;
  onChange: (value: number | string | boolean) => void;
  linkable?: boolean;
}) => {
  if (control.kind === 'float' || control.kind === 'pfloat' || control.kind === 'number') {
    return (
      <Continuous
        control={control}
        pending={pending}
        linkable={linkable}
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

const GroupSection = ({
  group,
  pending,
  onChange,
  onToggle,
  linkable = false,
}: {
  group: ControlGroup;
  pending: Set<string>;
  onChange: (id: string, value: number | string | boolean) => void;
  onToggle: (id: string, value: boolean) => void;
  linkable?: boolean;
}) => {
  const typeControl = group.controls.find(
    (control) => control.name === 'type' && control.visible !== false,
  );
  const modelControl = group.controls.find(
    (control) =>
      (control.name === 'model' || control.name === 'pmodel') &&
      control.visible !== false,
  );
  const specialIds = new Set(
    [typeControl?.id, modelControl?.id].filter((id): id is string => Boolean(id)),
  );
  const controls = group.controls.filter((control) => !specialIds.has(control.id));

  return (
    <section className="inspector-group">
      <header className="inspector-group__head">
        <div>
          <span className="section-title">{group.label}</span>
          {(group.itemType === 'module' || group.itemType === 'vfolder_tc') && (
            <span className="inspector-group__kind mono">
              {group.itemType === 'module' ? 'tempo module' : 'switchable group'}
            </span>
          )}
        </div>
        {group.onOffId && (
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={Boolean(group.enabled)}
            onClick={() => onToggle(group.onOffId!, !group.enabled)}
          >
            <span className="switch__track">
              <span className="switch__thumb" />
            </span>
            <span>{group.enabled ? 'On' : 'Off'}</span>
          </button>
        )}
      </header>
      {typeControl && modelControl && (typeControl.options?.length ?? 0) > 1 && (
        <div className="inspector-group__model">
          <Segmented
            label={typeControl.label}
            value={String(typeControl.value)}
            options={typeControl.options ?? []}
            pending={pending.has(typeControl.id)}
            onChange={(value) => onChange(typeControl.id, value)}
            className="inspector__type--group"
          />
          <label className="control-select inspector__model inspector__model--group">
            <span className="field-label">
              Model
              <span className="mono">{(modelControl.options ?? []).length} loaded</span>
            </span>
            <select
              className="select inspector__model-select"
              value={String(modelControl.value ?? '')}
              onChange={(event) => onChange(modelControl.id, event.target.value)}
            >
              {(modelControl.options ?? []).map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {group.modeOptions && group.modePath && (
        <label className="control-select inspector-group__mode">
          <span className="field-label">Mode</span>
          <select
            className="select"
            value={group.modeValue ?? group.modeOptions[0]?.value}
            onChange={(event) => onChange(group.modePath!, event.target.value)}
          >
            {group.modeOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="control-grid control-grid--group">
        {controls.map((control) => (
          <ControlField
            key={control.id}
            control={control}
            pending={pending.has(control.id)}
            linkable={linkable}
            onChange={(value) => onChange(control.id, value)}
          />
        ))}
      </div>
      {group.groups?.map((nested) => (
        <GroupSection
          key={nested.id}
          group={nested}
          pending={pending}
          onChange={onChange}
          onToggle={onToggle}
          linkable={linkable}
        />
      ))}
    </section>
  );
};

export const Inspector = ({
  mobile = false,
  onBack,
}: {
  mobile?: boolean;
  onBack?: () => void;
} = {}) => {
  const block = useAppStore((state) => state.blocks.find((item) => item.id === state.selectedBlockId));
  const blocks = useAppStore((state) => state.blocks);
  const pending = new Set(useAppStore((state) => state.pending));
  const setControl = useAppStore((state) => state.setControl);
  const setBlockModel = useAppStore((state) => state.setBlockModel);
  const toggleBlock = useAppStore((state) => state.toggleBlock);
  const setLink = useAppStore((state) => state.setLink);
  const removeBlock = useAppStore((state) => state.removeBlock);
  const replaceBlock = useAppStore((state) => state.replaceBlock);
  const availableBlocks = useAppStore((state) => state.availableBlocks);
  const setView = useAppStore((state) => state.setView);
  const edited = useAppStore((state) => state.save.edited);
  const saving = useAppStore((state) => state.save.saving);

  if (!block) {
    return (
      <section className={`inspector panel inspector--empty${mobile ? ' inspector--mobile' : ''}`}>
        {onBack && (
          <button
            type="button"
            className="btn btn--sm inspector__back-btn"
            onClick={onBack}
          >
            <ChevronLeft size={14} /> All blocks
          </button>
        )}
        <Boxes size={26} aria-hidden="true" />
        <h2>Select a block</h2>
        <p>The inspector follows the chain: choose a pedal to edit its controls here.</p>
      </section>
    );
  }

  const index = blocks.findIndex((item) => item.id === block.id);
  const previous = index > 0 ? blocks[index - 1] : undefined;
  const modelControl = block.modelControlId
    ? block.controls.find((control) => control.id === block.modelControlId)
    : undefined;
  const typeControl = block.controls.find(
    (control) => control.name === 'type' && control.visible !== false,
  );
  const typeOptions = typeControl?.options ?? [];
  const showType = Boolean(typeControl && typeOptions.length > 1);
  const replacementOptions = availableBlocks.filter(
    (item) =>
      item.id !== block.id &&
      !blocks.some((existing) => existing.id === item.id || existing.label === item.label),
  );
  const parametricEq = parametricEqModel(block);
  const visibleGroups = block.groups.filter(
    (group) => group.id !== parametricEq?.group.id,
  );
  const linkable = !isParametricEqBlock(block);

  const toggleGroup = (id: string, value: boolean) => {
    if (id.endsWith('on_off')) {
      setControl(id, value ? 'ON' : 'OFF');
      return;
    }
    setControl(id, value);
  };

  return (
    <section
      className={`inspector panel${mobile ? ' inspector--mobile' : ''}`}
      aria-label={`${block.label} inspector`}
    >
      <header className="inspector__head">
        <div className="inspector__identity">
          {onBack && (
            <button
              type="button"
              className="icon-btn inspector__back-btn"
              aria-label="Back to signal chain"
              title="Back to signal chain"
              onClick={onBack}
            >
              <ChevronLeft size={16} />
            </button>
          )}
          <span className={`inspector__badge inspector__badge--${block.family}`}>
            {familyLabel[block.family]}
          </span>
          <div>
            <h2 className="inspector__title">{block.label}</h2>
            <p className="inspector__sub">
              {block.controls.length + block.groups.length} controls
              {block.fixed && ' · fixed slot'}
            </p>
          </div>
        </div>
        <div className="inspector__head-actions">
          <BlockPresetsMenu block={block} />
          <button
            type="button"
            className="btn btn--sm"
            aria-pressed={block.on}
            onClick={() => toggleBlock(block.id)}
          >
            <span className={`led ${block.on ? 'led--on' : 'led--off'}`} aria-hidden="true" />
            {block.on ? 'On' : 'Off'}
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type="button" className="icon-btn" aria-label="Block actions">
                <MoreHorizontal size={16} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" sideOffset={6} align="end">
                <DropdownMenu.Item
                  className="menu__item"
                  onSelect={() => {
                    if (block.fixed) return;
                    removeBlock(block.id);
                  }}
                  disabled={block.fixed}
                >
                  <span>
                    <strong>Remove from chain</strong>
                    <small>{block.fixed ? 'Fixed slots cannot be removed' : 'Undo is available'}</small>
                  </span>
                  <Trash2 size={12} />
                </DropdownMenu.Item>
                <DropdownMenu.Sub>
                  <DropdownMenu.SubTrigger
                    className="menu__item"
                    disabled={block.fixed || replacementOptions.length === 0}
                  >
                    <span>
                      <strong>Replace with</strong>
                      <small>
                        {block.fixed
                          ? 'Fixed slots cannot be replaced'
                          : replacementOptions.length === 0
                            ? 'No other blocks available'
                            : 'Swap this block in one action'}
                      </small>
                    </span>
                    <Replace size={12} />
                  </DropdownMenu.SubTrigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.SubContent
                      className="menu menu--sub"
                      sideOffset={6}
                      alignOffset={-4}
                    >
                      {replacementOptions.map((item) => (
                        <DropdownMenu.Item
                          key={item.id}
                          className="menu__item"
                          onSelect={() => replaceBlock(block.id, item.id)}
                        >
                          <span>
                            <strong>{item.label}</strong>
                            <small>{item.desc || 'Available block'}</small>
                          </span>
                        </DropdownMenu.Item>
                      ))}
                    </DropdownMenu.SubContent>
                  </DropdownMenu.Portal>
                </DropdownMenu.Sub>
                <DropdownMenu.Item
                  className="menu__item"
                  onSelect={() => setLink(block.id, block.link !== 'parallel')}
                >
                  <span>
                    <strong>Link {block.link === 'parallel' ? 'series' : 'parallel'}</strong>
                    <small>Current: {block.link}</small>
                  </span>
                  <ArrowLeftRight size={12} />
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </header>

      {(showType || block.modelOptions) && (
        <div className="inspector__selectors">
          {showType && typeControl && (
            <Segmented
              label={typeControl.label}
              value={String(typeControl.value)}
              options={typeOptions}
              pending={pending.has(typeControl.id)}
              onChange={(value) => setControl(typeControl.id, value)}
            />
          )}
          {block.modelOptions && (
            <div className="inspector__model">
              <label className="field-label" htmlFor={`model-${block.id}`}>
                Model
                <span className="mono">{block.modelOptions.length} loaded</span>
              </label>
              <select
                id={`model-${block.id}`}
                className="select inspector__model-select"
                value={block.model}
                onChange={(event) => setBlockModel(block.id, event.target.value)}
              >
                {block.modelOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {block.family === 'amp' && !mobile && !isMobileRuntime() && (
        <button type="button" className="inspector__focus" onClick={() => setView('amp')}>
          <Boxes size={13} />
          Open amp room
          <span className="kbd">Enter</span>
        </button>
      )}

      <div className="control-grid">
        {block.controls
          .filter(
            (control) =>
              control.id !== block.modelControlId &&
              control.id !== typeControl?.id &&
              control.visible !== false,
          )
          .map((control) => (
            <ControlField
              key={control.id}
              control={control}
              pending={pending.has(control.id)}
              linkable={linkable}
              onChange={(value) => setControl(control.id, value)}
            />
          ))}
        {modelControl && (
          <ControlField
            key={modelControl.id}
            control={modelControl}
            pending={pending.has(modelControl.id)}
            linkable={linkable}
            onChange={(value) => setControl(modelControl.id, value)}
          />
        )}
      </div>

      {parametricEq && <ParametricEqPanel block={block} />}

      {visibleGroups.map((group) => (
        <GroupSection
          key={group.id}
          group={group}
          pending={pending}
          onChange={(id, value) => setControl(id, value)}
          onToggle={toggleGroup}
          linkable={linkable}
        />
      ))}

      <footer className="inspector__foot">
        <div className="inspector__routing">
          <span className="field-label">Routing</span>
          <div className="segmented" role="group" aria-label="Chain link">
            <button
              type="button"
              aria-pressed={block.link === 'series'}
              onClick={() => setLink(block.id, false)}
            >
              Series
            </button>
            <button
              type="button"
              aria-pressed={block.link === 'parallel'}
              onClick={() => setLink(block.id, true)}
            >
              Parallel
            </button>
          </div>
          <span className="hint">
            {previous ? `after ${previous.shortName}` : 'first in chain'}
          </span>
        </div>
        <div className="inspector__state">
          {edited ? (
            <span className="inspector__edited">
              <Unlock size={11} />
              {saving ? 'Saving…' : 'Edited · Ctrl+S to save'}
            </span>
          ) : (
            <span className="chip chip--good">Saved</span>
          )}
        </div>
      </footer>
    </section>
  );
};
