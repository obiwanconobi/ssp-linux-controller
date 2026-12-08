// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { ActivityList } from './ActivityList';
import type { ActivityEntry } from '../../types';

const entries: ActivityEntry[] = [
  {
    id: 'a1',
    time: '12:34',
    title: 'Preset import failed',
    detail: 'bundle manifest is invalid: unsupported bundle version "1.5.12"; this build imports 2.x bundles',
    tone: 'bad',
  },
  { id: 'a2', time: '12:30', title: 'Device synced', tone: 'good' },
];

describe('ActivityList', () => {
  it('expands an entry with detail and leaves title-only entries closed', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => root.render(<ActivityList entries={entries} />));

    const buttons = container.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelectorAll('.activity-item--expanded')).toHaveLength(0);
    expect(container.textContent).toContain('Preset import failed');

    await act(async () => {
      buttons[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(buttons[0].getAttribute('aria-expanded')).toBe('true');
    expect(
      container.querySelector('.activity-item--expanded .activity-item__detail')?.textContent,
    ).toContain('unsupported bundle version');

    await act(async () => {
      buttons[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(buttons[0].getAttribute('aria-expanded')).toBe('false');
    await act(async () => root.unmount());
    container.remove();
  });
});
