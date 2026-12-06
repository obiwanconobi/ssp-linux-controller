import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle, Search, X } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../../stores/useAppStore';
import { bankLabel, fallbackCount, slotName } from '../../lib/midiFormat';

const SLOT_COUNT = 60;
const BANKS = 20;
const CELLS_PER_BANK = 3;

const sameEntries = (a: number[], b: number[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const isEmptySlot = (names: string[], slot: number): boolean => {
  const name = slot < names.length ? names[slot] : '';
  return !name || !name.trim();
};

const identityMap = (): number[] => Array.from({ length: SLOT_COUNT }, (_, index) => index);

export const MidiPcDialog = () => {
  const open = useAppStore((state) => state.midiPcOpen);
  const returnFocus = useAppStore((state) => state.midiPcReturnFocus);
  const setReturnFocus = useAppStore((state) => state.setMidiPcReturnFocus);
  const setMidiPcOpen = useAppStore((state) => state.setMidiPcOpen);
  const pcMap = useAppStore((state) => state.midi.pcMap);
  const names = useAppStore((state) => state.preset.names);
  const applyMidiPcMap = useAppStore((state) => state.applyMidiPcMap);

  const [base, setBase] = useState<number[] | null>(null);
  const [draft, setDraft] = useState<number[] | null>(null);
  const [conflict, setConflict] = useState<number[] | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [picker, setPicker] = useState<number | null>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [applying, setApplying] = useState(false);
  const cellRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const entries = pcMap?.entries;
  const valid = pcMap != null && entries != null && entries.length === SLOT_COUNT;
  const dirty = base !== null && draft !== null && !sameEntries(base, draft);

  // Keep the dirty flag available to the snapshot re-seed effect without
  // re-running it on every keystroke.
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  });

  // Seed from the snapshot when the dialog opens, and re-seed from a fresh
  // snapshot while it is open only when the user has no local edits. A dirty
  // draft is never overwritten by an incoming snapshot.
  useEffect(() => {
    if (!open) return;
    if (!valid || !entries) {
      setBase(null);
      setDraft(null);
      setConflict(null);
      return;
    }
    if (dirtyRef.current) return;
    setBase([...entries]);
    setDraft([...entries]);
    setConflict(null);
  }, [open, valid, entries]);

  // Reset transient state when the dialog closes.
  useEffect(() => {
    if (!open) {
      setPicker(null);
      setConfirmDiscard(false);
      setConflict(null);
      setPickerQuery('');
    }
  }, [open]);

  const assignedPcs = useMemo(() => {
    const map = new Map<number, number[]>();
    if (!draft) return map;
    draft.forEach((slot, pc) => {
      const list = map.get(slot) ?? [];
      list.push(pc);
      map.set(slot, list);
    });
    return map;
  }, [draft]);

  const fallback = useMemo(() => fallbackCount(draft ?? []), [draft]);

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setMidiPcOpen(true);
      return;
    }
    if (dirty) {
      setConfirmDiscard((already) => {
        if (already) return false;
        return true;
      });
      return;
    }
    setMidiPcOpen(false);
  };

  const discard = () => {
    setDraft(base ? [...base] : null);
    setConfirmDiscard(false);
    setConflict(null);
  };

  const confirmAndClose = () => {
    setDraft(base ? [...base] : null);
    setConfirmDiscard(false);
    setConflict(null);
    setMidiPcOpen(false);
  };

  const selectPreset = (slot: number) => {
    if (picker == null) return;
    setDraft((prev) => {
      if (!prev) return prev;
      const next = [...prev];
      next[picker] = slot;
      return next;
    });
    setPicker(null);
    setPickerQuery('');
  };

  const runApply = async (nextDraft: number[], expectedBase: number[] | null, force: boolean) => {
    setApplying(true);
    try {
      const result = await applyMidiPcMap(nextDraft, expectedBase, force);
      if (!result || result.status === 'applied') {
        setBase([...nextDraft]);
        setConflict(null);
      } else {
        setConflict([...result.current]);
      }
    } catch {
      // The store already notified the user. Keep base/draft untouched so the
      // dialog stays dirty and open for a retry; only a demo `null` is success.
    } finally {
      setApplying(false);
    }
  };

  const resetToSlotOrder = () => setDraft(identityMap());

  const applyDisabled = !valid || !dirty || conflict !== null || applying;

  const grid = (
    <div className="midi-pc__grid" role="group" aria-label="Program change map">
      {Array.from({ length: BANKS }, (_, bank) => (
        <Fragment key={bank}>
          <span className="midi-pc__bank" aria-hidden="true">
            {String(bank + 1).padStart(2, '0')}
          </span>
          {Array.from({ length: CELLS_PER_BANK }, (_, offset) => {
            const pc = bank * CELLS_PER_BANK + offset;
            const slot = draft ? draft[pc] : pc;
            const name = slotName(names, slot);
            const empty = isEmptySlot(names, slot);
            const edited = draft !== null && base !== null && draft[pc] !== base[pc];
            return (
              <button
                key={pc}
                ref={(el) => {
                  cellRefs.current[pc] = el;
                }}
                type="button"
                data-pc={pc}
                className={`midi-pc__cell${empty ? ' midi-pc__cell--empty' : ''}${
                  edited ? ' midi-pc__cell--edited' : ''
                }`}
                aria-label={`PC ${pc}, ${bankLabel(pc)}, ${name}`}
                onClick={() => setPicker(pc)}
                onKeyDown={(event) => {
                  let next = pc;
                  if (event.key === 'ArrowRight') next = pc + 1;
                  else if (event.key === 'ArrowLeft') next = pc - 1;
                  else if (event.key === 'ArrowDown') next = pc + CELLS_PER_BANK;
                  else if (event.key === 'ArrowUp') next = pc - CELLS_PER_BANK;
                  else return;
                  event.preventDefault();
                  if (next >= 0 && next < SLOT_COUNT) cellRefs.current[next]?.focus();
                }}
              >
                <span className="midi-pc__cell-pc mono">PC {pc}, </span>
                <span className="midi-pc__cell-bank mono">{bankLabel(pc)}, </span>
                <span className="midi-pc__name">{name}</span>
              </button>
            );
          })}
        </Fragment>
      ))}
    </div>
  );

  const pickerItems = useMemo(() => {
    if (picker == null) return [];
    const query = pickerQuery.trim().toLowerCase();
    return Array.from({ length: SLOT_COUNT }, (_, slot) => ({ slot })).filter(({ slot }) => {
      if (!query) return true;
      const haystack = `${slotName(names, slot)} ${bankLabel(slot)}`.toLowerCase();
      return haystack.includes(query);
    });
  }, [picker, pickerQuery, names]);

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className="dialog-content dialog-content--wide midi-pc-dialog"
          onCloseAutoFocus={(event) => {
            // The dialog is opened from a patch-actions menu item, which unmounts
            // when the menu closes. Prefer the opener captured by the visible
            // PresetRail instance (Board has a hidden rail below 860px); fall back
            // to a visible patch-actions button only when that opener is gone.
            const stored =
              returnFocus?.isConnected && returnFocus.getClientRects().length > 0
                ? returnFocus
                : null;
            const trigger =
              stored ??
              Array.from(
                document.querySelectorAll<HTMLElement>('[aria-label="Patch actions"]'),
              ).find((element) => element.getClientRects().length > 0) ??
              null;
            setReturnFocus(null);
            if (trigger) {
              event.preventDefault();
              trigger.focus();
            }
          }}
        >
          <header className="midi-pc__head">
            <div>
              <Dialog.Title className="dialog-title">Program change map</Dialog.Title>
              <Dialog.Description className="hint">
                PC 0 recalls 01A, PC 59 recalls 20C. The pedal has 60 slots in 20 banks of 3.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="icon-btn" aria-label="Close program change map">
                <X size={16} />
              </button>
            </Dialog.Close>
          </header>

          {!valid ? (
            <div className="midi-pc__body">
              <div className="midi-pc__error" role="alert">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>
                  The pedal does not expose a program change map. Firmware without a 60-entry{' '}
                  <span className="mono">root\cpst</span> array cannot be edited here.
                </span>
              </div>
            </div>
          ) : (
            <>
              <div className="midi-pc__summary">
                <span className="chip">{SLOT_COUNT} entries</span>
                {fallback > 0 && (
                  <span className="chip midi-pc__chip-warn">
                    <AlertTriangle size={11} aria-hidden="true" /> {fallback} PCs fall back
                  </span>
                )}
              </div>

              {grid}

              {conflict && (
                <div className="midi-pc__conflict" role="alert">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <div className="midi-pc__conflict-body">
                    <strong>The PC map changed on the pedal</strong>
                    <span>Your draft was not written. Choose how to proceed.</span>
                  </div>
                  <div className="midi-pc__conflict-actions">
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => {
                        setBase([...conflict]);
                        setDraft([...conflict]);
                        setConflict(null);
                      }}
                    >
                      Reload from pedal
                    </button>
                    <button
                      type="button"
                      className="btn btn--sm btn--danger"
                      onClick={() => void runApply(draft!, null, true)}
                    >
                      Overwrite
                    </button>
                  </div>
                </div>
              )}

              {confirmDiscard && (
                <div className="midi-pc__conflict" role="alert">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <div className="midi-pc__conflict-body">
                    <strong>Discard change to the PC map?</strong>
                    <span>Your edits will be lost.</span>
                  </div>
                  <div className="midi-pc__conflict-actions">
                    <button type="button" className="btn btn--sm" onClick={confirmAndClose}>
                      Discard change
                    </button>
                    <button
                      type="button"
                      className="btn btn--sm btn--primary"
                      onClick={() => setConfirmDiscard(false)}
                    >
                      Keep editing
                    </button>
                  </div>
                </div>
              )}

              <div className="midi-pc__foot">
                <div className="midi-pc__foot-actions">
                  <button type="button" className="btn btn--sm" onClick={resetToSlotOrder}>
                    Reset to slot order
                  </button>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={!dirty || applying}
                    onClick={discard}
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    className="btn btn--sm btn--primary"
                    disabled={applyDisabled}
                    onClick={() => draft && void runApply(draft, base, false)}
                  >
                    Apply map
                  </button>
                </div>
                <span className="hint midi-pc__foot-note">
                  Apply writes one 60-entry array after read-modify-write validation.
                </span>
              </div>
            </>
          )}

          <Dialog.Root open={picker !== null} onOpenChange={(next) => !next && setPicker(null)}>
            <Dialog.Portal>
              <Dialog.Overlay className="dialog-overlay" />
              <Dialog.Content
                className="dialog-content midi-pc-picker"
                aria-describedby={undefined}
              >
                <Dialog.Title className="midi-pc-picker__title">
                  {picker != null
                    ? `Preset for PC ${picker} · ${bankLabel(picker)}`
                    : 'Choose a preset'}
                </Dialog.Title>
                <div className="midi-pc-picker__search">
                  <Search size={13} aria-hidden="true" />
                  <input
                    className="input"
                    value={pickerQuery}
                    placeholder="Search presets"
                    aria-label="Search presets"
                    onChange={(event) => setPickerQuery(event.target.value)}
                  />
                </div>
                <div className="midi-pc-picker__list">
                  {pickerItems.length === 0 ? (
                    <p className="hint">No matching presets.</p>
                  ) : (
                    pickerItems.map(({ slot }) => {
                      const others = (assignedPcs.get(slot) ?? []).filter((pc) => pc !== picker);
                      const name = slotName(names, slot);
                      return (
                        <button
                          key={slot}
                          type="button"
                          data-slot={slot}
                          className="midi-pc-picker__item"
                          onClick={() => selectPreset(slot)}
                        >
                          <span className="mono midi-pc-picker__bank">{bankLabel(slot)}</span>
                          <span className="midi-pc-picker__name">{name}</span>
                          {others.length > 0 && (
                            <span className="midi-pc-picker__also">Also on PC {others[0]}</span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
