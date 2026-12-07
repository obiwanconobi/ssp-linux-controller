// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { INITIAL_BLOCKS } from '../../../data/demoDevice';
import type { Block } from '../../../types';
import { DualBlockEditor } from './DualBlockEditor';

const amp = INITIAL_BLOCKS.find((block) => block.id === 'amp')!;
const cab = INITIAL_BLOCKS.find((block) => block.id === 'cab')!;

const render = (block: Block) =>
  renderToStaticMarkup(
    <DualBlockEditor
      block={block}
      pending={new Set()}
      linkable={false}
      onControl={() => {}}
      onModel={() => {}}
      onLaneModel={() => {}}
      onLaneEnabled={() => {}}
    />,
  );

describe('DualBlockEditor', () => {
  it('renders the amp as two side-by-side lanes with one stereo strip', () => {
    const markup = render(amp);

    expect(markup).toContain('lane-card--a');
    expect(markup).toContain('lane-card--b');
    expect(markup).toContain('Match Brave Hi D 3');
    expect(markup).toContain('64 Vibroverb D 2');
    expect(markup).toContain('Amp A');
    expect(markup).toContain('Amp B');
    expect(markup).toContain('Stereo image');
    expect(markup).toContain('aria-label="Amp A pan"');
    expect(markup).toContain('aria-label="Amp B pan"');
    expect(markup).not.toContain('DUAL AMP');
    expect(markup).not.toContain('dual-block__mode');
    expect(markup).not.toContain('Lane configuration');
  });

  it('keeps cab cuts and blend on both IRs while level stays shared', () => {
    const markup = render(cab);

    expect(markup).toContain('IR A');
    expect(markup).toContain('IR B');
    expect(markup).toContain('Shared');
    expect(markup).toContain('affects both IRs');
    expect(markup.match(/>Level</g)).toHaveLength(1);
    expect(markup.match(/>Blend</g)).toHaveLength(2);
    expect(markup.match(/>Low cut</g)).toHaveLength(2);
    expect(markup.match(/>High cut</g)).toHaveLength(2);
    expect(markup).toContain('aria-label="IR A pan"');
    expect(markup).toContain('aria-label="IR B pan"');
  });

  it('shows lane B as bypassed without hiding it', () => {
    const markup = render(cab);

    expect(markup).toContain('lane-card--off');
    expect(markup).toContain('aria-checked="false"');
    expect(markup).toContain('IR B');
  });

  it('renders one lane when a block has no second lane', () => {
    const markup = render({ ...amp, secondLane: undefined });

    expect(markup.match(/class="lane-card /g)).toHaveLength(1);
    expect(markup).not.toContain('Single');
  });
});
