import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle, Check, Download, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { formatBytes } from '../../data/demoDevice';
import type { Tone3000Model, Tone3000Tone } from '../../data/tone3000';
import type { LibraryList } from '../../types';

interface Tone3000SlotPickerProps {
  open: boolean;
  tone: Tone3000Tone | null;
  model: Tone3000Model | null;
  lists: LibraryList[];
  onClose: () => void;
  onConfirm: (target: string, slot: number) => void;
  onSaveOnly: () => void;
}

const targetListsFor = (model: Tone3000Model | null, lists: LibraryList[]): LibraryList[] => {
  if (!model) return [];
  if (model.format === 'ir') {
    return lists.filter((list) => list.kind === 'ir');
  }
  return lists.filter(
    (list) => list.kind === 'nam' && (list.id === 'nam_amp' || list.id === 'nam_drive'),
  );
};

const firstFreeSlot = (list: LibraryList | undefined): number =>
  list?.slots.find((slot) => !slot.used)?.index ?? list?.slots[0]?.index ?? 0;

export const Tone3000SlotPicker = ({
  open,
  tone,
  model,
  lists,
  onClose,
  onConfirm,
  onSaveOnly,
}: Tone3000SlotPickerProps) => {
  const targets = useMemo(() => targetListsFor(model, lists), [model, lists]);
  const [targetId, setTargetId] = useState('');
  const [slot, setSlot] = useState(0);

  useEffect(() => {
    if (!open) return;
    const first = targets[0];
    setTargetId(first?.id ?? '');
    setSlot(firstFreeSlot(first));
    // Device polling replaces `lists` while the dialog is open; only reset
    // the destination when the picker opens for a different model.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, model?.id]);

  const target = targets.find((item) => item.id === targetId) ?? targets[0];
  const slotInfo = target?.slots.find((item) => item.index === slot);
  const isNam = model?.format === 'nam';
  const tooLarge = Boolean(isNam && target && model && model.sizeBytes > target.slotSize);
  const canDownload = Boolean(target && model && !tooLarge);

  if (!open || !tone || !model) return null;

  const title = isNam ? 'Download NAM capture' : 'Download IR';
  const subtitle = isNam
    ? `${tone.title} · ${model.name.split(' · ').at(-1) ?? model.name} · ${model.architecture} · ${formatBytes(model.sizeBytes)}`
    : `${tone.title} · ${model.name} · 48 kHz · 2048 samples`;

  return (
    <Dialog.Root open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="tone3000-slot-dialog" aria-describedby={undefined}>
          <header className="tone3000-slot-dialog__head">
            <span className="tone3000-mark">T3K</span>
            <div className="tone3000-slot-dialog__title-wrap">
              <Dialog.Title className="tone3000-slot-dialog__title">{title}</Dialog.Title>
              <p className="hint">{subtitle}</p>
            </div>
            {tooLarge ? (
              <span className="chip chip--warn">
                <AlertTriangle size={11} /> Too large
              </span>
            ) : (
              <span className="chip chip--good">
                <Check size={11} /> Fits
              </span>
            )}
            <Dialog.Close asChild>
              <button type="button" className="icon-btn" aria-label="Close slot picker">
                <X size={15} />
              </button>
            </Dialog.Close>
          </header>

          <div className="tone3000-slot-dialog__body">
            {targets.length === 0 && (
              <p className="tone3000-slot-warning">
                <AlertTriangle size={12} /> This firmware does not expose a compatible slot list.
              </p>
            )}

            {targets.length > 1 && (
              <div className="segmented segmented--fill" role="group" aria-label="Slot list">
                {targets.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={target?.id === item.id}
                    onClick={() => {
                      setTargetId(item.id);
                      setSlot(firstFreeSlot(item));
                    }}
                  >
                    {item.label} · {item.slots.length} slots
                  </button>
                ))}
              </div>
            )}

            {target && (
              <>
                <div className="tone3000-slot-grid" role="group" aria-label={`${target.label} slots`}>
                  {target.slots.map((item) => (
                    <button
                      key={item.index}
                      type="button"
                      className={`tone3000-slot${item.used ? ' tone3000-slot--used' : ''}${
                        item.index === slot ? ' tone3000-slot--selected' : ''
                      }`}
                      aria-pressed={item.index === slot}
                      onClick={() => setSlot(item.index)}
                      title={
                        item.used
                          ? `Slot ${item.index + 1} · ${item.name}`
                          : `Slot ${item.index + 1} · free`
                      }
                    >
                      <span className="tone3000-slot__index">
                        {String(item.index + 1).padStart(2, '0')}
                      </span>
                      <span className="tone3000-slot__name">{item.used ? item.name : 'free'}</span>
                    </button>
                  ))}
                </div>
                <div className="tone3000-slot-legend">
                  <span>
                    <span className="tone3000-slot-dot tone3000-slot-dot--used" /> loaded
                  </span>
                  <span>
                    <span className="tone3000-slot-dot tone3000-slot-dot--free" /> free
                  </span>
                  <span>
                    <span className="tone3000-slot-dot tone3000-slot-dot--selected" /> selected
                  </span>
                  <span className="tone3000-slot-legend__meta">
                    {target.label} · {target.slots.length} slots · {formatBytes(target.slotSize)}
                  </span>
                </div>
              </>
            )}

            {tooLarge && (
              <p className="tone3000-slot-warning">
                <AlertTriangle size={12} /> This model is larger than the{' '}
                {target ? formatBytes(target.slotSize) : '1 MiB'} NAM slot. Choose a smaller model or
                save it to the app.
              </p>
            )}

            {slotInfo?.used && !tooLarge && (
              <p className="tone3000-slot-warning">
                <AlertTriangle size={12} /> Slot {slot + 1} already contains “{slotInfo.name}” and
                will be overwritten.
              </p>
            )}

            {!isNam && (
              <p className="tone3000-slot-note">
                IRs are converted to 48 kHz and truncated to 2048 samples on upload.
              </p>
            )}
          </div>

          <footer className="tone3000-slot-dialog__foot">
            <div className="tone3000-slot-selection">
              <strong>
                {target
                  ? `${target.label} · slot ${String(slot + 1).padStart(2, '0')}`
                  : 'No compatible list'}
              </strong>
              <span>
                {target && slotInfo?.used
                  ? 'occupied · overwrite'
                  : target
                    ? 'free'
                    : 'choose another model'}
              </span>
            </div>
            <div className="tone3000-slot-dialog__actions">
              <button type="button" className="btn btn--sm" onClick={onClose}>
                Cancel
              </button>
              <button type="button" className="btn btn--sm" onClick={onSaveOnly}>
                Save to App
              </button>
              <button
                type="button"
                className="btn btn--sm btn--primary"
                disabled={!canDownload}
                onClick={() => target && onConfirm(target.id, slot)}
              >
                <Download size={12} /> Download to slot
              </button>
            </div>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
