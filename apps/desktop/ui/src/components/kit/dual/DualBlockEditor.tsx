import { useEffect, useState } from 'react';
import { dualBlockLayout } from '../../../lib/dualBlockLayout';
import { useMediaQuery } from '../../../lib/useMediaQuery';
import type { Block } from '../../../types';
import { LaneCard } from './LaneCard';
import { StereoStrip } from './StereoStrip';

export const DualBlockEditor = ({
  block,
  pending,
  linkable,
  onControl,
  onModel,
  onLaneModel,
  onLaneEnabled,
}: {
  block: Block;
  pending: Set<string>;
  linkable: boolean;
  onControl: (id: string, value: number | string | boolean) => void;
  onModel: (model: string) => void;
  onLaneModel: (model: string) => void;
  onLaneEnabled: (enabled: boolean) => void;
}) => {
  const layout = dualBlockLayout(block);
  const compact = useMediaQuery('(max-width: 760px)');
  const [activeLane, setActiveLane] = useState<'A' | 'B'>('A');
  const hasLaneB = Boolean(layout?.laneB);

  useEffect(() => {
    if (!hasLaneB && activeLane !== 'A') setActiveLane('A');
  }, [hasLaneB, activeLane]);

  if (!layout) return null;

  return (
    <div className="dual-block">
      {compact && layout.laneB && (
        <div className="dual-block__tabs" role="tablist" aria-label="Lanes">
          <button
            type="button"
            role="tab"
            id="dual-lane-a-tab"
            aria-controls="dual-lane-a"
            aria-selected={activeLane === 'A'}
            onClick={() => setActiveLane('A')}
          >
            <span className="dual-block__tab-badge">A</span>
            <strong>{layout.laneA.model || 'Lane A'}</strong>
          </button>
          <button
            type="button"
            role="tab"
            id="dual-lane-b-tab"
            aria-controls="dual-lane-b"
            aria-selected={activeLane === 'B'}
            onClick={() => setActiveLane('B')}
          >
            <span className="dual-block__tab-badge">B</span>
            <strong>{layout.laneB.model || 'Lane B'}</strong>
          </button>
        </div>
      )}

      <div
        className={`dual-block__lanes${layout.laneB ? '' : ' dual-block__lanes--single'}`}
      >
        {(!compact || !layout.laneB || activeLane === 'A') && (
          <LaneCard
            lane={layout.laneA}
            family={layout.family}
            pending={pending}
            linkable={linkable}
            onControl={onControl}
            onModel={onModel}
            panelId={compact && layout.laneB ? 'dual-lane-a' : undefined}
          />
        )}
        {layout.laneB && (!compact || activeLane === 'B') && (
          <LaneCard
            lane={layout.laneB}
            family={layout.family}
            pending={pending}
            linkable={linkable}
            onControl={onControl}
            onModel={onLaneModel}
            onToggle={onLaneEnabled}
            panelId={compact && layout.laneB ? 'dual-lane-b' : undefined}
          />
        )}
      </div>

      <StereoStrip
        family={layout.family}
        shared={layout.shared}
        panA={layout.panA}
        panB={layout.panB}
        pending={pending}
        linkable={linkable}
        onControl={onControl}
      />
    </div>
  );
};
