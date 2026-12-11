import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Download, GripVertical, Trash2 } from 'lucide-react';
import { useState } from 'react';

interface PresetSlotListProps {
  names: string[];
  current: string;
  selected: Set<number>;
  selectMode: boolean;
  exporting: number | null;
  onToggleSelect: (index: number) => void;
  onReorder: (from: number, to: number) => void;
  onExport: (index: number, name: string) => void;
  onDelete: (index: number, name: string) => void;
}

const SortablePresetRow = ({
  index,
  name,
  current,
  selected,
  selectMode,
  exporting,
  onToggleSelect,
  onExport,
  onDelete,
}: {
  index: number;
  name: string;
  current: string;
  selected: boolean;
  selectMode: boolean;
  exporting: number | null;
  onToggleSelect: (index: number) => void;
  onExport: (index: number, name: string) => void;
  onDelete: (index: number, name: string) => void;
}) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: index,
    disabled: !name || selectMode,
  });

  return (
    <li
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.35 : 1,
      }}
      className={[
        name === current ? 'preset-slot--active' : '',
        selected ? 'preset-slot--selected' : '',
        selectMode && name ? 'preset-slot--selectable' : '',
        isDragging ? 'preset-slot--dragging' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={selectMode && name ? () => onToggleSelect(index) : undefined}
    >
      {selectMode && (
        <input
          type="checkbox"
          className="selection-check"
          checked={selected}
          disabled={!name}
          aria-label={`Select ${name || `slot ${index + 1}`}`}
          onClick={(event) => event.stopPropagation()}
          onChange={() => onToggleSelect(index)}
        />
      )}
      {!selectMode && name && (
        <button
          type="button"
          className="preset-slot__handle"
          aria-label={`Reorder ${name}`}
          title="Drag to reorder"
          {...attributes}
          {...listeners}
        >
          <GripVertical size={13} />
        </button>
      )}
      <span className="mono">{String(index + 1).padStart(2, '0')}</span>
      <span className="preset-slot__name">{name || 'Empty slot'}</span>
      {name === current && <span className="chip chip--good">Current</span>}
      {!selectMode && name && (
        <button
          type="button"
          className="icon-btn"
          aria-label={`Export ${name}`}
          title="Export preset bundle"
          disabled={exporting != null}
          onClick={() => onExport(index, name)}
        >
          <Download size={13} />
        </button>
      )}
      {!selectMode && name && (
        <button
          type="button"
          className="icon-btn icon-btn--danger"
          aria-label={`Delete ${name}`}
          title="Delete preset"
          onClick={() => onDelete(index, name)}
        >
          <Trash2 size={13} />
        </button>
      )}
    </li>
  );
};

export const PresetSlotList = ({
  names,
  current,
  selected,
  selectMode,
  exporting,
  onToggleSelect,
  onReorder,
  onExport,
  onDelete,
}: PresetSlotListProps) => {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragStart = (event: DragStartEvent) => setActiveIndex(Number(event.active.id));
  const onDragEnd = (event: DragEndEvent) => {
    setActiveIndex(null);
    if (!event.over) return;
    const from = Number(event.active.id);
    const to = Number(event.over.id);
    if (from !== to) onReorder(from, to);
  };

  const activeName = activeIndex != null ? names[activeIndex] : undefined;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setActiveIndex(null)}
    >
      <SortableContext items={names.map((_, index) => index)} strategy={rectSortingStrategy}>
        <ul className="preset-slot-list">
          {names.map((name, index) => (
            <SortablePresetRow
              key={name ? name : `empty-${index}`}
              index={index}
              name={name}
              current={current}
              selected={selected.has(index)}
              selectMode={selectMode}
              exporting={exporting}
              onToggleSelect={onToggleSelect}
              onExport={onExport}
              onDelete={onDelete}
            />
          ))}
        </ul>
      </SortableContext>
      <DragOverlay dropAnimation={null}>
        {activeIndex != null && activeName ? (
          <div className="preset-slot-drag-overlay">
            <span className="mono">{String(activeIndex + 1).padStart(2, '0')}</span>
            <span className="preset-slot__name">{activeName}</span>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
};
