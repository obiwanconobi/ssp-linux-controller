import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  type SortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Download, GripVertical, HardDrive, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { VirtualRows } from '../../components/kit/VirtualRows';
import { formatBytes } from '../../data/demoDevice';
import { librarySlotStatus } from '../../lib/libraryStatus';
import { useAppStore } from '../../stores/useAppStore';
import type { LibraryList, LibrarySlot } from '../../types';
import { KIND_LABEL, SLOT_STATUS } from './captureMeta';

interface CaptureTableProps {
  list?: LibraryList;
  query: string;
  recentUpload: { target: string; slot: number; name: string } | null;
  presetNames: string[];
  targetLabel: string;
  selectMode: boolean;
  selected: Set<number>;
  onToggleSelect: (index: number) => void;
  onDelete: (slot: LibrarySlot) => void;
  onRename: (slot: LibrarySlot) => void;
  onDownload: (slot: LibrarySlot) => void;
  onReorder: (from: number, to: number) => void;
}

export const captureReorderEnabled = (
  list: LibraryList | undefined,
  query: string,
  selectMode: boolean,
): boolean =>
  Boolean(list && !selectMode && !query.trim() && list.slots.length <= 80);

/**
 * Table rows keep their positions while a row is dragged; the drag overlay
 * and the `capture-row--over` highlight carry the feedback instead.
 */
const stayInPlace: SortingStrategy = () => null;

/**
 * Upload does not enforce unique capture names, so named rows carry an
 * occurrence suffix to keep React keys distinct across duplicate names.
 */
export const captureRowKey = (list: LibraryList, slot: LibrarySlot): string => {
  if (!slot.name) return `${list.id}:empty:${slot.index}`;
  const occurrence = list.slots.filter(
    (entry) => entry.index < slot.index && entry.name === slot.name,
  ).length;
  return `${list.id}:name:${slot.name}:${occurrence}`;
};

const SortableCaptureRow = ({
  list,
  slot,
  presetNames,
  targetLabel,
  selectMode,
  selected,
  reorderEnabled,
  isOver,
  recent,
  onToggleSelect,
  onDelete,
  onRename,
  onDownload,
  onRenameBlocked,
}: {
  list: LibraryList;
  slot: LibrarySlot;
  presetNames: string[];
  targetLabel: string;
  selectMode: boolean;
  selected: boolean;
  reorderEnabled: boolean;
  isOver: boolean;
  recent: boolean;
  onToggleSelect: (index: number) => void;
  onDelete: (slot: LibrarySlot) => void;
  onRename: (slot: LibrarySlot) => void;
  onDownload: (slot: LibrarySlot) => void;
  onRenameBlocked: (message: string) => void;
}) => {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
    id: slot.index,
    // Only dragging is disabled: empty rows must stay droppable so a capture
    // can be dragged into them.
    disabled: { draggable: !slot.used || !reorderEnabled },
  });
  const users = (slot.usedBy ?? [])
    .map((index) => presetNames[index] || `preset slot ${index + 1}`)
    .join(', ');
  const renameBlocked = Boolean(users);
  const renameTitle = renameBlocked
    ? `Cannot rename — this capture is in use by ${users}`
    : 'Rename capture';
  const status = SLOT_STATUS[librarySlotStatus(slot)];

  return (
    <tr
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={[
        slot.active ? 'library-row--active' : '',
        selected ? 'library-row--selected' : '',
        selectMode && slot.used ? 'library-row--selectable' : '',
        recent ? 'library-row--recent' : '',
        isOver ? 'capture-row--over' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={selectMode && slot.used ? () => onToggleSelect(slot.index) : undefined}
    >
      <td>
        <span className="library-name">
          {selectMode && (
            <input
              type="checkbox"
              className="selection-check"
              checked={selected}
              disabled={!slot.used}
              aria-label={`Select ${slot.name || `slot ${slot.index + 1}`}`}
              onClick={(event) => event.stopPropagation()}
              onChange={() => onToggleSelect(slot.index)}
            />
          )}
          {!selectMode && slot.used && reorderEnabled && (
            <button
              type="button"
              className="capture-row__handle"
              aria-label={`Reorder ${slot.name}`}
              title="Drag to reorder"
              {...attributes}
              {...listeners}
            >
              <GripVertical size={13} />
            </button>
          )}
          <span className={`library-type-dot library-type-dot--${list.kind}`} aria-hidden="true" />
          {slot.name || <span className="muted">Empty slot</span>}
        </span>
        <span className="library-sub mono">
          {slot.name
            ? `${formatBytes(list.slotSize)} slot · ${
                list.kind === 'nam' || list.kind === 'pnam' ? 'gzip' : 'raw'
              }`
            : 'No capture loaded'}
        </span>
      </td>
      <td>
        <span className={`type-badge type-badge--${list.kind}`}>{KIND_LABEL[list.kind]}</span>
      </td>
      <td>{targetLabel}</td>
      <td className="mono">{String(slot.index + 1).padStart(2, '0')}</td>
      <td>
        <span className={`chip ${status.chip}`.trim()}>{status.label}</span>
      </td>
      <td className="library-table__actions">
        {!selectMode && slot.used && (
          <>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Download ${slot.name}`}
              title="Download capture"
              onClick={() => onDownload(slot)}
            >
              <Download size={13} />
            </button>
            <button
              type="button"
              className={`icon-btn${renameBlocked ? ' icon-btn--blocked' : ''}`}
              aria-label={
                renameBlocked
                  ? `Rename ${slot.name} (blocked: this capture is in use)`
                  : `Rename ${slot.name}`
              }
              aria-disabled={renameBlocked || undefined}
              title={renameTitle}
              onClick={() => {
                if (renameBlocked) {
                  onRenameBlocked(renameTitle);
                  return;
                }
                onRename(slot);
              }}
            >
              <Pencil size={13} />
            </button>
            <button
              type="button"
              className="icon-btn icon-btn--danger"
              aria-label={`Delete ${slot.name}`}
              title="Delete capture"
              onClick={() => onDelete(slot)}
            >
              <Trash2 size={13} />
            </button>
          </>
        )}
      </td>
    </tr>
  );
};

export const CaptureTable = ({
  list,
  query,
  recentUpload,
  presetNames,
  targetLabel,
  selectMode,
  selected,
  onToggleSelect,
  onDelete,
  onRename,
  onDownload,
  onReorder,
}: CaptureTableProps) => {
  const notify = useAppStore((state) => state.notify);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  if (!list) {
    return (
      <div className="library-empty">
        <HardDrive size={18} />
        <p>This firmware does not expose this capture list.</p>
      </div>
    );
  }

  const reorderEnabled = captureReorderEnabled(list, query, selectMode);
  const rows = list.slots.filter(
    ({ name }) => !query || name.toLowerCase().includes(query.toLowerCase()),
  );
  const activeSlot = activeIndex != null ? list.slots[activeIndex] : undefined;

  const onDragStart = (event: DragStartEvent) => {
    setActiveIndex(Number(event.active.id));
  };
  const onDragOver = (event: DragOverEvent) => {
    setOverIndex(event.over ? Number(event.over.id) : null);
  };
  const onDragEnd = (event: DragEndEvent) => {
    setActiveIndex(null);
    setOverIndex(null);
    if (!event.over) return;
    const from = Number(event.active.id);
    const to = Number(event.over.id);
    if (from !== to) onReorder(from, to);
  };
  const onDragCancel = () => {
    setActiveIndex(null);
    setOverIndex(null);
  };

  return (
    <div className="library-table-wrap" ref={setScrollElement}>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <table className="library-table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Type</th>
              <th scope="col">Target</th>
              <th scope="col">Slot</th>
              <th scope="col">Status</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            <SortableContext items={rows.map((slot) => slot.index)} strategy={stayInPlace}>
              <VirtualRows
                rows={rows}
                scrollElement={scrollElement}
                columnCount={6}
                renderRow={(slot) => (
                  <SortableCaptureRow
                    key={captureRowKey(list, slot)}
                    list={list}
                    slot={slot}
                    presetNames={presetNames}
                    targetLabel={targetLabel}
                    selectMode={selectMode}
                    selected={selected.has(slot.index)}
                    reorderEnabled={reorderEnabled}
                    isOver={overIndex === slot.index}
                    recent={
                      recentUpload?.target === list.id && recentUpload.slot === slot.index
                    }
                    onToggleSelect={onToggleSelect}
                    onDelete={onDelete}
                    onRename={onRename}
                    onDownload={onDownload}
                    onRenameBlocked={(message) => notify(message, 'warn')}
                  />
                )}
              />
            </SortableContext>
          </tbody>
        </table>
        <DragOverlay dropAnimation={null}>
          {activeSlot ? (
            <div className="capture-row-drag-overlay">
              <span className="mono">{String(activeSlot.index + 1).padStart(2, '0')}</span>
              <span>{activeSlot.name}</span>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
      {rows.length === 0 && (
        <div className="library-empty">
          <HardDrive size={18} />
          <p>No captures match this search.</p>
        </div>
      )}
    </div>
  );
};
