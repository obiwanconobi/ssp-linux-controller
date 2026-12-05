import { beforeEach, describe, expect, it } from 'vitest';
import type { Tone3000Tone } from '../data/tone3000';
import {
  clearTone3000Cache,
  readTone3000Cache,
  TONE3000_CACHE_TTL_MS,
  tone3000CacheKey,
  writeTone3000Cache,
} from './tone3000Cache';

const tone = (id: string): Tone3000Tone => ({
  id,
  rank: 1,
  title: `Tone ${id}`,
  creator: 'Creator',
  creatorHandle: '@creator',
  gear: 'amp',
  format: 'nam',
  architecture: 'A2',
  description: '',
  toneUrl: `https://www.tone3000.com/tones/${id}`,
  license: 'T3K',
  models: [],
  addedAt: '',
  palette: 'orange',
});

describe('TONE3000 list cache', () => {
  beforeEach(() => clearTone3000Cache());

  it('serves a list for five minutes', () => {
    const key = tone3000CacheKey('trending');
    writeTone3000Cache(key, [tone('a')], 1_000);
    expect(readTone3000Cache(key, 1_000 + TONE3000_CACHE_TTL_MS)).toHaveLength(1);
  });

  it('expires after five minutes', () => {
    const key = tone3000CacheKey('trending');
    writeTone3000Cache(key, [tone('a')], 1_000);
    expect(readTone3000Cache(key, 1_000 + TONE3000_CACHE_TTL_MS + 1)).toBeNull();
  });

  it('keeps list kinds separate and can be cleared', () => {
    const popular = tone3000CacheKey('trending');
    const latest = tone3000CacheKey('latest');
    writeTone3000Cache(popular, [tone('a')], 1_000);
    writeTone3000Cache(latest, [tone('b')], 1_000);
    expect(readTone3000Cache(popular, 1_000)?.[0].id).toBe('a');
    expect(readTone3000Cache(latest, 1_000)?.[0].id).toBe('b');
    clearTone3000Cache();
    expect(readTone3000Cache(popular, 1_000)).toBeNull();
  });
});
