import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { ActivityEntry } from '../../types';

export interface ActivityListProps {
  entries: ActivityEntry[];
  variant?: 'compact' | 'full';
  className?: string;
}

export const ActivityList = ({
  entries,
  variant = 'full',
  className,
}: ActivityListProps) => {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });

  return (
    <ul
      className={['activity-list', `activity-list--${variant}`, className]
        .filter(Boolean)
        .join(' ')}
    >
      {entries.map((entry) => {
        const isExpanded = expanded.has(entry.id);
        return (
          <li
            key={entry.id}
            className={`activity-item${isExpanded ? ' activity-item--expanded' : ''}`}
          >
            <span
              className={`activity-dot activity-dot--${entry.tone ?? 'neutral'}`}
              aria-hidden="true"
            />
            {entry.detail ? (
              <button
                type="button"
                className="activity-item__body activity-item__body--toggle"
                aria-expanded={isExpanded}
                title={isExpanded ? 'Collapse message' : 'Show full message'}
                onClick={() => toggle(entry.id)}
              >
                <span className="activity-item__title">
                  <strong>{entry.title}</strong>
                  <ChevronDown
                    className="activity-item__chevron"
                    size={11}
                    aria-hidden="true"
                  />
                </span>
                <span className="activity-item__detail">{entry.detail}</span>
              </button>
            ) : (
              <div className="activity-item__body">
                <strong>{entry.title}</strong>
              </div>
            )}
            <span className="activity-item__time mono">{entry.time}</span>
          </li>
        );
      })}
    </ul>
  );
};
