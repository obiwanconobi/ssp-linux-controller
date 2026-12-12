import { listen } from '@tauri-apps/api/event';
import {
  ArrowLeft,
  CloudDownload,
  Download,
  ExternalLink,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatBytes } from '../../data/demoDevice';
import {
  TONE3000_GEAR_LABELS,
  TONE3000_TONES,
  loadTone3000Downloads,
  saveTone3000Downloads,
  tone3000DefaultModel,
} from '../../data/tone3000';
import type { Tone3000Download, Tone3000Model, Tone3000Tone } from '../../data/tone3000';
import {
  ipcErrorCode,
  ipcErrorMessage,
  ipcErrorRetryable,
  isMobileRuntime,
  isTauriRuntime,
  tauriClient,
  type Tone3000DownloadSettings,
  type Tone3000FlowEvent,
  type Tone3000Status,
} from '../../ipc/client';
import {
  clearTone3000Cache,
  readTone3000Cache,
  tone3000CacheKey,
  writeTone3000Cache,
} from '../../lib/tone3000Cache';
import { useAppStore } from '../../stores/useAppStore';
import { Tone3000SlotPicker } from './Tone3000SlotPicker';

type Tone3000Tab = 'popular' | 'latest' | 'downloads' | 'created';

const TONE3000_ACCOUNT_STORAGE_KEY = 'stomp.tone3000.account';

const loadCachedAccount = (): string | null => {
  try {
    return localStorage.getItem(TONE3000_ACCOUNT_STORAGE_KEY);
  } catch {
    return null;
  }
};

const storeCachedAccount = (account: string | null) => {
  try {
    if (account) localStorage.setItem(TONE3000_ACCOUNT_STORAGE_KEY, account);
    else localStorage.removeItem(TONE3000_ACCOUNT_STORAGE_KEY);
  } catch {
    /* local storage is best-effort */
  }
};

const Tone3000Mark = ({ className = '' }: { className?: string }) => (
  <span className={`tone3000-mark ${className}`.trim()}>T3K</span>
);

const ToneArtwork = ({ tone, className }: { tone: Tone3000Tone; className: string }) => {
  const [failed, setFailed] = useState(false);
  if (!tone.imageUrl || failed) return <Tone3000Mark />;
  return (
    <img
      className={className}
      src={tone.imageUrl}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
};

const ToneAvatar = ({ tone }: { tone: Tone3000Tone }) => {
  const [failed, setFailed] = useState(false);
  return (
    <span className="tone3000-avatar">
      {tone.creatorAvatarUrl && !failed ? (
        <img
          src={tone.creatorAvatarUrl}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        tone.creator.slice(0, 2).toUpperCase()
      )}
    </span>
  );
};

const tone3000Date = (iso: string): string =>
  new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(iso));

const targetLabel = (lists: ReturnType<typeof useAppStore.getState>['lists'], target: string | null) =>
  target ? (lists.find((list) => list.id === target)?.label ?? target) : 'App library';

const slotLimitFor = (
  model: Tone3000Model,
  lists: ReturnType<typeof useAppStore.getState>['lists'],
): number => {
  if (model.format === 'ir') {
    return lists.find((list) => list.kind === 'ir')?.slotSize ?? 8192;
  }
  return 1024 * 1024;
};

const modelFits = (
  model: Tone3000Model,
  lists: ReturnType<typeof useAppStore.getState>['lists'],
): boolean => model.format !== 'nam' || model.sizeBytes <= slotLimitFor(model, lists);

const ToneCard = ({
  tone,
  onView,
  onDownload,
}: {
  tone: Tone3000Tone;
  onView: () => void;
  onDownload: () => void;
}) => {
  const modelsCount = tone.modelsCount ?? tone.models.length;
  const size = tone.sizeBytes ?? tone.models[0]?.sizeBytes;
  return (
    <article className="tone3000-card">
      <div className={`tone3000-card__art tone3000-card__art--${tone.palette}`}>
        <span className="tone3000-card__rank">{String(tone.rank).padStart(2, '0')}</span>
        <span className="tone3000-card__format">
          {tone.format === 'ir' ? 'IR · WAV' : `NAM · ${tone.architecture}`}
        </span>
        <ToneArtwork tone={tone} className="tone3000-card__image" />
      </div>
      <div className="tone3000-card__body">
        <span className="tone3000-card__gear">{TONE3000_GEAR_LABELS[tone.gear]}</span>
        <h3>{tone.title}</h3>
        <span className="tone3000-card__creator">
          <ToneAvatar tone={tone} />
          {tone.creatorHandle}
        </span>
        <p className="tone3000-card__desc">{tone.description}</p>
        <div className="tone3000-card__meta">
          <span>{tone.architecture}</span>
          <span>
            {modelsCount} model{modelsCount === 1 ? '' : 's'}
          </span>
          {size != null && <span>{formatBytes(size)}</span>}
        </div>
        <div className="tone3000-card__actions">
          <button type="button" className="btn btn--sm" onClick={onView}>
            View
          </button>
          <button type="button" className="btn btn--sm btn--primary" onClick={onDownload}>
            <Download size={11} /> Download
          </button>
        </div>
      </div>
    </article>
  );
};

const ToneDetail = ({
  tone,
  lists,
  downloads,
  onBack,
  onOpenTone,
  onChooseSlot,
  onSaveOnly,
}: {
  tone: Tone3000Tone;
  lists: ReturnType<typeof useAppStore.getState>['lists'];
  downloads: Tone3000Download[];
  onBack: () => void;
  onOpenTone: (url: string) => void;
  onChooseSlot: (tone: Tone3000Tone, model: Tone3000Model) => void;
  onSaveOnly: (tone: Tone3000Tone, model: Tone3000Model) => void;
}) => {
  const [selectedModelId, setSelectedModelId] = useState(tone.models[0]?.id ?? '');
  const selectedModel =
    tone.models.find((model) => model.id === selectedModelId) ?? tone.models[0] ?? null;
  const fits = selectedModel ? modelFits(selectedModel, lists) : false;
  const saved = downloads.filter((download) => download.toneId === tone.id).length;

  return (
    <div className="tone3000-detail">
      <div className="tone3000-detail__top">
        <button type="button" className="btn btn--sm" onClick={onBack}>
          <ArrowLeft size={12} /> Back to TONE3000
        </button>
        <div className="tone3000-crumbs">
          <span>TONE3000</span>
          <span>/</span>
          <span>{TONE3000_GEAR_LABELS[tone.gear]}</span>
          <span>/</span>
          <b>{tone.title}</b>
        </div>
        {saved > 0 && <span className="chip chip--good">{saved} saved</span>}
      </div>

      <div className="tone3000-detail__grid">
        <div className="tone3000-detail__left">
          <section className="panel tone3000-hero">
            <div className={`tone3000-hero__art tone3000-card__art--${tone.palette}`}>
              <span className="chip chip--muted">TONE3000 image</span>
              <ToneArtwork tone={tone} className="tone3000-hero__image" />
            </div>
            <div className="tone3000-hero__info">
              <span className="eyebrow">
                TONE3000 / {TONE3000_GEAR_LABELS[tone.gear]} / {tone.format.toUpperCase()}
              </span>
              <h1>{tone.title}</h1>
              <div className="tone3000-hero__creator">
                <ToneAvatar tone={tone} />
                <b>{tone.creatorHandle}</b>
                <span>·</span>
                <span>{tone.creator}</span>
              </div>
              <div className="tone3000-tag-row">
                <span className="chip">{TONE3000_GEAR_LABELS[tone.gear]}</span>
                <span className="chip">{tone.format === 'ir' ? 'IR' : 'NAM'}</span>
                <span className="chip">A2 architecture</span>
                <span className="chip chip--good">{tone.license} license</span>
                <span className="chip">{tone.models.length} models</span>
              </div>
              <p className="tone3000-hero__desc">{tone.description}</p>
              <div className="tone3000-hero__links">
                <button type="button" className="link-button" onClick={() => onOpenTone(tone.toneUrl)}>
                  <ExternalLink size={11} /> View on TONE3000
                </button>
                <span className="tone3000-hero__license">
                  Creator, tone name and {tone.license} license stay attached.
                </span>
              </div>
            </div>
          </section>

          <section className="panel tone3000-models">
            <header className="tone3000-models__head">
              <div>
                <h2>Choose a model</h2>
                <p className="hint">
                  A2 models are preferred. Sizes are checked against the pedal&apos;s slot limit.
                </p>
              </div>
              <span className="chip chip--good">
                {tone.models.filter((model) => modelFits(model, lists)).length} fit
              </span>
            </header>
            <div className="tone3000-model-list">
              {tone.models.map((model) => {
                const modelOk = modelFits(model, lists);
                return (
                  <button
                    key={model.id}
                    type="button"
                    className={`tone3000-model-row${
                      model.id === selectedModel?.id ? ' tone3000-model-row--selected' : ''
                    }`}
                    onClick={() => setSelectedModelId(model.id)}
                    aria-pressed={model.id === selectedModel?.id}
                  >
                    <span className="tone3000-radio" aria-hidden="true" />
                    <span className="tone3000-model-row__name">
                      <strong>{model.name}</strong>
                      <span>
                        {model.format === 'ir'
                          ? 'IR · 48 kHz · 2048 samples'
                          : `${model.architecture ?? 'A2'} · ${formatBytes(model.sizeBytes)}`}
                      </span>
                    </span>
                    <span className="mono tone3000-model-row__arch">
                      {model.format === 'ir' ? 'IR' : model.architecture}
                    </span>
                    <span className={`tone3000-fit ${modelOk ? 'tone3000-fit--good' : 'tone3000-fit--warn'}`}>
                      {modelOk ? 'Fits slot' : 'Save only'}
                    </span>
                    <span className="btn btn--sm tone3000-model-row__action">
                      {modelOk ? 'Choose' : 'Save'}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        <aside className="tone3000-detail__side">
          <section className="panel tone3000-action-card">
            <h2>Download</h2>
            <p className="hint">Downloading asks you to choose a destination slot.</p>
            {selectedModel ? (
              <div className="tone3000-selected-model">
                <strong>{selectedModel.name}</strong>
                <div>
                  <span className="chip">{selectedModel.format === 'ir' ? 'IR' : selectedModel.architecture}</span>
                  <span className="mono">{formatBytes(selectedModel.sizeBytes)}</span>
                  <span className={`tone3000-fit ${fits ? 'tone3000-fit--good' : 'tone3000-fit--warn'}`}>
                    {fits ? 'Fits' : 'Too large'}
                  </span>
                </div>
              </div>
            ) : (
              <p className="hint">This tone has no downloadable models.</p>
            )}
            <div className="tone3000-action-card__buttons">
              <button
                type="button"
                className="btn btn--primary"
                disabled={!selectedModel}
                onClick={() => selectedModel && onChooseSlot(tone, selectedModel)}
              >
                <Download size={12} /> Choose slot &amp; download
              </button>
              <button
                type="button"
                className="btn"
                disabled={!selectedModel}
                onClick={() => selectedModel && onSaveOnly(tone, selectedModel)}
              >
                <UploadCloud size={12} /> Save to App
              </button>
            </div>
            <p className="tone3000-action-note">
              A .nam goes to a NAM slot; a .wav IR goes to an IR slot. If the pedal is disconnected,
              save to the app and upload later.
            </p>
          </section>

          <section className="panel tone3000-compat">
            <h2>Compatibility</h2>
            <div className="tone3000-compat__row">
              <span>NAM slot</span>
              <b>1 MiB</b>
            </div>
            <div className="tone3000-compat__row">
              <span>Architecture</span>
              <b>A1 / A2</b>
            </div>
            <div className="tone3000-compat__row">
              <span>Sample rate</span>
              <b>48 kHz</b>
            </div>
            <div className="tone3000-compat__row">
              <span>Selected model</span>
              <b>{selectedModel ? formatBytes(selectedModel.sizeBytes) : '—'}</b>
            </div>
          </section>

          <section className="panel tone3000-attrib">
            <h2>Attribution &amp; license</h2>
            <div className="tone3000-attrib__creator">
              <ToneAvatar tone={tone} />
              <div>
                <strong>{tone.creatorHandle}</strong>
                <span>{tone.creator}</span>
              </div>
            </div>
            <p>
              Creator, tone name and {tone.license} license stay attached in the download sidecar.
              Do not remove or alter them.
            </p>
            <div className="tone3000-attrib__tags">
              <span className="chip chip--good">{tone.license} license</span>
              <span className="chip">{tone.format === 'ir' ? 'IR' : 'NAM'}</span>
            </div>
            <div className="tone3000-powered">Powered by <strong>TONE3000</strong></div>
          </section>
        </aside>
      </div>
    </div>
  );
};

const Tone3000Connect = ({
  flow,
  message,
  onConnect,
  onCancel,
  onBrowse,
}: {
  flow: 'idle' | 'waiting' | 'error';
  message: string;
  onConnect: () => void;
  onCancel: () => void;
  onBrowse: () => void;
}) => (
  <section className="panel tone3000-connect">
    <div className="tone3000-connect__brand">
      <Tone3000Mark />
      <div>
        <div className="tone3000-wordmark">TONE3000</div>
        <span className="tone3000-tagline">The library of NAM captures &amp; IRs</span>
      </div>
    </div>
    <h2>Connect TONE3000</h2>
    <p>
      Sign in to TONE3000 in your browser to load the native popular list. StompStation only
      receives the account session — never your password. Use Browse full catalog when you want
      to pick a specific tone.
    </p>
    {flow === 'waiting' && (
      <div className="tone3000-connect__waiting">
        <LoaderCircle className="spin" size={18} />
        <div>
          <strong>Finish in your browser</strong>
          <span>Complete TONE3000 sign-in, then return here.</span>
        </div>
        <button type="button" className="btn btn--sm" onClick={onCancel}>
          <X size={12} /> Cancel
        </button>
      </div>
    )}
    {flow === 'error' && (
      <p className="preflight__warning preflight__warning--error">
        <X size={12} /> {message || 'TONE3000 sign-in failed.'}
      </p>
    )}
    <div className="tone3000-connect__actions">
      <button type="button" className="btn btn--primary" onClick={onConnect}>
        <ExternalLink size={12} />
        {flow === 'waiting' ? 'Reopen browser' : 'Continue to browser'}
      </button>
      <button type="button" className="btn" onClick={onBrowse}>
        Browse full catalog
      </button>
    </div>
    <div className="tone3000-powered">
      Powered by <strong>TONE3000</strong>
    </div>
  </section>
);

const FLOW_MARKER_KEY = 'stomp.tone3000.flowPending';

/** Survives a WebView remount, so a real in-flight flow can be polled. */
const hasFlowMarker = (): boolean => {
  try {
    return window.sessionStorage.getItem(FLOW_MARKER_KEY) === '1';
  } catch {
    return false;
  }
};
const setFlowMarker = (pending: boolean): void => {
  try {
    if (pending) window.sessionStorage.setItem(FLOW_MARKER_KEY, '1');
    else window.sessionStorage.removeItem(FLOW_MARKER_KEY);
  } catch {
    // Storage can be unavailable in a locked-down WebView; polling still
    // works through the local ref for the current document.
  }
};

const catalogRequests = new Map<string, Promise<Tone3000Tone[]>>();

export const Tone3000View = () => {
  const lists = useAppStore((state) => state.lists);
  const addUpload = useAppStore((state) => state.addUpload);
  const addActivity = useAppStore((state) => state.addActivity);
  const notify = useAppStore((state) => state.notify);
  const tauri = isTauriRuntime();
  const mobile = isMobileRuntime();
  const [tab, setTab] = useState<Tone3000Tab>('popular');
  const [selectedTone, setSelectedTone] = useState<Tone3000Tone | null>(null);
  const [picker, setPicker] = useState<{ tone: Tone3000Tone; model: Tone3000Model } | null>(null);
  const [downloads, setDownloads] = useState<Tone3000Download[]>(loadTone3000Downloads);
  const [tones, setTones] = useState<Tone3000Tone[]>(TONE3000_TONES);
  const [status, setStatus] = useState<Tone3000Status | null>(null);
  const [live, setLive] = useState(false);
  const [accountCache, setAccountCache] = useState<string | null>(loadCachedAccount);
  const [reconnecting, setReconnecting] = useState(false);
  const [downloadSettings, setDownloadSettings] = useState<Tone3000DownloadSettings | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [flow, setFlow] = useState<'idle' | 'waiting' | 'error'>('idle');
  const [flowMessage, setFlowMessage] = useState('');
  const [downloadsLoading, setDownloadsLoading] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const loading = downloadsLoading || listLoading;
  const [detailLoading, setDetailLoading] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const forceRefreshRef = useRef(false);
  const flowPendingRef = useRef(false);
  const flowKindRef = useRef<'sign_in' | 'select_tone' | null>(null);
  const resumeSyncRef = useRef(false);
  const appBlurredRef = useRef(false);

  const applyStatus = useCallback((next: Tone3000Status) => {
    setStatus(next);
    setLive(next.configured && next.connected);
    if (next.account) {
      setAccountCache(next.account);
      storeCachedAccount(next.account);
    }
  }, []);

  const reconnectSession = useCallback(async () => {
    if (!tauri) return;
    setReconnecting(true);
    try {
      const next = await tauriClient.tone3000Reconnect();
      applyStatus(next);
      if (next.connected) {
        clearTone3000Cache();
        setTones([]);
        setDownloads([]);
        setRefreshTick((current) => current + 1);
        notify('TONE3000 reconnected', 'good');
      } else {
        setTones(TONE3000_TONES);
        setDownloads(loadTone3000Downloads());
        notify('TONE3000 session expired; connect again', 'warn');
      }
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    } finally {
      setReconnecting(false);
    }
  }, [applyStatus, notify, tauri]);

  const cancelFlow = useCallback(async () => {
    try {
      await tauriClient.tone3000CancelFlow();
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    }
    setFlow('idle');
    setFlowMessage('');
    flowPendingRef.current = false;
    flowKindRef.current = null;
  }, [notify]);

  const openSelectedTone = useCallback(
    async (toneId: string) => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const tone = await tauriClient.tone3000GetTone(toneId);
          setSelectedTone(tone);
          return;
        } catch (error) {
          if (!ipcErrorRetryable(error) || attempt === 2) {
            notify(ipcErrorMessage(error), 'bad');
            return;
          }
          await new Promise((resolve) => window.setTimeout(resolve, 300 * (attempt + 1)));
        }
      }
    },
    [notify],
  );

  const handleFlowEvent = useCallback(
    (payload: Tone3000FlowEvent) => {
      flowPendingRef.current = false;
      setFlowMarker(false);
      if (payload.status === 'complete') {
        flowKindRef.current = null;
        setFlow('idle');
        setFlowMessage('');
        clearTone3000Cache();
        void tauriClient
          .tone3000Status()
          .then((next) => {
            applyStatus(next);
            setTones([]);
            setDownloads([]);
            setRefreshTick((current) => current + 1);
          })
          .catch(() => undefined);
        if (payload.toneId) {
          void openSelectedTone(payload.toneId);
        }
        notify('TONE3000 connected', 'good');
      } else if (payload.status === 'error') {
        flowKindRef.current = null;
        setFlow('error');
        setFlowMessage(payload.message ?? 'TONE3000 sign-in failed');
        notify(payload.message ?? 'TONE3000 sign-in failed', 'bad');
      } else if (payload.status === 'cancelled') {
        flowKindRef.current = null;
        setFlow('idle');
        setFlowMessage('');
      }
    },
    [notify, openSelectedTone],
  );

  // If Android recreated the WebView while Chrome was open, the resume event
  // can fire before this view mounts, and the callback/token exchange can
  // finish after both. Keep checking for a saved tone for a short window.
  useEffect(() => {
    if (!tauri) return;
    let cancelled = false;
    let timer: number | undefined;
    const check = async (attempt: number) => {
      if (cancelled) return;
      try {
        const result = await tauriClient.tone3000TakeFlow();
        if (cancelled) return;
        if (result) {
          handleFlowEvent(result);
          return;
        }
      } catch {
        // Keep polling; the event listener is still the primary path.
      }
      if (!flowPendingRef.current && !hasFlowMarker()) return;
      if (attempt < 11) {
        timer = window.setTimeout(() => void check(attempt + 1), 500);
      }
    };
    void check(0);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [tauri, handleFlowEvent]);

  useEffect(() => {
    if (!tauri) return;
    const onBlur = () => {
      appBlurredRef.current = true;
    };
    const onFocus = () => {
      if (!appBlurredRef.current) return;
      appBlurredRef.current = false;
      window.dispatchEvent(new Event('stomp:app-resume'));
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, [tauri]);

  // Android pauses the WebView while the system browser is open, so the
  // `tone3000://flow` completion event can be missed. When the native resume
  // bridge fires, poll the session briefly while the token exchange finishes.
  useEffect(() => {
    if (!tauri) return;
    let cancelled = false;
    let timer: number | undefined;
    const finish = () => {
      resumeSyncRef.current = false;
      flowPendingRef.current = false;
      setFlowMarker(false);
    };

    const sync = async (attempt: number) => {
      if (cancelled) return;
      try {
        const result = await tauriClient.tone3000TakeFlow();
        if (cancelled) return;
        if (result) {
          handleFlowEvent(result);
          finish();
          return;
        }
        if (!flowPendingRef.current) {
          // A reloaded WebView loses the local pending flag. The callback and
          // token exchange may still be finishing, so keep checking for a
          // saved result for a short window instead of giving up immediately.
          if (hasFlowMarker() && attempt < 11) {
            timer = window.setTimeout(() => void sync(attempt + 1), 500);
          } else {
            finish();
          }
          return;
        }
        const next = await tauriClient.tone3000Status();
        if (cancelled) return;
        applyStatus(next);
        if (!next.configured) {
          finish();
          return;
        }
        if (!flowPendingRef.current) {
          finish();
          return;
        }
        if (next.connected && flowKindRef.current !== 'select_tone') {
          finish();
          setFlow('idle');
          setFlowMessage('');
          setTones([]);
          setDownloads([]);
          setRefreshTick((current) => current + 1);
          return;
        }
      } catch {
        // The flow event reports real failures; keep polling the session.
      }
      if (attempt >= 9) {
        finish();
        setFlow('idle');
        setFlowMessage('');
        if (flowKindRef.current === 'select_tone') {
          notify(
            'TONE3000 did not return a selected tone. Try Browse full catalog again.',
            'warn',
          );
        }
        flowKindRef.current = null;
        return;
      }
      timer = window.setTimeout(() => void sync(attempt + 1), 800);
    };

    const onResume = () => {
      if (resumeSyncRef.current) return;
      resumeSyncRef.current = true;
      void sync(0);
    };

    window.addEventListener('stomp:app-resume', onResume);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      resumeSyncRef.current = false;
      window.removeEventListener('stomp:app-resume', onResume);
    };
  }, [tauri, handleFlowEvent, notify]);

  const handleListError = useCallback(
    (error: unknown) => {
      const message = ipcErrorMessage(error);
      notify(message, 'bad');
      const authLike =
        ipcErrorCode(error) === 'tone3000_auth_required' ||
        message.toLowerCase().includes('session expired') ||
        message.toLowerCase().includes('sign-in');
      if (authLike) {
        setLive(false);
        setTones(TONE3000_TONES);
        setDownloads(loadTone3000Downloads());
        setStatus((current) => (current ? { ...current, connected: false } : current));
      }
      // A token refresh failure is reported as a request error. Ask the Rust
      // service for the resulting session state so the UI switches to Connect
      // instead of leaving an empty catalog above a dead session.
      void tauriClient
        .tone3000Status()
        .then(applyStatus)
        .catch(() => undefined);
    },
    [applyStatus, notify],
  );

  useEffect(() => {
    if (!tauri) {
      setStatus({ configured: false, connected: false, account: null, message: null });
      return;
    }
    let cancelled = false;
    void tauriClient
      .tone3000Status()
      .then((next) => {
        if (cancelled) return;
        applyStatus(next);
        if (next.configured && next.connected) {
          setTones([]);
          setDownloads([]);
          if (!next.account) void reconnectSession();
        }
      })
      .catch((error) => {
        if (cancelled) return;
        setStatus({
          configured: false,
          connected: false,
          account: null,
          message: ipcErrorMessage(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [tauri, applyStatus, reconnectSession]);

  useEffect(() => {
    if (!tauri) {
      setDownloadSettings({
        downloadsDir: 'App-managed TONE3000 folder',
        defaultDownloadsDir: 'App-managed TONE3000 folder',
      });
      return;
    }
    let cancelled = false;
    void tauriClient
      .tone3000DownloadSettings()
      .then((next) => {
        if (!cancelled) setDownloadSettings(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [tauri, refreshTick]);

  useEffect(() => {
    if (!tauri) return;
    const onResume = () => {
      void tauriClient
        .tone3000Status()
        .then((next) => {
          applyStatus(next);
          if (next.configured && next.connected && !next.account) {
            void reconnectSession();
          }
        })
        .catch(() => undefined);
    };
    window.addEventListener('stomp:app-resume', onResume);
    return () => window.removeEventListener('stomp:app-resume', onResume);
  }, [tauri, applyStatus, reconnectSession]);

  useEffect(() => {
    if (!live) saveTone3000Downloads(downloads);
  }, [downloads, live]);

  useEffect(() => {
    if (!tauri) return;
    let unlisten: (() => void) | undefined;
    void listen<Tone3000FlowEvent>('tone3000://flow', (event) => {
      handleFlowEvent(event.payload);
      // Consume the Rust copy so a later mount cannot replay it.
      void tauriClient.tone3000TakeFlow().catch(() => undefined);
    })
      .then((stop) => {
        unlisten = stop;
      })
      .catch((error) => notify(ipcErrorMessage(error), 'bad'));
    return () => unlisten?.();
  }, [tauri, handleFlowEvent, notify]);

  useEffect(() => {
    if (!tauri || !live) return;
    let cancelled = false;
    setDownloadsLoading(true);
    void tauriClient
      .tone3000ListDownloads()
      .then((list) => {
        if (!cancelled) setDownloads(list);
      })
      .catch((error) => {
        if (!cancelled) handleListError(error);
      })
      .finally(() => {
        if (!cancelled) setDownloadsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tauri, live, refreshTick, handleListError]);

  useEffect(() => {
    if (!tauri || !live || tab === 'downloads') return;
    let cancelled = false;

    const kind = tab === 'latest' ? 'latest' : tab === 'created' ? 'created' : 'trending';
    const cacheKey = tone3000CacheKey(kind);
    const force = forceRefreshRef.current;
    forceRefreshRef.current = false;
    if (!force) {
      const cached = readTone3000Cache(cacheKey);
      if (cached) {
        setTones(cached);
        setListLoading(false);
        return;
      }
    }

    setListLoading(true);
    let request = catalogRequests.get(cacheKey);
    if (!request) {
      request = tauriClient.tone3000List(kind);
      catalogRequests.set(cacheKey, request);
      void request.finally(() => catalogRequests.delete(cacheKey)).catch(() => undefined);
    }
    void request
      .then((list) => {
        if (cancelled) return;
        setTones(list);
        writeTone3000Cache(cacheKey, list);
      })
      .catch((error) => {
        if (!cancelled) handleListError(error);
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tauri, live, tab, refreshTick, handleListError]);

  const isLive = live && Boolean(status?.connected);
  const displayedTones =
    !isLive && tab === 'created'
      ? TONE3000_TONES.filter((tone) => tone.creatorHandle === '@nightowl.tones')
      : tones;
  const waitingForStatus = tauri && status === null;

  const openTone = async (url: string) => {
    if (!isTauriRuntime()) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    try {
      await tauriClient.openTone3000Page(url);
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    }
  };

  const loadTone = (tone: Tone3000Tone, onLoaded: (full: Tone3000Tone) => void) => {
    if (isLive && tone.models.length === 0) {
      setDetailLoading(true);
      void tauriClient
        .tone3000GetTone(tone.id)
        .then(onLoaded)
        .catch((error) => notify(ipcErrorMessage(error), 'bad'))
        .finally(() => setDetailLoading(false));
      return;
    }
    onLoaded(tone);
  };

  const openToneDetail = (tone: Tone3000Tone) => {
    loadTone(tone, setSelectedTone);
  };

  const startFlow = async (
    prompt: 'select_tone' | null,
    message: string,
  ) => {
    if (!tauri || !status?.configured) return;
    flowPendingRef.current = true;
    setFlowMarker(true);
    flowKindRef.current = prompt === 'select_tone' ? 'select_tone' : 'sign_in';
    setFlow('waiting');
    setFlowMessage('');
    notify(message, 'neutral');
    try {
      await tauriClient.tone3000BeginSelect(null, null, prompt);
    } catch (error) {
      flowPendingRef.current = false;
      setFlowMarker(false);
      flowKindRef.current = null;
      const nextMessage = ipcErrorMessage(error);
      setFlow('error');
      setFlowMessage(nextMessage);
      notify(nextMessage, 'bad');
    }
  };

  const beginSelect = () =>
    startFlow(null, 'Complete TONE3000 sign-in in your browser.');

  const browseCatalog = () => {
    if (!tauri || !status?.configured) {
      void openTone('https://www.tone3000.com/');
      return;
    }
    return startFlow('select_tone', 'Choose a tone in your browser.');
  };

  const signOut = async () => {
    try {
      await tauriClient.tone3000SignOut();
      clearTone3000Cache();
      setLive(false);
      setStatus((current) =>
        current ? { ...current, connected: false, account: null } : current,
      );
      setAccountCache(null);
      storeCachedAccount(null);
      setDownloads(loadTone3000Downloads());
      setTones(TONE3000_TONES);
      notify('TONE3000 disconnected', 'neutral');
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    }
  };

  const chooseSlot = (tone: Tone3000Tone, model: Tone3000Model) => {
    if (downloadBusy) return;
    setPicker({ tone, model });
  };

  const downloadTone = (tone: Tone3000Tone) => {
    if (downloadBusy) return;
    loadTone(tone, (full) => {
      const model = full.models[0];
      if (!model) {
        notify('This TONE3000 tone has no downloadable models', 'warn');
        return;
      }
      chooseSlot(full, tone3000DefaultModel(full));
    });
  };

  const saveOnly = (tone: Tone3000Tone, model: Tone3000Model) => {
    if (isLive) {
      setDownloadBusy(model.id);
      void tauriClient
        .tone3000DownloadModel({
          toneId: tone.id,
          toneTitle: tone.title,
          creatorHandle: tone.creatorHandle,
          license: tone.license,
          modelId: model.id,
        })
        .then((result) => {
          setDownloads((current) => [result.record, ...current]);
          addActivity('TONE3000 saved', `${tone.title} · ${result.name}`, 'good');
          notify(`${result.name} saved to the app`, 'good');
        })
        .catch((error) => notify(ipcErrorMessage(error), 'bad'))
        .finally(() => setDownloadBusy(null));
      return;
    }
    if (useAppStore.getState().connection.mode !== 'demo') {
      notify('Live TONE3000 downloads are not configured in this build', 'warn');
      return;
    }
    const entry: Tone3000Download = {
      id: `download-${Date.now()}`,
      toneId: tone.id,
      modelId: model.id,
      toneTitle: tone.title,
      modelName: model.name,
      creatorHandle: tone.creatorHandle,
      format: model.format,
      target: null,
      slot: null,
      downloadedAt: new Date().toISOString(),
    };
    setDownloads((current) => [entry, ...current]);
    addActivity('TONE3000 saved', `${tone.title} · ${model.name}`, 'good');
    notify(`${model.name} saved to the app`, 'good');
  };

  const confirmDownload = (target: string, slot: number) => {
    if (!picker) return;
    const { tone, model } = picker;
    const targetList = lists.find((list) => list.id === target);
    if (!targetList) {
      notify('That slot list is not available', 'bad');
      return;
    }
    if (isLive) {
      setPicker(null);
      setDownloadBusy(model.id);
      void tauriClient
        .tone3000DownloadModel({
          toneId: tone.id,
          toneTitle: tone.title,
          creatorHandle: tone.creatorHandle,
          license: tone.license,
          modelId: model.id,
          target,
          slot,
        })
        .then((result) => {
          const accepted = addUpload({
            name: result.name,
            size: result.size,
            kind: result.kind as 'nam' | 'pnam' | 'ir' | 'vxamp',
            target,
            slot,
            path: result.path,
          });
          setDownloads((current) => [result.record, ...current]);
          addActivity(
            'TONE3000 download',
            `${tone.title} · ${targetList.label} slot ${slot + 1}`,
            'good',
          );
          if (accepted) {
            notify(`Downloaded ${tone.title} to ${targetList.label} slot ${slot + 1}`, 'good');
          } else {
            notify(`${result.name} saved; the upload queue was busy`, 'warn');
          }
        })
        .catch((error) => notify(ipcErrorMessage(error), 'bad'))
        .finally(() => setDownloadBusy(null));
      return;
    }
    if (useAppStore.getState().connection.mode !== 'demo') {
      notify('Live TONE3000 downloads are not configured in this build', 'warn');
      return;
    }
    const accepted = addUpload({
      name: `${model.name}.${model.format === 'ir' ? 'wav' : 'nam'}`,
      size: model.sizeBytes,
      kind: model.format,
      target,
      slot,
    });
    if (!accepted) return;
    const entry: Tone3000Download = {
      id: `download-${Date.now()}`,
      toneId: tone.id,
      modelId: model.id,
      toneTitle: tone.title,
      modelName: model.name,
      creatorHandle: tone.creatorHandle,
      format: model.format,
      target,
      slot,
      downloadedAt: new Date().toISOString(),
    };
    setDownloads((current) => [entry, ...current]);
    addActivity(
      'TONE3000 download',
      `${tone.title} · ${targetList.label} slot ${slot + 1}`,
      'good',
    );
    notify(`Downloaded ${tone.title} to ${targetList.label} slot ${slot + 1}`, 'good');
    setPicker(null);
  };

  const openDownloadsFolder = async () => {
    if (!tauri) {
      notify('The downloads folder is only available in the desktop app.', 'neutral');
      return;
    }
    try {
      await tauriClient.openTone3000DownloadsFolder();
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    }
  };

  const changeDownloadsFolder = async () => {
    if (!tauri) {
      notify('The downloads folder is only available in the desktop app.', 'neutral');
      return;
    }
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        directory: true,
        defaultPath: downloadSettings?.downloadsDir,
        title: 'Choose the TONE3000 downloads folder',
      });
      if (typeof selected !== 'string' || !selected) return;
      const next = await tauriClient.tone3000SetDownloadsDir(selected);
      setDownloadSettings(next);
      if (isLive) {
        setDownloads(await tauriClient.tone3000ListDownloads());
      }
      notify(`TONE3000 downloads now save to ${next.downloadsDir}`, 'good');
      addActivity('TONE3000 downloads folder changed', next.downloadsDir, 'neutral');
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    }
  };

  const clearDownloads = async () => {
    if (isLive) {
      try {
        await tauriClient.tone3000ClearDownloads();
        setDownloads([]);
        notify('TONE3000 downloads cleared', 'neutral');
      } catch (error) {
        notify(ipcErrorMessage(error), 'bad');
      }
      return;
    }
    setDownloads([]);
    notify('TONE3000 downloads cleared', 'neutral');
  };

  const removeDownload = async (download: Tone3000Download) => {
    setDeleting(download.id);
    try {
      let removed = true;
      if (isLive) {
        removed = await tauriClient.tone3000DeleteDownload(download.id);
      }
      setDownloads((current) => current.filter((item) => item.id !== download.id));
      if (removed) {
        addActivity('TONE3000 download deleted', download.modelName, 'warn');
        notify(`Deleted ${download.modelName}`, 'good');
      } else {
        notify('That download was already removed', 'warn');
      }
    } catch (error) {
      notify(ipcErrorMessage(error), 'bad');
    } finally {
      setDeleting(null);
      setDeleteTarget(null);
    }
  };

  const refresh = () => {
    if (isLive) {
      forceRefreshRef.current = true;
      setRefreshTick((current) => current + 1);
      return;
    }
    notify('TONE3000 demo catalog refreshed', 'neutral');
  };

  return (
    <div className="tone3000-view">
      <header className="view-head tone3000-view__head">
        <div className="view-head__title">
          <span className="eyebrow">External library / NAM &amp; IR</span>
          <h1>TONE3000</h1>
          {!isLive && (
            <span className="view-head__meta">
              {waitingForStatus
                ? 'Checking TONE3000 session…'
                : status?.configured === false
                  ? 'Demo catalog · TONE3000 client ID not configured'
                  : status && !status.connected
                    ? 'TONE3000 sign-in required'
                    : `Demo catalog · ${TONE3000_TONES.length} popular tones`}
            </span>
          )}
        </div>
        <div className="view-head__actions">
          {waitingForStatus ? (
            <span className="chip">
              <LoaderCircle className="spin" size={11} /> Checking
            </span>
          ) : !isLive ? (
            <span className="chip chip--warn">
              <CloudDownload size={11} /> {status?.configured ? 'Sign-in required' : 'Demo catalog'}
            </span>
          ) : null}
          {loading && (
            <span className="chip">
              <LoaderCircle className="spin" size={11} /> Loading
            </span>
          )}
          {downloadBusy && (
            <span className="chip chip--info">
              <LoaderCircle className="spin" size={11} /> Downloading
            </span>
          )}
          {isLive && flow === 'waiting' && (
            <button
              type="button"
              className="chip chip--info"
              title="Cancel waiting for the browser"
              onClick={() => void cancelFlow()}
            >
              <LoaderCircle className="spin" size={11} /> Browser open <X size={10} />
            </button>
          )}
          <button type="button" className="btn btn--sm" onClick={refresh}>
            <RefreshCw size={12} /> Refresh
          </button>
          <button
            type="button"
            className="btn btn--sm btn--primary"
            onClick={() => void browseCatalog()}
          >
            <ExternalLink size={12} /> Browse full catalog
          </button>
        </div>
      </header>

      {waitingForStatus ? (
        <div className="panel tone3000-loading">
          <LoaderCircle className="spin" size={18} /> Checking TONE3000 session…
        </div>
      ) : tauri && status?.configured && !status.connected ? (
        <Tone3000Connect
          flow={flow}
          message={flowMessage}
          onConnect={() => void beginSelect()}
          onCancel={() => void cancelFlow()}
          onBrowse={() => void browseCatalog()}
        />
      ) : detailLoading ? (
        <div className="panel tone3000-loading">
          <LoaderCircle className="spin" size={18} /> Loading TONE3000 tone…
        </div>
      ) : selectedTone ? (
        <ToneDetail
          tone={selectedTone}
          lists={lists}
          downloads={downloads}
          onBack={() => setSelectedTone(null)}
          onOpenTone={(url) => void openTone(url)}
          onChooseSlot={chooseSlot}
          onSaveOnly={saveOnly}
        />
      ) : (
        <div className="tone3000-layout">
          <section className="panel tone3000-main">
            <div className="tone3000-toolbar">
              <div className="segmented" role="group" aria-label="TONE3000 lists">
                <button
                  type="button"
                  aria-pressed={tab === 'popular'}
                  onClick={() => setTab('popular')}
                >
                  Popular Tones
                </button>
                <button
                  type="button"
                  aria-pressed={tab === 'latest'}
                  onClick={() => setTab('latest')}
                >
                  Latest
                </button>
                <button
                  type="button"
                  aria-pressed={tab === 'downloads'}
                  onClick={() => setTab('downloads')}
                >
                  My downloads · {downloads.length}
                </button>
                <button
                  type="button"
                  aria-pressed={tab === 'created'}
                  onClick={() => setTab('created')}
                >
                  My T3K tones
                </button>
              </div>
              <span className="tone3000-toolbar__meta">
                {tab === 'downloads'
                  ? `${downloads.length} saved`
                  : tab === 'created'
                    ? `${displayedTones.length} tones · uploaded by you`
                    : `${tones.length} tones · sorted by ${tab === 'latest' ? 'newest' : 'popularity'}`}
              </span>
            </div>

            {tab === 'downloads' ? (
              downloadsLoading && downloads.length === 0 ? (
                <div className="tone3000-loading">
                  <LoaderCircle className="spin" size={18} /> Loading downloads…
                </div>
              ) : (
                <div className="tone3000-downloads">
                  {downloads.length === 0 ? (
                    <div className="tone3000-empty">
                      <CloudDownload size={22} />
                      <p>No TONE3000 downloads yet.</p>
                      <span className="hint">Download a model from Popular Tones or Latest to see it here.</span>
                    </div>
                  ) : (
                    downloads.map((download) => (
                      <div key={download.id} className="tone3000-download-row">
                        <span className={`tone3000-download-row__icon tone3000-download-row__icon--${download.format}`}>
                          {download.format === 'ir' ? 'IR' : 'NAM'}
                        </span>
                        <div className="tone3000-download-row__main">
                          <strong>{download.modelName}</strong>
                          <span>
                            {download.creatorHandle} · {targetLabel(lists, download.target)}
                            {download.slot != null ? ` · slot ${download.slot + 1}` : ''}
                          </span>
                        </div>
                        <span className="chip">{download.format === 'ir' ? 'WAV' : 'NAM'}</span>
                        <span className="tone3000-download-row__date mono">
                          {tone3000Date(download.downloadedAt)}
                        </span>
                        {deleteTarget === download.id ? (
                          <span className="tone3000-download-row__confirm">
                            <span className="hint">Delete?</span>
                            <button
                              type="button"
                              className="btn btn--sm btn--danger"
                              disabled={deleting === download.id}
                              onClick={() => void removeDownload(download)}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm"
                              onClick={() => setDeleteTarget(null)}
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Delete ${download.modelName}`}
                            title="Delete download"
                            onClick={() => setDeleteTarget(download.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )
            ) : listLoading && tones.length === 0 ? (
              <div className="tone3000-loading">
                <LoaderCircle className="spin" size={18} /> Loading tones…
              </div>
            ) : displayedTones.length === 0 ? (
              <div className="tone3000-empty">
                <CloudDownload size={22} />
                <p>
                  {tab === 'created'
                    ? 'You have not uploaded any TONE3000 tones yet.'
                    : 'No TONE3000 tones are available.'}
                </p>
                <span className="hint">
                  {tab === 'created'
                    ? 'Tones you upload to TONE3000 appear here.'
                    : 'Try Refresh or browse the full catalog.'}
                </span>
              </div>
            ) : (
              <div className="tone3000-grid">
                {displayedTones.map((tone) => (
                  <ToneCard
                    key={tone.id}
                    tone={tone}
                    onView={() => openToneDetail(tone)}
                    onDownload={() => downloadTone(tone)}
                  />
                ))}
              </div>
            )}

            <footer className="tone3000-main__foot">
              <span>Full search and preview via tone3000.com</span>
            </footer>
          </section>

          <aside className="tone3000-sidebar">
            <section className="panel tone3000-side-card">
              <header className="tone3000-side-card__head">
                <Tone3000Mark />
                <h2>TONE3000 session</h2>
                <span className={`chip ${isLive ? 'chip--good' : 'chip--warn'}`}>
                  {isLive ? 'Connected' : 'Disconnected'}
                </span>
              </header>
              {isLive ? (
                <div className="tone3000-session">
                  <div>
                    <strong>{status?.account ?? accountCache ?? 'TONE3000 session'}</strong>
                    <span>
                      {reconnecting
                        ? 'Refreshing session…'
                        : 'Connected session · token stored locally'}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="tone3000-session">
                  <div>
                    <strong>
                      {accountCache ?? (status?.configured ? 'TONE3000' : '@nightowl.tones')}
                    </strong>
                    <span>
                      {status?.configured
                        ? 'TONE3000 account not connected'
                        : 'Demo adapter · live OAuth not configured'}
                    </span>
                  </div>
                </div>
              )}
              <div className="tone3000-side-card__actions">
                {isLive ? (
                  <>
                    <button
                      type="button"
                      className="btn btn--sm"
                      disabled={reconnecting}
                      onClick={() => void reconnectSession()}
                    >
                      {reconnecting ? 'Reconnecting…' : 'Reconnect'}
                    </button>
                    <button type="button" className="btn btn--sm" onClick={() => void signOut()}>
                      Disconnect
                    </button>
                  </>
                ) : status?.configured ? (
                  <button type="button" className="btn btn--sm btn--primary" onClick={() => void beginSelect()}>
                    Connect
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => void browseCatalog()}
                >
                  <ExternalLink size={11} /> Browse full catalog
                </button>
              </div>
              {!isLive && (
                <p className="hint">
                  {status?.configured
                    ? 'Connect your account to load the live catalog, or use Browse full catalog to pick a tone.'
                    : 'Set STOMPSTATION_TONE3000_CLIENT_ID to enable the live client. This build shows preview data.'}
                </p>
              )}
            </section>

            <section className="panel tone3000-side-card">
              <header className="tone3000-side-card__head">
                <span className="tone3000-side-icon">▣</span>
                <h2>Downloads</h2>
                <div className="tone3000-side-card__head-actions">
                  {!mobile && (
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => void changeDownloadsFolder()}
                    >
                      Change
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Open TONE3000 downloads folder"
                    title="Open downloads folder"
                    onClick={() => void openDownloadsFolder()}
                  >
                    <FolderOpen size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Clear TONE3000 downloads"
                    onClick={() => void clearDownloads()}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </header>
              <div className="tone3000-storage-path" title={downloadSettings?.downloadsDir}>
                {downloadSettings?.downloadsDir ?? 'Loading downloads folder…'}
              </div>
              <div className="tone3000-storage-meta">
                <span>{downloads.length} models</span>
                <span>
                  {mobile
                    ? 'App storage'
                    : downloadSettings &&
                        downloadSettings.downloadsDir !== downloadSettings.defaultDownloadsDir
                      ? 'Custom folder'
                      : 'Default folder'}
                </span>
              </div>
            </section>

            <div className="tone3000-powered-side">
              Powered by <strong>TONE3000</strong>
            </div>
          </aside>
        </div>
      )}

      <Tone3000SlotPicker
        open={Boolean(picker)}
        tone={picker?.tone ?? null}
        model={picker?.model ?? null}
        lists={lists}
        onClose={() => setPicker(null)}
        onConfirm={confirmDownload}
        onSaveOnly={() => {
          if (picker) saveOnly(picker.tone, picker.model);
          setPicker(null);
        }}
      />
    </div>
  );
};
