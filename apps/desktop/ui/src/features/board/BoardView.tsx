import * as Dialog from '@radix-ui/react-dialog';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { AlertTriangle, ChevronDown, Eraser, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { SignalChain } from '../../components/kit/SignalChain';
import { Inspector } from '../../components/kit/Inspector';
import { PresetRail } from '../../components/kit/PresetRail';
import { UtilityRail } from '../../components/kit/UtilityRail';
import { useAppStore } from '../../stores/useAppStore';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { MobileBoard } from './MobileBoard';

/** Set once so a view remount does not emit a second first-paint mark. */
let boardPainted = false;

export const BoardView = () => {
  const blockCount = useAppStore((state) => state.blocks.length);
  const fixedCount = useAppStore((state) => state.blocks.filter((block) => block.fixed).length);
  const connected = useAppStore((state) => state.connection.connected);
  const autoSearch = useAppStore((state) => state.connection.autoSearch);
  const clearChain = useAppStore((state) => state.clearChain);
  const phone = useMediaQuery('(max-width: 620px)');
  const [confirmClear, setConfirmClear] = useState(false);
  const chainActions = useRef<HTMLButtonElement>(null);

  // Inert startup instrumentation: mark the first time the board has painted,
  // after commit and the next animation frame. Plan 3 reads this mark for a
  // real first-content-paint number; nothing in Plan 1's baseline consumes it.
  useEffect(() => {
    if (boardPainted || typeof performance === 'undefined') return;
    const frame = window.requestAnimationFrame(() => {
      if (boardPainted) return;
      boardPainted = true;
      performance.mark('stomp:board-painted');
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const returnToChainActions = () =>
    requestAnimationFrame(() => chainActions.current?.focus());
  const fixed = fixedCount;
  const movable = blockCount - fixed;

  if (phone) {
    return <MobileBoard />;
  }

  return (
    <div className="board-view">
      <section className="chain-hero panel" aria-label="Signal chain">
        <header className="view-head chain-hero__head">
          <div className="view-head__title">
            <span className="eyebrow">Board / signal path</span>
            <h1>Signal chain</h1>
            <span className="view-head__meta mono">
              {blockCount} blocks · {fixed} fixed ·{' '}
              {connected
                ? 'live'
                : autoSearch === 'searching'
                  ? 'reconnecting'
                  : 'offline'}
            </span>
          </div>
          <div className="view-head__actions">
            <div className="view-head__hint">
              <span>drag to reorder</span>
              <span>right-click to bypass</span>
              {blockCount > 10 && <span>scroll for more</span>}
            </div>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  ref={chainActions}
                  type="button"
                  className="btn btn--sm btn--ghost"
                  aria-label="Chain actions"
                >
                  Chain…
                  <ChevronDown size={12} aria-hidden="true" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="menu" sideOffset={6} align="end">
                  <DropdownMenu.Label className="menu__label">Signal chain</DropdownMenu.Label>
                  <DropdownMenu.Item
                    className="menu__item menu__item--danger"
                    disabled={movable === 0}
                    onSelect={() => setConfirmClear(true)}
                  >
                    <span>
                      <strong>Clear chain</strong>
                      <small>Remove every movable block</small>
                    </span>
                    <Eraser size={12} aria-hidden="true" />
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </header>
        <SignalChain />
      </section>

      <div className="board-workbench">
        <PresetRail />
        <div className="board-workbench__main">
          <div className="workbench-meta">
            <span className="eyebrow">Inspector</span>
          </div>
          <Inspector />
        </div>
        <UtilityRail />
      </div>

      <Dialog.Root
        open={confirmClear}
        onOpenChange={(open) => {
          setConfirmClear(open);
          if (!open) returnToChainActions();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content
            className="dialog-content"
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              chainActions.current?.focus();
            }}
          >
            <div className="dialog-head">
              <div>
                <Dialog.Title className="dialog-title">Clear signal chain?</Dialog.Title>
                <Dialog.Description className="hint">
                  Remove every movable block from the current patch. Fixed blocks and chain
                  connectors are preserved. This cannot be undone unless you save the patch
                  first.
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="icon-btn" aria-label="Close clear chain dialog">
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>
            <div className="dialog-body">
              <p className="preflight__warning">
                <AlertTriangle size={12} aria-hidden="true" /> {movable} movable block
                {movable === 1 ? '' : 's'} will be removed.
              </p>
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
                  clearChain();
                  setConfirmClear(false);
                }}
              >
                Clear chain
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
};
