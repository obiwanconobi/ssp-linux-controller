import { describe, expect, it } from 'vitest';
import { INITIAL_BLOCKS } from '../data/demoDevice';
import type { Block, Control } from '../types';
import { dualBlockLayout, formatPan } from './dualBlockLayout';

const control = (
  id: string,
  name: string,
  label = name,
  kind: Control['kind'] = 'float',
  options?: string[],
): Control => ({
  id,
  name,
  label,
  kind,
  value: kind === 'choice' ? (options?.[0] ?? '') : 0,
  options,
});

const baseBlock = (overrides: Partial<Block>): Block => ({
  id: 'root\\app\\amp',
  label: 'Amp',
  shortName: 'AMP / NAM',
  family: 'amp',
  on: true,
  fixed: true,
  link: 'series',
  controls: [],
  groups: [],
  footswitch: 1,
  ...overrides,
});

describe('dualBlockLayout', () => {
  it('maps the demo amp into two lanes with the pan pair in the shared strip', () => {
    const amp = INITIAL_BLOCKS.find((block) => block.id === 'amp')!;
    const layout = dualBlockLayout(amp)!;

    expect(layout.mode).toBe('dual');
    expect(layout.laneA.model).toBe('Match Brave Hi D 3');
    expect(layout.laneB?.model).toBe('64 Vibroverb D 2');
    expect(layout.laneA.typeControl?.value).toBe('NAM');
    expect(layout.laneB?.typeControl?.value).toBe('NAM');
    expect(layout.laneA.controls.map((item) => item.name)).toEqual([
      'gain',
      'low',
      'mid',
      'treble',
      'lvl',
    ]);
    expect(layout.laneB?.controls.map((item) => item.name)).toEqual([
      'gain',
      'low',
      'mid',
      'treble',
      'vol',
    ]);
    expect(layout.panA?.id).toBe('amp.pan');
    expect(layout.panB?.id).toBe('amp.nam2.pan');
    expect(layout.shared).toEqual([]);
  });

  it('pulls pan1 and pan2 out of the hardware nam2 group', () => {
    const laneBControls = [
      control('root\\app\\amp\\nam2\\model', 'model', 'model', 'choice', ['B']),
      control('root\\app\\amp\\nam2\\gain', 'gain'),
      control('root\\app\\amp\\nam2\\lvl', 'lvl'),
      control('root\\app\\amp\\nam2\\low', 'low'),
      control('root\\app\\amp\\nam2\\mid', 'mid'),
      control('root\\app\\amp\\nam2\\treble', 'treble'),
      control('root\\app\\amp\\nam2\\pan1', 'pan1'),
      control('root\\app\\amp\\nam2\\pan2', 'pan2'),
      control('root\\app\\amp\\nam2\\type', 'type', 'type', 'enum', ['NAM']),
    ];
    const block = baseBlock({
      controls: [
        control('root\\app\\amp\\gain', 'gain'),
        control('root\\app\\amp\\lvl', 'lvl'),
        control('root\\app\\amp\\low', 'low'),
        control('root\\app\\amp\\mid', 'mid'),
        control('root\\app\\amp\\treble', 'treble'),
        control('root\\app\\amp\\type', 'type', 'type', 'enum', ['NAM']),
      ],
      secondLane: {
        id: 'root\\app\\amp\\nam2',
        label: 'Dual Amp',
        model: 'B',
        modelOptions: ['B'],
        enabled: true,
        modelControlId: 'root\\app\\amp\\nam2\\model',
        controls: laneBControls,
      },
    });

    const layout = dualBlockLayout(block)!;

    expect(layout.panA?.id).toBe('root\\app\\amp\\nam2\\pan1');
    expect(layout.panB?.id).toBe('root\\app\\amp\\nam2\\pan2');
    expect(layout.laneA.controls.map((item) => item.name)).toEqual([
      'gain',
      'lvl',
      'low',
      'mid',
      'treble',
    ]);
    expect(layout.laneB?.controls.map((item) => item.name)).toEqual([
      'gain',
      'lvl',
      'low',
      'mid',
      'treble',
    ]);
    expect(layout.laneA.controls.some((item) => item.name.startsWith('pan'))).toBe(false);
    expect(layout.laneB?.controls.some((item) => item.name.startsWith('pan'))).toBe(false);
  });

  it('keeps cab cuts and blend per lane and assigns balance1/balance2 per lane', () => {
    const block = baseBlock({
      id: 'root\\app\\ir',
      label: 'IR / Cabinet',
      shortName: 'CAB',
      family: 'cab',
      fixed: false,
      controls: [
        control('root\\app\\ir\\lvl', 'lvl'),
        control('root\\app\\ir\\blend', 'blend'),
        control('root\\app\\ir\\lo_cut', 'lo_cut'),
        control('root\\app\\ir\\hi_cut', 'hi_cut'),
      ],
      secondLane: {
        id: 'root\\app\\ir\\ir2',
        label: 'Stereo IR',
        model: 'B',
        modelOptions: ['B'],
        enabled: true,
        modelControlId: 'root\\app\\ir\\ir2\\ir',
        controls: [
          control('root\\app\\ir\\ir2\\ir', 'ir', 'ir', 'choice', ['B']),
          control('root\\app\\ir\\ir2\\lo_cut', 'lo_cut'),
          control('root\\app\\ir\\ir2\\hi_cut', 'hi_cut'),
          control('root\\app\\ir\\ir2\\blend', 'blend'),
          control('root\\app\\ir\\ir2\\balance1', 'balance1'),
          control('root\\app\\ir\\ir2\\balance2', 'balance2'),
          control('root\\app\\ir\\ir2\\pan1', 'pan1'),
          control('root\\app\\ir\\ir2\\pan2', 'pan2'),
        ],
      },
    });

    const layout = dualBlockLayout(block)!;

    expect(layout.shared.map((item) => item.id)).toEqual(['root\\app\\ir\\lvl']);
    expect(layout.laneA.controls.map((item) => item.name)).toEqual([
      'blend',
      'lo_cut',
      'hi_cut',
      'balance1',
    ]);
    expect(layout.laneB?.controls.map((item) => item.name)).toEqual([
      'lo_cut',
      'hi_cut',
      'blend',
      'balance2',
    ]);
    expect(layout.panA?.id).toBe('root\\app\\ir\\ir2\\pan1');
    expect(layout.panB?.id).toBe('root\\app\\ir\\ir2\\pan2');
    expect(layout.laneB?.model).toBe('B');
  });

  it('maps the demo cab and keeps the disabled second IR as a single-mode lane', () => {
    const cab = INITIAL_BLOCKS.find((block) => block.id === 'cab')!;
    const layout = dualBlockLayout(cab)!;

    expect(layout.mode).toBe('single');
    expect(layout.shared.map((item) => item.name)).toEqual(['lvl']);
    expect(layout.panA?.id).toBe('cab.pan');
    expect(layout.panB?.id).toBe('cab.ir2.pan');
    expect(layout.laneA.controls.map((item) => item.name)).toEqual([
      'blend',
      'balance1',
      'lo_cut',
      'hi_cut',
    ]);
    expect(layout.laneB?.controls.map((item) => item.name)).toEqual([
      'blend',
      'balance2',
      'lo_cut',
      'hi_cut',
    ]);
    expect(layout.laneB?.model).toBe('TJ3 57');
  });

  it('reports a single lane when a block has no second lane', () => {
    const block = baseBlock({
      controls: [control('root\\app\\amp\\gain', 'gain')],
    });

    const layout = dualBlockLayout(block)!;

    expect(layout.mode).toBe('single');
    expect(layout.laneB).toBeUndefined();
    expect(layout.laneA.controls.map((item) => item.name)).toEqual(['gain']);
  });

  it('returns null for non-amp/cab families', () => {
    const drive = INITIAL_BLOCKS.find((block) => block.family === 'drive')!;
    expect(dualBlockLayout(drive)).toBeNull();
  });
});

describe('formatPan', () => {
  it('formats centre, left, and right values', () => {
    expect(formatPan(0)).toBe('C');
    expect(formatPan(-30)).toBe('L30');
    expect(formatPan(21.4)).toBe('R21');
    expect(formatPan(Number.NaN)).toBe('—');
  });
});
