import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { MoreHorizontal } from 'lucide-react';
import { useRef, useState } from 'react';
import { useAppStore } from '../../stores/useAppStore';
import type { Control, MidiController, MidiLink } from '../../types';
import { isOptionControl } from './optionControl';

/**
 * Once-per-session confirmation for the first global link. A module-level flag
 * is enough because a session is the lifetime of the app process.
 */
let globalLinkConfirmed = false;

/** Reset the once-per-session global-link confirmation (used by tests). */
export const resetGlobalLinkConfirmation = (): void => {
  globalLinkConfirmed = false;
};

/**
 * A continuous control can be linked to a MIDI controller. Option switches
 * (`pfloat` with options) are discrete and are never link targets in v1.
 */
export const isLinkableControl = (control: Control): boolean =>
  (control.kind === 'float' || control.kind === 'pfloat' || control.kind === 'number') &&
  !isOptionControl(control);

/** A resolved link on a controller that points at a specific control path. */
export interface ControlLink {
  controller: MidiController;
  link: MidiLink;
}

const occupiedLinks = (controller: MidiController): MidiLink[] =>
  controller.links.filter((link) => link.path !== null);

const linkCount = (controller: MidiController): number => occupiedLinks(controller).length;

/** Compact badge code: `C1..C3` for preset, `G1..G3` for global controllers. */
export const controllerCode = (controller: MidiController): string =>
  controller.scope === 'global' ? `G${controller.index}` : `C${controller.index}`;

const matchesControl = (link: MidiLink, controlId: string): boolean => {
  const paths = [link.path, link.target?.path];
  // Demo block control ids are short (`drive.gain`) while link/target paths use
  // full node paths (`root\app\drive\gain`). Match exactly first, then accept a
  // block+control suffix so badges and "already linked" still resolve in the
  // browser demo.
  const short = controlId.replace(/\./g, '\\');
  return paths.some(
    (path) => path === controlId || path === short || path?.endsWith(`\\${short}`),
  );
};

/** Every link (any state) whose target path matches the control. */
export const controlLinksFor = (
  controllers: MidiController[],
  controlId: string,
): ControlLink[] => {
  const out: ControlLink[] = [];
  for (const controller of controllers) {
    for (const link of controller.links) {
      if (matchesControl(link, controlId)) out.push({ controller, link });
    }
  }
  return out;
};

const STATE_RANK: Record<string, number> = {
  active: 0,
  inactive: 1,
  unsupported: 2,
  missing: 3,
};

const stateRank = (link: MidiLink): number => STATE_RANK[link.state ?? ''] ?? 4;

const linkStateText = (link: MidiLink): string => {
  switch (link.state) {
    case 'active':
      return 'Active';
    case 'inactive':
      return link.detail ?? 'Not in this preset';
    case 'unsupported':
      return 'Not linkable in this version';
    case 'missing':
      return 'Missing';
    default:
      // A link with no resolved state is not necessarily active; stay neutral.
      return 'Linked';
  }
};

/** Active (currently meaningful) links for the badge. */
export const activeLinksFor = (
  controllers: MidiController[],
  controlId: string,
): ControlLink[] =>
  controlLinksFor(controllers, controlId).filter(({ link }) => link.state === 'active');

/** Badge text: the first active link's code, plus `+n` for the rest. */
export const linkBadgeText = (active: ControlLink[]): string => {
  if (active.length === 0) return '';
  const first = controllerCode(active[0].controller);
  return active.length > 1 ? `${first} +${active.length - 1}` : first;
};

/** Accessible/tooltip description listing every active link. */
export const linkBadgeLabel = (active: ControlLink[]): string =>
  active
    .map(({ controller, link }) => {
      const target = link.target
        ? `${link.target.block} · ${link.target.label}`
        : (link.path ?? '');
      return `${controller.label} · ${target} · ${Math.round(link.min)}–${Math.round(link.max)}%`;
    })
    .join('; ');

/** Compact badge showing the first active link (`C1`/`G2`) plus `+n`. */
export const ControlLinkBadge = ({ control }: { control: Control }) => {
  const controllers = useAppStore((state) => state.midi.controllers);
  const active = activeLinksFor(controllers, control.id);
  if (active.length === 0) return null;
  const label = linkBadgeLabel(active);
  return (
    <span className="control-link-badge" title={label} aria-label={label}>
      {linkBadgeText(active)}
    </span>
  );
};

export const ControlLinkMenu = ({
  control,
  className = '',
  open,
  onOpenChange,
}: {
  control: Control;
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) => {
  const controllers = useAppStore((state) => state.midi.controllers);
  const setControllerLink = useAppStore((state) => state.setControllerLink);
  const openMidiControllers = useAppStore((state) => state.openMidiControllers);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const [pendingGlobal, setPendingGlobal] = useState<{
    controller: MidiController;
    slot: number;
  } | null>(null);

  const linked = controlLinksFor(controllers, control.id).sort(
    (left, right) => stateRank(left.link) - stateRank(right.link),
  );
  const linkedControllers = new Set(linked.map(({ controller }) => controller.path));
  const preset = controllers.filter((controller) => controller.scope === 'preset');
  const global = controllers.filter((controller) => controller.scope === 'global');

  const firstEmptySlot = (controller: MidiController): number | null =>
    [1, 2, 3].find(
      (slot) => !controller.links.some((link) => link.slot === slot && link.path !== null),
    ) ?? null;

  const renderLinkTarget = (controller: MidiController) => {
    const count = linkCount(controller);
    const full = count >= 3;
    const already = linkedControllers.has(controller.path);
    const disabled = full || already;
    const empty = firstEmptySlot(controller);
    const detail = full ? 'full' : already ? 'already linked' : `${count} / 3 links used`;
    return (
      <DropdownMenu.Item
        key={controller.path}
        className="menu__item"
        data-controller-path={controller.path}
        disabled={disabled}
        onSelect={(event) => {
          if (empty == null) return;
          if (controller.scope === 'global' && !globalLinkConfirmed) {
            event.preventDefault();
            setPendingGlobal({ controller, slot: empty });
            return;
          }
          setControllerLink(controller.path, empty, control.id);
        }}
      >
        <span>
          <strong>{controller.label}</strong>
          <small>{detail}</small>
        </span>
      </DropdownMenu.Item>
    );
  };

  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          className={`control-link-menu${className ? ` ${className}` : ''}`}
          aria-label={`Link ${control.label} to a MIDI controller`}
          title="Link to MIDI controller"
        >
          <MoreHorizontal size={13} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="menu menu--link"
          sideOffset={4}
          align="end"
          collisionPadding={8}
        >
          {pendingGlobal ? (
            <>
              <DropdownMenu.Label className="menu__label">Global link</DropdownMenu.Label>
              <p className="control-link-warning">
                Global links apply to every preset. This target may not exist in another preset.
              </p>
              <DropdownMenu.Item
                className="menu__item"
                onSelect={() => {
                  globalLinkConfirmed = true;
                  const pending = pendingGlobal;
                  setPendingGlobal(null);
                  setControllerLink(pending.controller.path, pending.slot, control.id);
                }}
              >
                <span>
                  <strong>Link globally</strong>
                </span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="menu__item"
                onSelect={(event) => {
                  event.preventDefault();
                  setPendingGlobal(null);
                }}
              >
                <span>
                  <strong>Cancel</strong>
                </span>
              </DropdownMenu.Item>
            </>
          ) : (
            <>
              {linked.length > 0 && (
                <>
                  <DropdownMenu.Label className="menu__label">Active links</DropdownMenu.Label>
                  {linked.map(({ controller, link }) => (
                    <DropdownMenu.Item
                      key={`${controller.path}:${link.slot}`}
                      className="menu__item"
                      data-link-path={controller.path}
                      data-link-slot={link.slot}
                      onSelect={() => setControllerLink(controller.path, link.slot, null)}
                    >
                      <span>
                        <strong>{controller.label}</strong>
                        <small>
                          {linkStateText(link)} · {Math.round(link.min)}–{Math.round(link.max)}%
                        </small>
                      </span>
                      <span className="control-link-remove">Remove</span>
                    </DropdownMenu.Item>
                  ))}
                  <DropdownMenu.Separator className="menu__separator" />
                </>
              )}

              <DropdownMenu.Label className="menu__label">Link to</DropdownMenu.Label>
              {preset.map(renderLinkTarget)}
              <DropdownMenu.Separator className="menu__separator" />
              {global.map(renderLinkTarget)}
              <DropdownMenu.Separator className="menu__separator" />
              <DropdownMenu.Item
                className="menu__item"
                onSelect={() => openMidiControllers(undefined, triggerRef.current)}
              >
                <span>
                  <strong>Manage controllers</strong>
                  <small>Sources, learn, and links</small>
                </span>
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
};
