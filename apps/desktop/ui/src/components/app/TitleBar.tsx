import { useShallow } from 'zustand/react/shallow';
import { Activity, ChevronLeft, ChevronRight, CopyPlus, LibraryBig, Redo2, Save, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../stores/useAppStore';
import { Brand } from '../Brand';
import { SavePresetAsDialog } from '../kit/SavePresetAsDialog';

const shortTransport = (transport: string): string =>
  transport
    .replace(/^USB serial /, 'USB · ')
    .replace(/^network /, 'NET · ')
    .replace(/^BLE · /, 'BT · ')
    .replace(/ @ \d+$/, '');

export const TitleBar = () => {
  const preset = useAppStore((state) => state.preset);
  const blockCount = useAppStore((state) => state.blocks.length);
  const setPreset = useAppStore((state) => state.setPreset);
  const { saving, edited } = useAppStore(
    useShallow((state) => ({ saving: state.save.saving, edited: state.save.edited })),
  );
  const savePreset = useAppStore((state) => state.savePreset);
  const undo = useAppStore((state) => state.undo);
  const redo = useAppStore((state) => state.redo);
  const { autoSearch, connected, mode, requiresPassword, authenticated, transport } =
    useAppStore(
      useShallow((state) => ({
        autoSearch: state.connection.autoSearch,
        connected: state.connection.connected,
        mode: state.connection.mode,
        requiresPassword: state.connection.requiresPassword,
        authenticated: state.connection.authenticated,
        transport: state.connection.transport,
      })),
    );
  const autoSearching = autoSearch === 'searching';
  const autoFailed = autoSearch === 'failed';
  const setTunerOpen = useAppStore((state) => state.setTunerOpen);
  const tunerOpen = useAppStore((state) => state.tunerOpen);
  const setPresetDrawerOpen = useAppStore((state) => state.setPresetDrawerOpen);
  const setConnectionOpen = useAppStore((state) => state.setConnectionOpen);
  const setShortcutsOpen = useAppStore((state) => state.setShortcutsOpen);
  const setActivityOpen = useAppStore((state) => state.setActivityOpen);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const localUndoDepth = useAppStore((state) => state.undoStack.length);
  const localRedoDepth = useAppStore((state) => state.redoStack.length);
  const deviceUndoDepth = useAppStore((state) => state.deviceUndoStack.length);
  const deviceRedoDepth = useAppStore((state) => state.deviceRedoStack.length);
  const undoDepth = mode === 'device' ? deviceUndoDepth : localUndoDepth;
  const redoDepth = mode === 'device' ? deviceRedoDepth : localRedoDepth;
  // Phones show a condensed label; the full transport string is still shown
  // in the status bar, and the connection sheet carries the detail.
  const connectionLocked =
    connected && requiresPassword && !authenticated;
  const connectionLed = autoSearching || connectionLocked
    ? 'led--amber'
    : connected
      ? 'led--on'
      : 'led--off';
  const shortConnectionLabel = autoSearching
    ? 'Searching'
    : connected
      ? mode === 'demo'
        ? 'Demo'
        : connectionLocked
          ? 'Locked'
          : 'Linked'
      : 'Offline';

  const previousIndex = (index: number) => {
    for (let offset = 1; offset <= preset.names.length; offset += 1) {
      const candidate = (index - offset + preset.names.length) % preset.names.length;
      if (preset.names[candidate]?.trim()) return candidate;
    }
    return index;
  };
  const nextIndex = (index: number) => {
    for (let offset = 1; offset <= preset.names.length; offset += 1) {
      const candidate = (index + offset) % preset.names.length;
      if (preset.names[candidate]?.trim()) return candidate;
    }
    return index;
  };

  return (
    <header className="title-bar">
      <div className="title-bar__brand">
        <Brand />
      </div>

      <div className="preset-nav" aria-label="Preset navigation">
        <button
          type="button"
          className="icon-btn"
          aria-label="Previous preset"
          title="Previous preset ( [ )"
          onClick={() => setPreset(previousIndex(preset.index))}
        >
          <ChevronLeft size={16} />
        </button>
        <div className="preset-nav__center">
          <span className="preset-nav__name">{preset.current || 'No preset'}</span>
          <span className="preset-nav__meta mono">
            slot {String(preset.index + 1).padStart(2, '0')} / {preset.names.length}
          </span>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="Next preset"
          title="Next preset ( ] )"
          onClick={() => setPreset(nextIndex(preset.index))}
        >
          <ChevronRight size={16} />
        </button>
      </div>

      <div className="title-bar__state">
        {saving ? (
          <span className="chip chip--warn">
            <Save size={10} /> Saving
          </span>
        ) : edited ? (
          <span className="chip chip--warn">Edited</span>
        ) : (
          <span className="chip chip--good">Saved</span>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label={`Undo (${undoDepth} available)`}
          title="Undo (Ctrl+Z)"
          onClick={undo}
          disabled={!connected || undoDepth === 0}
        >
          <Undo2 size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={`Redo (${redoDepth} available)`}
          title="Redo (Ctrl+Shift+Z)"
          onClick={redo}
          disabled={!connected || redoDepth === 0}
        >
          <Redo2 size={15} />
        </button>
        <button
          type="button"
          className="btn btn--sm title-bar__save"
          onClick={() => savePreset()}
          disabled={!edited || saving}
          aria-label="Save ⌘S"
        >
          <Save size={12} />
          <span className="title-bar__save-label">Save</span>
          <span className="kbd" aria-hidden="true">⌘S</span>
        </button>
        <button
          type="button"
          className="btn btn--sm title-bar__save-as"
          onClick={() => setSaveAsOpen(true)}
          disabled={!preset.current || saving}
          aria-label="Save As"
          title="Save As"
        >
          <CopyPlus size={12} />
          <span className="title-bar__save-as-label">Save As</span>
        </button>
        <button
          type="button"
          className="btn btn--sm title-bar__presets"
          aria-label="Open patches drawer"
          onClick={() => setPresetDrawerOpen(true)}
        >
          <LibraryBig size={12} />
          <span className="title-bar__presets-label">Patches</span>
        </button>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => setTunerOpen(!tunerOpen)}
          title="Tuner (T)"
        >
          TUNER
        </button>
        <button
          type="button"
          className={`connection-pill${connected ? ' connection-pill--on' : ''}`}
          onClick={() => setConnectionOpen(true)}
          title="Connection settings"
        >
          <span className={`led ${connectionLed}`} aria-hidden="true" />
          <span className="connection-pill__label">
            {autoSearching
              ? 'Searching…'
              : connected
                ? shortTransport(transport)
                : autoFailed
                  ? 'No device'
                  : 'Offline'}
          </span>
          <span className="connection-pill__label-short">{shortConnectionLabel}</span>
          <span className="connection-pill__detail">
            {autoSearching
              ? 'Wi-Fi → USB'
              : connected
                ? connectionLocked
                  ? 'Password needed'
                  : 'Connected'
                : autoFailed
                  ? 'Connect'
                  : 'Reconnect'}
          </span>
        </button>
        <button
          type="button"
          className="icon-btn title-bar__activity"
          aria-label="Activity log"
          title="Activity log"
          onClick={() => setActivityOpen(true)}
        >
          <Activity size={15} />
        </button>
        <button
          type="button"
          className="icon-btn title-bar__help-btn"
          aria-label="Keyboard shortcuts and details"
          title="Keyboard shortcuts (?)"
          onClick={() => setShortcutsOpen(true)}
        >
          <span className="title-bar__help">?</span>
        </button>
        <span className="title-bar__count mono" title={`${blockCount} blocks in chain`}>
          {blockCount} blocks
        </span>
      </div>

      <SavePresetAsDialog open={saveAsOpen} onOpenChange={setSaveAsOpen} />
    </header>
  );
};
