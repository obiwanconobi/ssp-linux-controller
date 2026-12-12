import { useEffect, useRef, useState } from 'react';

interface LevelMeterProps {
  input: [number, number];
  output: [number, number];
  active?: boolean;
  compact?: boolean;
}

// The device meter range runs to +12 dB; at or above unity the signal is
// clipping. Latch the indicator for CLIP_HOLD_MS after the last clip so a
// brief overload stays visible while the level bar itself returns to normal.
const CLIP_LEVEL_DB = 0;
const CLIP_HOLD_MS = 3000;

const toPercent = (db: number) => {
  const clamped = Math.max(-60, Math.min(0, db));
  return ((clamped + 60) / 60) * 100;
};

const formatDb = (db: number) => `${db > -1 ? '+' : ''}${db.toFixed(0)}`;

const isClipping = (levels: [number, number]) =>
  levels.some((level) => level >= CLIP_LEVEL_DB);

export const LevelMeter = ({ input, output, active = true, compact = false }: LevelMeterProps) => {
  const bars = useRef<Array<HTMLDivElement | null>>([]);
  const peaks = useRef<Array<HTMLDivElement | null>>([]);
  const values = useRef<Array<HTMLSpanElement | null>>([]);
  const clipTimers = useRef<[number | undefined, number | undefined]>([undefined, undefined]);
  const levelsRef = useRef<[number, number, number, number]>([...input, ...output]);
  levelsRef.current = [...input, ...output];
  const [clipped, setClipped] = useState<[boolean, boolean]>([false, false]);

  useEffect(() => {
    let frame = 0;
    const peakValues = [0, 0, 0, 0];
    let last = 0;
    const paint = () => {
      levelsRef.current.forEach((base, index) => {
        const level = Math.max(-60, Math.min(0, base));
        const percent = toPercent(level);
        peakValues[index] = Math.max(percent, peakValues[index] - 0.55);
        if (bars.current[index]) bars.current[index]!.style.setProperty('--level', `${percent}%`);
        if (peaks.current[index]) peaks.current[index]!.style.setProperty('--peak', `${peakValues[index]}%`);
        if (values.current[index]) values.current[index]!.textContent = formatDb(level);
      });
    };
    if (!active) {
      paint();
      return;
    }
    const tick = (time: number) => {
      if (time - last > 55) {
        last = time;
        paint();
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active]);

  useEffect(() => {
    if (!active) {
      clipTimers.current.forEach((timer) => window.clearTimeout(timer));
      clipTimers.current = [undefined, undefined];
      setClipped((current) => (current[0] || current[1] ? [false, false] : current));
      return;
    }

    ([input, output] as const).forEach((levels, row) => {
      if (!isClipping(levels)) return;
      const index = row as 0 | 1;
      window.clearTimeout(clipTimers.current[index]);
      setClipped((current) => {
        if (current[index]) return current;
        return index === 0 ? [true, current[1]] : [current[0], true];
      });
      clipTimers.current[index] = window.setTimeout(() => {
        clipTimers.current[index] = undefined;
        setClipped((current) => {
          if (!current[index]) return current;
          return index === 0 ? [false, current[1]] : [current[0], false];
        });
      }, CLIP_HOLD_MS);
    });
  }, [active, input, output]);

  useEffect(
    () => () => {
      clipTimers.current.forEach((timer) => window.clearTimeout(timer));
    },
    [],
  );

  return (
    <div className={`level-meter${compact ? ' level-meter--compact' : ''}`} aria-label="Stereo level meters">
      {[
        { label: 'IN', name: 'Input', pair: input, offset: 0, clipped: clipped[0] },
        { label: 'OUT', name: 'Output', pair: output, offset: 2, clipped: clipped[1] },
      ].map((row) => (
        <div className="level-meter__row" key={row.label}>
          <span className="level-meter__label">{row.label}</span>
          <div className="level-meter__tracks">
            {row.pair.map((level, index) => (
              <div className="level-meter__track" key={index}>
                <div
                  className="level-meter__fill"
                  ref={(element) => {
                    bars.current[row.offset + index] = element;
                  }}
                  style={{ '--level': `${toPercent(level)}%` } as React.CSSProperties}
                />
                <div
                  className="level-meter__peak"
                  ref={(element) => {
                    peaks.current[row.offset + index] = element;
                  }}
                  style={{ '--peak': `${toPercent(level)}%` } as React.CSSProperties}
                />
              </div>
            ))}
          </div>
          <span
            className={`level-meter__clip${row.clipped ? ' level-meter__clip--on' : ''}`}
            role="img"
            aria-label={`${row.name} clipping: ${row.clipped ? 'on' : 'off'}`}
            title={`${row.name} clip indicator`}
          />
          {!compact && (
            <span
              className="level-meter__db"
              ref={(element) => {
                values.current[row.offset] = element;
              }}
            >
              {formatDb(row.pair[0])}
            </span>
          )}
        </div>
      ))}
    </div>
  );
};
