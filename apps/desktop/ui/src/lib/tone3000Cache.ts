import type { Tone3000Tone } from '../data/tone3000';

/**
 * Session-only cache for the bounded TONE3000 lists. TONE3000's terms prohibit
 * mirroring/caching the catalog, so this deliberately stays in memory and
 * expires after five minutes; it is never written to disk.
 */
export const TONE3000_CACHE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry {
  at: number;
  tones: Tone3000Tone[];
}

const cache = new Map<string, CacheEntry>();

export const tone3000CacheKey = (kind: string): string => kind;

export const readTone3000Cache = (
  key: string,
  now = Date.now(),
): Tone3000Tone[] | null => {
  const entry = cache.get(key);
  if (!entry) return null;
  if (now - entry.at > TONE3000_CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry.tones;
};

export const writeTone3000Cache = (
  key: string,
  tones: Tone3000Tone[],
  now = Date.now(),
): void => {
  cache.set(key, { at: now, tones });
};

export const clearTone3000Cache = (): void => {
  cache.clear();
};
