// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from '../../stores/useAppStore';
import { Tone3000View } from './Tone3000View';

const click = async (element: Element | undefined | null) => {
  await act(async () => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

const buttonsMatching = (text: string): Element[] =>
  [...document.querySelectorAll('button')].filter((button) =>
    button.textContent?.includes(text),
  );

const cardFor = (title: string): Element | undefined =>
  [...document.querySelectorAll('.tone3000-card')].find((card) =>
    card.textContent?.includes(title),
  );

const render = async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<Tone3000View />));
  return { container, root };
};

const cleanup = async (root: ReturnType<typeof createRoot>, container: HTMLElement) => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
};

describe('Tone3000View', () => {
  beforeEach(() => {
    localStorage.clear();
    useAppStore.setState({ uploads: [] });
  });

  it('shows the popular tones list without type filters', async () => {
    const { container, root } = await render();

    expect(container.textContent).toContain('Popular Tones');
    expect(container.textContent).toContain('Disconnected');
    expect(container.textContent).toContain('Amber Ford — Lead');
    expect(container.textContent).toContain('Matchless Brave — Clean');
    expect(container.textContent).toContain('4×12 V30 — SM57');
    expect(container.querySelector('.tone3000-filters')).toBeNull();
    expect(container.querySelectorAll('.tone3000-card')).toHaveLength(6);

    await cleanup(root, container);
  });

  it('offers a downloads-folder button with a desktop-only hint', async () => {
    const { container, root } = await render();
    const openFolder = container.querySelector(
      'button[aria-label="Open TONE3000 downloads folder"]',
    );
    expect(openFolder).toBeTruthy();
    await click(openFolder);
    expect(useAppStore.getState().toast?.message).toContain('desktop app');

    await cleanup(root, container);
  });

  it('asks for a NAM slot and simulates the demo download', async () => {
    const { container, root } = await render();
    const download = cardFor('Amber Ford — Lead')
      ? [...cardFor('Amber Ford — Lead')!.querySelectorAll('button')].find((button) =>
          button.textContent?.includes('Download'),
        )
      : undefined;
    await click(download);

    expect(document.body.textContent).toContain('Download NAM capture');
    expect(document.body.textContent).toContain('Amp models');
    expect(document.body.textContent).toContain('Download to slot');

    await click(buttonsMatching('Download to slot').at(-1));

    const uploads = useAppStore.getState().uploads;
    expect(uploads).toHaveLength(1);
    expect(uploads[0].kind).toBe('nam');
    expect(uploads[0].target).toBe('Amp models');
    expect(uploads[0].slot).toBe(5);

    await cleanup(root, container);
  });

  it('uses the IR list for a wav IR download', async () => {
    const { container, root } = await render();
    const download = cardFor('4×12 V30 — SM57')
      ? [...cardFor('4×12 V30 — SM57')!.querySelectorAll('button')].find((button) =>
          button.textContent?.includes('Download'),
        )
      : undefined;
    await click(download);

    expect(document.body.textContent).toContain('Download IR');
    expect(document.body.textContent).toContain('Cabinet IRs');
    expect(document.body.textContent).toContain('2048 samples');

    await click(buttonsMatching('Download to slot').at(-1));

    const uploads = useAppStore.getState().uploads;
    expect(uploads).toHaveLength(1);
    expect(uploads[0].kind).toBe('ir');
    expect(uploads[0].target).toBe('Cabinet IRs');

    await cleanup(root, container);
  });
});
