import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useAppStore } from '../../stores/useAppStore';
import type { MidiController, MidiLink, MidiScope, MidiTarget } from '../../types';

const occupiedLinks = (controller: MidiController): MidiLink[] =>
  controller.links.filter((link) => link.path !== null);

const linkCount = (controller: MidiController): number => occupiedLinks(controller).length;

const pathLeaf = (path: string | null): string => {
  if (!path) return 'unknown';
  const parts = path.split('\\').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
};

const linkLabel = (link: MidiLink): string =>
  link.target ? `${link.target.block} · ${link.target.label}` : pathLeaf(link.path);

const stateCopy = (link: MidiLink): { text: string; danger: boolean } | null => {
  switch (link.state) {
    case 'inactive':
      return { text: link.detail ?? 'Not in this preset', danger: false };
    case 'unsupported':
      return { text: 'Not linkable in this version', danger: false };
    case 'missing':
      return {
        text: `Missing: ${link.detail ?? link.target?.label ?? pathLeaf(link.path)}`,
        danger: true,
      };
    default:
      return null;
  }
};

const initialScope = (midiScope: MidiScope | undefined, presetName: string): MidiScope =>
  midiScope ?? (presetName ? 'preset' : 'global');

const TargetPicker = ({
  controller,
  linkTargets,
  full,
  onSelect,
}: {
  controller: MidiController;
  linkTargets: MidiTarget[];
  full: boolean;
  onSelect: (target: MidiTarget) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const linked = new Set(occupiedLinks(controller).map((link) => link.path));
  const normalized = query.trim().toLowerCase();

  // Start each picker session from a clean search.
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const groups = new Map<string, MidiTarget[]>();
  for (const target of linkTargets) {
    const haystack = `${target.block} ${target.label} ${target.path}`.toLowerCase();
    if (normalized && !haystack.includes(normalized)) continue;
    const list = groups.get(target.block) ?? [];
    list.push(target);
    groups.set(target.block, list);
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" className="btn btn--sm midi-link-add" disabled={full}>
          + Add link
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Content className="dialog-content midi-picker-dialog">
          <Dialog.Title className="midi-picker__title">
            Add a link to {controller.label}
          </Dialog.Title>
          <Dialog.Description className="hint midi-picker__subtitle">
            Choose a continuous parameter, grouped by block.
          </Dialog.Description>
          <div className="midi-picker__search">
            <Search size={13} aria-hidden="true" />
            <input
              className="input"
              value={query}
              placeholder="Search blocks and controls"
              aria-label="Search link targets"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="midi-picker__list">
            {groups.size === 0 ? (
              <p className="hint">No matching targets.</p>
            ) : (
              [...groups.entries()].map(([block, targets]) => (
                <div key={block} className="midi-picker__group">
                  <span className="midi-picker__block">{block}</span>
                  {targets.map((target) => {
                    const already = linked.has(target.path);
                    return (
                      <button
                        key={target.path}
                        type="button"
                        className="midi-picker__item"
                        data-target-path={target.path}
                        disabled={already}
                        onClick={() => {
                          setOpen(false);
                          onSelect(target);
                        }}
                      >
                        <span className="midi-picker__label">{target.label}</span>
                        <span className="mono midi-picker__path">{target.path}</span>
                        {already && <span className="midi-picker__linked">Already linked</span>}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
          <div className="midi-picker__foot">
            <Dialog.Close asChild>
              <button type="button" className="btn btn--sm btn--ghost">
                Cancel
              </button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

const LinkRow = ({
  controller,
  link,
  setControllerLink,
  setControllerRange,
}: {
  controller: MidiController;
  link: MidiLink;
  setControllerLink: (path: string, slot: number, target: string | null) => void;
  setControllerRange: (path: string, slot: number, min: number, max: number) => void;
}) => {
  const copy = stateCopy(link);
  const editableRange = link.state === 'active' || link.state === 'inactive';
  const [draft, setDraft] = useState({ min: link.min, max: link.max });
  const draftRef = useRef(draft);
  const draggingRef = useRef(false);

  // When a fresh snapshot changes the stored range (and we are not mid-drag),
  // adopt it so the sliders never render a stale cached value.
  useEffect(() => {
    if (!draggingRef.current) {
      draftRef.current = { min: link.min, max: link.max };
      setDraft({ min: link.min, max: link.max });
    }
  }, [link.min, link.max]);

  const update = (patch: Partial<{ min: number; max: number }>) => {
    draggingRef.current = true;
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
  };

  // Commit the pending range once, on pointer/keyboard release or focus loss.
  const commit = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setControllerRange(controller.path, link.slot, draftRef.current.min, draftRef.current.max);
  };

  return (
    <li className={`midi-link${copy?.danger ? ' midi-link--danger' : ''}`}>
      <div className="midi-link__head">
        <span className="midi-link__label">{linkLabel(link)}</span>
        <button
          type="button"
          className="icon-btn icon-btn--danger midi-link__remove"
          aria-label={`Remove ${linkLabel(link)}`}
          onClick={() => setControllerLink(controller.path, link.slot, null)}
        >
          <X size={14} />
        </button>
      </div>
      <span className="mono midi-link__path">{link.path}</span>
      {copy && (
        <span className={`midi-link__state${copy.danger ? ' midi-link__state--danger' : ''}`}>
          {copy.text}
        </span>
      )}
      {editableRange && (
        <div className="midi-link__ranges">
          <label className="midi-link__range">
            <span className="field-label">Min</span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(draft.min)}
              aria-label={`${linkLabel(link)} minimum`}
              aria-valuetext={`${Math.round(draft.min)}%`}
              onChange={(event) => update({ min: Number(event.target.value) })}
              onPointerUp={commit}
              onKeyUp={commit}
              onBlur={commit}
            />
            <span className="midi-link__range-value">{Math.round(draft.min)}%</span>
          </label>
          <label className="midi-link__range">
            <span className="field-label">Max</span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(draft.max)}
              aria-label={`${linkLabel(link)} maximum`}
              aria-valuetext={`${Math.round(draft.max)}%`}
              onChange={(event) => update({ max: Number(event.target.value) })}
              onPointerUp={commit}
              onKeyUp={commit}
              onBlur={commit}
            />
            <span className="midi-link__range-value">{Math.round(draft.max)}%</span>
          </label>
        </div>
      )}
    </li>
  );
};

const ControllerCard = ({
  controller,
  linkTargets,
  setControllerSource,
  setControllerAddress,
  setControllerLearn,
  setControllerLink,
  setControllerRange,
}: {
  controller: MidiController;
  linkTargets: MidiTarget[];
  setControllerSource: (path: string, source: string) => void;
  setControllerAddress: (path: string, value: number) => void;
  setControllerLearn: (path: string, on: boolean) => void;
  setControllerLink: (path: string, slot: number, target: string | null) => void;
  setControllerRange: (path: string, slot: number, min: number, max: number) => void;
}) => {
  const isMidiCc = controller.source === 'MIDI CC';
  const occupied = occupiedLinks(controller);
  const full = occupied.length >= 3;
  const options = controller.sourceOptions.length ? controller.sourceOptions : ['Ctrl', 'MIDI CC'];
  const meterLabel = isMidiCc ? 'Live' : 'Expression';
  const position = controller.position;
  const addressValue =
    typeof controller.address?.value === 'number' ? controller.address.value : 32;

  const selectTarget = (target: MidiTarget) => {
    const empty = [1, 2, 3].find((slot) => !occupied.some((link) => link.slot === slot));
    if (empty == null) return;
    setControllerLink(controller.path, empty, target.path);
  };

  return (
    <section className="midi-card" data-controller-path={controller.path} aria-label={controller.label}>
      <header className="midi-card__head">
        <h3 className="midi-card__title">{controller.label}</h3>
        <span className="chip">{controller.scope}</span>
        <span className="chip">{controller.source}</span>
        <span className="chip midi-card__links">{linkCount(controller)} / 3 links</span>
      </header>

      <div className="midi-card__source">
        <span className="field-label">Source</span>
        <div className="segmented segmented--fill" role="group" aria-label={`${controller.label} source`}>
          {options.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={option === controller.source}
              onClick={() => {
                if (option !== controller.source) setControllerSource(controller.path, option);
              }}
            >
              {option}
            </button>
          ))}
        </div>
      </div>

      {isMidiCc && (
        <div className="midi-card__address">
          <span className="field-label">Address</span>
          {controller.learn ? (
            <span className="midi-card__waiting" aria-live="polite">
              waiting…
            </span>
          ) : (
            <input
              type="number"
              className="input input--mono"
              min={32}
              max={127}
              step={1}
              value={addressValue}
              aria-label={`${controller.label} address`}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value) && value >= 32 && value <= 127) {
                  setControllerAddress(controller.path, value);
                }
              }}
            />
          )}
          <button
            type="button"
            className={`btn btn--sm midi-card__learn${controller.learn ? ' midi-card__learn--on' : ''}`}
            aria-pressed={controller.learn}
            onClick={() => setControllerLearn(controller.path, !controller.learn)}
          >
            {controller.learn ? 'Stop learn' : 'Learn'}
          </button>
        </div>
      )}

      {controller.learn && (
        <p className="midi-card__learn-status" aria-live="polite">
          Waiting for the first MIDI CC
        </p>
      )}

      {position != null && (
        <div className="midi-card__meter">
          <span className="field-label">{meterLabel}</span>
          <div
            className="midi-card__meter-track"
            role="meter"
            aria-label={`${controller.label} ${meterLabel.toLowerCase()}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(position)}
          >
            <span
              className="midi-card__meter-fill"
              style={{ width: `${Math.max(0, Math.min(100, position))}%` }}
            />
          </div>
          <span className="midi-card__meter-value">{Math.round(position)}%</span>
        </div>
      )}

      <ul className="midi-links">
        {occupied.map((link) => (
          <LinkRow
            key={link.slot}
            controller={controller}
            link={link}
            setControllerLink={setControllerLink}
            setControllerRange={setControllerRange}
          />
        ))}
      </ul>

      <TargetPicker
        controller={controller}
        linkTargets={linkTargets}
        full={full}
        onSelect={selectTarget}
      />
    </section>
  );
};

export const MidiControllersDrawer = () => {
  const open = useAppStore((state) => state.midiControllersOpen);
  const midiScope = useAppStore((state) => state.midiScope);
  const presetName = useAppStore((state) => state.preset.current);
  const midi = useAppStore((state) => state.midi);
  const returnFocus = useAppStore((state) => state.midiControllersReturnFocus);
  const setReturnFocus = useAppStore((state) => state.setMidiControllersReturnFocus);
  const setMidiControllersOpen = useAppStore((state) => state.setMidiControllersOpen);
  const setControllerSource = useAppStore((state) => state.setControllerSource);
  const setControllerAddress = useAppStore((state) => state.setControllerAddress);
  const setControllerLearn = useAppStore((state) => state.setControllerLearn);
  const setControllerLink = useAppStore((state) => state.setControllerLink);
  const setControllerRange = useAppStore((state) => state.setControllerRange);

  const [scope, setScope] = useState<MidiScope>(() => initialScope(midiScope, presetName));

  // Re-sync the scope when the drawer opens again (e.g. via the Master strip
  // entry point or Settings), honouring an explicit midiScope or the preset.
  useEffect(() => {
    if (open) {
      const state = useAppStore.getState();
      setScope(state.midiScope ?? (state.preset.current ? 'preset' : 'global'));
    }
  }, [open]);

  const stopLearn = () => {
    for (const controller of midi.controllers) {
      if (controller.learn) setControllerLearn(controller.path, false);
    }
  };

  const switchScope = (next: MidiScope) => {
    if (scope === next) return;
    // Leaving a scope hides its cards, so never leave a pedal learning.
    stopLearn();
    setScope(next);
  };

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setMidiControllersOpen(true);
      return;
    }
    stopLearn();
    setMidiControllersOpen(false);
  };

  const scoped = midi.controllers.filter((controller) => controller.scope === scope);

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className="activity-drawer midi-drawer"
          onCloseAutoFocus={(event) => {
            // The drawer is opened imperatively from the Master strip, Settings,
            // or the Inspector link menu. Restore focus to the actual opener and
            // fall back to a visible Master button only when it is gone.
            const stored =
              returnFocus?.isConnected && returnFocus.getClientRects().length > 0
                ? returnFocus
                : null;
            const trigger =
              stored ??
              Array.from(
                document.querySelectorAll<HTMLElement>('[aria-label^="Controllers"]'),
              ).find((element) => element.getClientRects().length > 0) ??
              null;
            setReturnFocus(null);
            if (trigger) {
              event.preventDefault();
              trigger.focus();
            }
          }}
        >
          <header className="midi-drawer__head">
            <div>
              <Dialog.Title className="dialog-title">Controllers</Dialog.Title>
              <Dialog.Description className="hint">
                Sources, learn, and parameter links. The pedal performs the learn.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="icon-btn" aria-label="Close controllers">
                <X size={17} />
              </button>
            </Dialog.Close>
          </header>

          <div className="midi-tabs" role="tablist" aria-label="Controller scope">
            <button
              type="button"
              role="tab"
              id="midi-tab-preset"
              aria-selected={scope === 'preset'}
              aria-controls="midi-panel-preset"
              onClick={() => switchScope('preset')}
            >
              This preset
            </button>
            <button
              type="button"
              role="tab"
              id="midi-tab-global"
              aria-selected={scope === 'global'}
              aria-controls="midi-panel-global"
              onClick={() => switchScope('global')}
            >
              Global
            </button>
          </div>

          <div
            role="tabpanel"
            id={`midi-panel-${scope}`}
            aria-labelledby={`midi-tab-${scope}`}
            className="midi-drawer__body"
          >
            {scope === 'preset' && presetName ? (
              <p className="midi-banner">
                Preset controller changes are saved with “{presetName}” and mark it edited.
              </p>
            ) : scope === 'global' ? (
              <p className="midi-banner">
                Global controllers apply to every preset. Links to blocks that are not in the
                current preset stay stored but do nothing.
              </p>
            ) : null}

            {scope === 'preset' && !presetName ? (
              <p className="midi-empty">Select a preset to edit its controllers</p>
            ) : scoped.length === 0 ? (
              <p className="midi-empty">This firmware does not expose assignable controllers.</p>
            ) : (
              scoped.map((controller) => (
                <ControllerCard
                  key={controller.path}
                  controller={controller}
                  linkTargets={midi.linkTargets}
                  setControllerSource={setControllerSource}
                  setControllerAddress={setControllerAddress}
                  setControllerLearn={setControllerLearn}
                  setControllerLink={setControllerLink}
                  setControllerRange={setControllerRange}
                />
              ))
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
