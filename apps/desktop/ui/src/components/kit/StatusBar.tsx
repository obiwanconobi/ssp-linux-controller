import { Activity, CircleDot, Copy, Radio, RotateCw } from 'lucide-react';
import { useAppStore } from '../../stores/useAppStore';

export const StatusBar = () => {
  const connected = useAppStore((state) => state.connection.connected);
  const autoSearch = useAppStore((state) => state.connection.autoSearch);
  const transport = useAppStore((state) => state.connection.transport);
  const firmware = useAppStore((state) => state.connection.firmware);
  const pollMs = useAppStore((state) => state.connection.pollMs);
  const saveRevision = useAppStore((state) => state.save.revision);
  const saveSaving = useAppStore((state) => state.save.saving);
  const saveEdited = useAppStore((state) => state.save.edited);
  const saveLastSaved = useAppStore((state) => state.save.lastSaved);
  const setActivityOpen = useAppStore((state) => state.setActivityOpen);
  const setConnectionOpen = useAppStore((state) => state.setConnectionOpen);
  const copyDiagnostics = useAppStore((state) => state.copyDiagnostics);
  const refreshSnapshot = useAppStore((state) => state.refreshSnapshot);
  const activityCount = useAppStore((state) => state.activity.length);
  const searching = autoSearch === 'searching';

  return (
    <footer className="status-bar" aria-label="Status">
      <div className="status-bar__left">
        <span
          className={`status-dot${connected ? ' status-dot--on' : searching ? ' status-dot--searching' : ''}`}
          aria-hidden="true"
        />
        <span>{connected ? 'Synced' : searching ? 'Reconnecting' : 'Offline'}</span>
        <span className="status-bar__sep" />
        <button type="button" className="status-link" onClick={() => setConnectionOpen(true)}>
          <Radio size={11} />
          {transport}
        </button>
        <span className="status-bar__sep" />
        <span className="mono">firmware {firmware}</span>
        <span className="status-bar__sep" />
        <span className="mono">poll {pollMs} ms</span>
        <span className="status-bar__sep" />
        <span className="mono">rev {saveRevision}</span>
      </div>
      <div className="status-bar__right">
        <span aria-live="polite" className="status-bar__save">
          {saveSaving ? 'Saving…' : saveEdited ? 'Edited' : `Saved ${saveLastSaved}`}
        </span>
        <button
          type="button"
          className="status-link"
          onClick={() => setActivityOpen(true)}
          aria-label={`Activity log, ${activityCount} entries`}
        >
          <Activity size={11} />
          Activity
        </button>
        <button
          type="button"
          className="status-link"
          onClick={() => copyDiagnostics()}
        >
          <Copy size={11} />
          Copy report
        </button>
        <button
          type="button"
          className="status-link"
          onClick={() => refreshSnapshot()}
        >
          <RotateCw size={11} />
          Refresh
        </button>
        <CircleDot size={10} aria-hidden="true" />
      </div>
    </footer>
  );
};
