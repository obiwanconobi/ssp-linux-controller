import * as Dialog from '@radix-ui/react-dialog';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  AlertTriangle,
  Cable,
  CopyPlus,
  Download,
  MoreHorizontal,
  PenLine,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { choosePresetExportPath } from '../../lib/bundleFiles';
import { ipcErrorMessage, isTauriRuntime } from '../../ipc/client';
import { useAppStore } from '../../stores/useAppStore';
import { PresetNameDialog } from './PresetNameDialog';
import { SavePresetAsDialog } from './SavePresetAsDialog';

type Filter = 'all' | 'star' | 'recent';

interface Row {
  name: string;
  index: number;
}

interface PresetRailProps {
  onSelect?: () => void;
  onClose?: () => void;
}

export interface PresetRowProps {
  name: string;
  index: number;
  active: boolean;
  starred: boolean;
  onSelect: (index: number) => void;
  onToggleFavorite: (name: string) => void;
  onRename: (name: string) => void;
  onDelete: (row: Row) => void;
}

export const presetRowPropsEqual = (
  previous: PresetRowProps,
  next: PresetRowProps,
): boolean =>
  previous.name === next.name &&
  previous.index === next.index &&
  previous.active === next.active &&
  previous.starred === next.starred;

const PresetRowView = ({
  name,
  index,
  active,
  starred,
  onSelect,
  onToggleFavorite,
  onRename,
  onDelete,
}: PresetRowProps) => (
  <div className={`preset-row${active ? ' preset-row--active' : ''}`}>
    <button
      type="button"
      className="preset-row__main"
      aria-current={active ? 'true' : undefined}
      onClick={() => onSelect(index)}
      onDoubleClick={() => onRename(name)}
      title="Double-click to rename"
    >
      <span className="preset-row__marker" aria-hidden="true" />
      <span className="preset-row__name">{name}</span>
      <span className="preset-row__index mono">{String(index + 1).padStart(2, '0')}</span>
    </button>
    <button
      type="button"
      className={`preset-row__star${starred ? ' preset-row__star--on' : ''}`}
      aria-label={starred ? `Unstar ${name}` : `Star ${name}`}
      aria-pressed={starred}
      onClick={() => onToggleFavorite(name)}
    >
      <Star size={11} fill={starred ? 'currentColor' : 'none'} />
    </button>
    <button
      type="button"
      className="preset-row__delete"
      aria-label={`Delete ${name}`}
      title="Delete patch"
      onClick={() => onDelete({ name, index })}
    >
      <Trash2 size={11} />
    </button>
  </div>
);

export const PresetRow = memo(PresetRowView, presetRowPropsEqual);

export const PresetRail = ({ onSelect, onClose }: PresetRailProps = {}) => {
  const preset = useAppStore((state) => state.preset);
  const setPreset = useAppStore((state) => state.setPreset);
  const toggleFavorite = useAppStore((state) => state.toggleFavorite);
  const renamePreset = useAppStore((state) => state.renamePreset);
  const saveSaving = useAppStore((state) => state.save.saving);
  const deletePreset = useAppStore((state) => state.deletePreset);
  const exportPreset = useAppStore((state) => state.exportPreset);
  const addPreset = useAppStore((state) => state.addPreset);
  const openMidiPcMap = useAppStore((state) => state.openMidiPcMap);
  const notify = useAppStore((state) => state.notify);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [rename, setRename] = useState<string | null>(null);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Row | null>(null);
  const [exporting, setExporting] = useState(false);
  const patchActions = useRef<HTMLButtonElement>(null);
  const returnToActions = () => requestAnimationFrame(() => patchActions.current?.focus());
  const selectRow = useCallback(
    (index: number) => {
      setPreset(index);
      onSelect?.();
    },
    [setPreset, onSelect],
  );
  const renameRow = useCallback((name: string) => setRename(name), []);
  const deleteRow = useCallback((row: Row) => setDeleteTarget(row), []);

  const exportCurrent = async () => {
    if (!preset.current || exporting) return;
    if (!isTauriRuntime()) {
      notify('The browser preview cannot write preset bundles', 'warn');
      return;
    }
    setExporting(true);
    try {
      const destination = await choosePresetExportPath(preset.current);
      if (!destination) return;
      await exportPreset(preset.index, destination);
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    } finally {
      setExporting(false);
    }
  };

  const rows = useMemo<Row[]>(() => {
    const named = preset.names
      .map((name, index) => ({ name, index }))
      .filter((row) => row.name.trim().length > 0);
    let filtered = named;
    if (filter === 'star') {
      filtered = named.filter((row) => preset.favorites.includes(row.name));
    } else if (filter === 'recent') {
      filtered = preset.recent
        .map((name) => named.find((row) => row.name === name))
        .filter((row): row is Row => Boolean(row));
    }
    const search = query.trim().toLowerCase();
    if (search) {
      filtered = filtered.filter((row) => row.name.toLowerCase().includes(search));
    }
    return filtered;
  }, [filter, preset.favorites, preset.names, preset.recent, query]);

  const totalNamed = preset.names.filter((name) => name.trim()).length;

  return (
    <aside className="preset-rail panel" aria-label="Patches">
      <div className="preset-rail__head">
        <div className="preset-rail__title">
          <span>Patches</span>
          <span className="preset-rail__count mono">{totalNamed}</span>
        </div>
        <div className="preset-rail__actions">
          <button
            type="button"
            className="icon-btn"
            aria-label="New patch"
            title="New patch"
            onClick={() => addPreset()}
          >
            <Plus size={15} />
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                ref={patchActions}
                type="button"
                className="icon-btn"
                aria-label="Patch actions"
                title="Patch actions"
              >
                <MoreHorizontal size={15} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" sideOffset={6} align="end">
                <DropdownMenu.Label className="menu__label">Current patch</DropdownMenu.Label>
                <DropdownMenu.Item
                  className="menu__item"
                  disabled={!preset.current}
                  onSelect={() => setRename(preset.current)}
                >
                  <span>
                    <strong>Rename</strong>
                    <small>{preset.current || 'No patch selected'}</small>
                  </span>
                  <PenLine size={12} />
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="menu__item"
                  disabled={!preset.current || saveSaving}
                  onSelect={() => setSaveAsOpen(true)}
                >
                  <span>
                    <strong>Save as…</strong>
                    <small>Write the edit buffer under another name</small>
                  </span>
                  <CopyPlus size={12} />
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="menu__item"
                  disabled={!preset.current || exporting}
                  onSelect={() => void exportCurrent()}
                >
                  <span>
                    <strong>{exporting ? 'Exporting…' : 'Export preset…'}</strong>
                    <small>Manifest, .pst, and referenced captures</small>
                  </span>
                  <Download size={12} />
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="menu__item"
                  onSelect={() => openMidiPcMap(patchActions.current)}
                >
                  <span>
                    <strong>MIDI PC…</strong>
                    <small>Program change map</small>
                  </span>
                  <Cable size={12} />
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          {onClose && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Close patches drawer"
              title="Close patches"
              onClick={onClose}
            >
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      <label className="search-field">
        <Search size={13} aria-hidden="true" />
        <span className="sr-only">Search patches</span>
        <input
          className="input input--mono"
          value={query}
          placeholder="Search patches"
          onChange={(event) => setQuery(event.target.value)}
        />
        {query && (
          <button
            type="button"
            className="search-field__clear"
            aria-label="Clear search"
            onClick={() => setQuery('')}
          >
            <X size={11} />
          </button>
        )}
      </label>

      <div className="segmented preset-rail__filters" role="group" aria-label="Patch filter">
        {(
          [
            ['all', 'All'],
            ['star', 'Starred'],
            ['recent', 'Recent'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="preset-rail__list">
        {rows.length === 0 ? (
          <div className="preset-rail__empty">
            <p>No patches match {query ? `“${query}”` : 'this filter'}.</p>
            <button className="btn btn--sm" type="button" onClick={() => addPreset()}>
              <Plus size={12} /> New patch
            </button>
          </div>
        ) : (
          rows.map((row) => (
            <PresetRow
              key={`${row.name}-${row.index}`}
              name={row.name}
              index={row.index}
              active={row.name === preset.current}
              starred={preset.favorites.includes(row.name)}
              onSelect={selectRow}
              onToggleFavorite={toggleFavorite}
              onRename={renameRow}
              onDelete={deleteRow}
            />
          ))
        )}
      </div>

      <div className="preset-rail__foot">
        <span>slot {preset.index + 1} / {preset.names.length}</span>
      </div>

      <PresetNameDialog
        open={Boolean(rename)}
        title="Rename patch"
        description="The device stores names in a 63-byte slot."
        initialName={rename ?? ''}
        submitLabel="Rename"
        names={preset.names}
        excludeName={rename ?? undefined}
        onOpenChange={(open) => {
          if (!open) {
            setRename(null);
            returnToActions();
          }
        }}
        onSubmit={(name) => {
          if (!rename) return false;
          renamePreset(rename, name);
        }}
      />

      <SavePresetAsDialog
        open={saveAsOpen}
        onOpenChange={(open) => {
          setSaveAsOpen(open);
          if (!open) returnToActions();
        }}
      />

      <Dialog.Root
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
            returnToActions();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog-content" aria-describedby={undefined}>
            <div className="dialog-head">
              <div>
                <Dialog.Title className="dialog-title">Delete patch?</Dialog.Title>
                <Dialog.Description className="hint">
                  Delete “{deleteTarget?.name}” from slot {(deleteTarget?.index ?? 0) + 1}? The
                  slot will become empty. This cannot be undone.
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="icon-btn" aria-label="Close delete dialog">
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>
            <div className="dialog-body">
              {deleteTarget?.name === preset.current && (
                <p className="preflight__warning">
                  <AlertTriangle size={12} aria-hidden="true" /> This is the current patch. The
                  device will have no selected preset until you load another.
                </p>
              )}
            </div>
            <div className="dialog-foot">
              <Dialog.Close asChild>
                <button type="button" className="btn">
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="btn btn--danger"
                onClick={() => {
                  if (deleteTarget) deletePreset(deleteTarget.index);
                  setDeleteTarget(null);
                }}
              >
                Delete
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </aside>
  );
};
