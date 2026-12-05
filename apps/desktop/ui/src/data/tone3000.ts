/**
 * Demo catalog for the TONE3000 tab. The live integration will replace this
 * with authenticated trending/latest/downloaded responses from the Rust
 * TONE3000 client; keep these shapes stable when wiring the API.
 */
export type Tone3000Gear =
  | 'amp'
  | 'amp-cab'
  | 'pedal'
  | 'outboard'
  | 'experimental'
  | 'cab'
  | 'space';

export type Tone3000Format = 'nam' | 'ir';

export type Tone3000Palette = 'orange' | 'blue' | 'amber' | 'red' | 'green' | 'violet';

export interface Tone3000Model {
  id: string;
  name: string;
  format: Tone3000Format;
  architecture?: 'A1' | 'A2';
  sizeBytes: number;
  sampleRate?: number;
}

export interface Tone3000Tone {
  id: string;
  rank: number;
  title: string;
  creator: string;
  creatorHandle: string;
  gear: Tone3000Gear;
  format: Tone3000Format;
  architecture: 'A1' | 'A2';
  description: string;
  toneUrl: string;
  imageUrl?: string;
  creatorAvatarUrl?: string;
  license: string;
  models: Tone3000Model[];
  modelsCount?: number;
  sizeBytes?: number;
  addedAt: string;
  palette: Tone3000Palette;
}

export interface Tone3000Download {
  id: string;
  toneId: string;
  modelId: string;
  toneTitle: string;
  modelName: string;
  creatorHandle: string;
  format: Tone3000Format;
  target: string | null;
  slot: number | null;
  downloadedAt: string;
  path?: string;
  bytes?: number;
  license?: string;
}

export const TONE3000_GEAR_LABELS: Record<Tone3000Gear, string> = {
  amp: 'Amp',
  'amp-cab': 'Amp + Cab',
  pedal: 'Pedal',
  outboard: 'Outboard',
  experimental: 'Experimental',
  cab: 'Cab',
  space: 'Space',
};

const TONE3000_BASE = 'https://www.tone3000.com';

const toneUrl = (slug: string): string => `${TONE3000_BASE}/tones/${slug}`;

export const TONE3000_TONES: Tone3000Tone[] = [
  {
    id: 'amber-ford-lead',
    rank: 1,
    title: 'Amber Ford — Lead',
    creator: 'Night Owl Tones',
    creatorHandle: '@nightowl.tones',
    gear: 'amp-cab',
    format: 'nam',
    architecture: 'A2',
    description:
      'Warm, vocal lead profile with a fat low midrange and a smooth top end. Captured through a 2×12 cab with a 57/121 blend.',
    toneUrl: toneUrl('amber-ford-lead'),
    license: 'T3K',
    addedAt: '2026-11-30T18:40:00Z',
    palette: 'orange',
    models: [
      {
        id: 'amber-standard',
        name: 'Amber Ford — Lead · Standard',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 294_425,
      },
      {
        id: 'amber-lite',
        name: 'Amber Ford — Lead · Lite',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 118_000,
      },
      {
        id: 'amber-feather',
        name: 'Amber Ford — Lead · Feather',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 82_000,
      },
      {
        id: 'amber-legacy',
        name: 'Amber Ford — Lead · Legacy',
        format: 'nam',
        architecture: 'A1',
        sizeBytes: 1_400_000,
      },
    ],
  },
  {
    id: 'matchless-brave-clean',
    rank: 2,
    title: 'Matchless Brave — Clean',
    creator: 'Valve Room',
    creatorHandle: '@valve.room',
    gear: 'amp-cab',
    format: 'nam',
    architecture: 'A2',
    description:
      'Chimey, edge-of-breakup clean from a DC-30. Great platform for pedals and stacked delays.',
    toneUrl: toneUrl('matchless-brave-clean'),
    license: 'T3K',
    addedAt: '2026-11-29T11:20:00Z',
    palette: 'blue',
    models: [
      {
        id: 'matchless-standard',
        name: 'Matchless Brave — Clean · Standard',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 205_000,
      },
      {
        id: 'matchless-lite',
        name: 'Matchless Brave — Clean · Lite',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 96_000,
      },
    ],
  },
  {
    id: 'plexi-1959-crunch',
    rank: 3,
    title: 'Plexi 1959 — Crunch',
    creator: 'Studio Ghost',
    creatorHandle: '@studio.ghost',
    gear: 'amp',
    format: 'nam',
    architecture: 'A2',
    description:
      'Classic Super Lead crunch with bite and bloom. Captured DI, so cab IRs stay your choice.',
    toneUrl: toneUrl('plexi-1959-crunch'),
    license: 'T3K',
    addedAt: '2026-11-28T09:15:00Z',
    palette: 'amber',
    models: [
      {
        id: 'plexi-standard',
        name: 'Plexi 1959 — Crunch · Standard',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 340_000,
      },
      {
        id: 'plexi-lite',
        name: 'Plexi 1959 — Crunch · Lite',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 128_000,
      },
      {
        id: 'plexi-feather',
        name: 'Plexi 1959 — Crunch · Feather',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 76_000,
      },
      {
        id: 'plexi-legacy',
        name: 'Plexi 1959 — Crunch · Legacy',
        format: 'nam',
        architecture: 'A1',
        sizeBytes: 1_100_000,
      },
    ],
  },
  {
    id: 'ac30-top-boost-edge',
    rank: 4,
    title: 'AC30 Top Boost — Edge',
    creator: 'Copper Audio',
    creatorHandle: '@copper.audio',
    gear: 'amp-cab',
    format: 'nam',
    architecture: 'A2',
    description:
      'Top-boost edge with the cab baked in. Bright, jangly and just over the edge when pushed.',
    toneUrl: toneUrl('ac30-top-boost-edge'),
    license: 'T3K',
    addedAt: '2026-11-27T16:05:00Z',
    palette: 'red',
    models: [
      {
        id: 'ac30-standard',
        name: 'AC30 Top Boost — Edge · Standard',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 1_400_000,
      },
      {
        id: 'ac30-lite',
        name: 'AC30 Top Boost — Edge · Lite',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 148_000,
      },
      {
        id: 'ac30-feather',
        name: 'AC30 Top Boost — Edge · Feather',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 88_000,
      },
    ],
  },
  {
    id: 'klone-centaur-boost',
    rank: 5,
    title: 'Klone Centaur — Boost',
    creator: 'Pedal Head',
    creatorHandle: '@pedalhead',
    gear: 'pedal',
    format: 'nam',
    architecture: 'A2',
    description:
      'Transparent boost with the sweet mid hump. Captured at unity and at gain for two useful flavours.',
    toneUrl: toneUrl('klone-centaur-boost'),
    license: 'T3K',
    addedAt: '2026-11-26T13:30:00Z',
    palette: 'green',
    models: [
      {
        id: 'klone-unity',
        name: 'Klone Centaur — Unity',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 88_000,
      },
      {
        id: 'klone-gain',
        name: 'Klone Centaur — Gain',
        format: 'nam',
        architecture: 'A2',
        sizeBytes: 92_000,
      },
    ],
  },
  {
    id: '4x12-v30-sm57',
    rank: 6,
    title: '4×12 V30 — SM57',
    creator: 'Cab Lab Audio',
    creatorHandle: '@cablab.audio',
    gear: 'cab',
    format: 'ir',
    architecture: 'A2',
    description:
      'Tight 4×12 with a single 57. Punchy low end and a controlled top that sits well in a mix.',
    toneUrl: toneUrl('4x12-v30-sm57'),
    license: 'T3K',
    addedAt: '2026-11-25T10:10:00Z',
    palette: 'violet',
    models: [
      {
        id: '4x12-v30-sm57',
        name: '4×12 V30 — SM57.wav',
        format: 'ir',
        architecture: 'A2',
        sizeBytes: 48_000,
        sampleRate: 48_000,
      },
    ],
  },
];

export const TONE3000_DEMO_DOWNLOADS: Tone3000Download[] = [
  {
    id: 'download-amber',
    toneId: 'amber-ford-lead',
    modelId: 'amber-standard',
    toneTitle: 'Amber Ford — Lead',
    modelName: 'Amber Ford — Lead · Standard',
    creatorHandle: '@nightowl.tones',
    format: 'nam',
    target: 'nam_amp',
    slot: 4,
    downloadedAt: '2026-12-03T18:22:00Z',
  },
  {
    id: 'download-matchless',
    toneId: 'matchless-brave-clean',
    modelId: 'matchless-lite',
    toneTitle: 'Matchless Brave — Clean',
    modelName: 'Matchless Brave — Clean · Lite',
    creatorHandle: '@valve.room',
    format: 'nam',
    target: 'nam_amp',
    slot: 5,
    downloadedAt: '2026-12-02T14:08:00Z',
  },
  {
    id: 'download-ir',
    toneId: '4x12-v30-sm57',
    modelId: '4x12-v30-sm57',
    toneTitle: '4×12 V30 — SM57',
    modelName: '4×12 V30 — SM57.wav',
    creatorHandle: '@cablab.audio',
    format: 'ir',
    target: 'ir_list',
    slot: 3,
    downloadedAt: '2026-12-01T20:44:00Z',
  },
];

const DOWNLOADS_STORAGE_KEY = 'stomp.tone3000.downloads';

export const loadTone3000Downloads = (): Tone3000Download[] => {
  try {
    const raw = localStorage.getItem(DOWNLOADS_STORAGE_KEY);
    if (raw == null) return TONE3000_DEMO_DOWNLOADS;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed as Tone3000Download[];
  } catch {
    /* corrupt or unavailable storage falls back to the demo list */
  }
  return TONE3000_DEMO_DOWNLOADS;
};

export const saveTone3000Downloads = (downloads: Tone3000Download[]): void => {
  try {
    localStorage.setItem(DOWNLOADS_STORAGE_KEY, JSON.stringify(downloads));
  } catch {
    /* local persistence is best-effort */
  }
};

export const tone3000DefaultModel = (tone: Tone3000Tone): Tone3000Model =>
  tone.models.find((model) => model.format === 'ir' || model.sizeBytes <= 1024 * 1024) ??
  tone.models[0];
