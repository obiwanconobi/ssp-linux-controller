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
    detail: 'bundle manifest is invalid: unsupported bundle version "1.5.12"; this build imports 1.x and 2.x bundles',
    tone: 'bad',
  },
  {
    id: 'a2',
    time: '12:33',
    title: 'Upload failed',
    detail: 'first line\nsecond line',
    tone: 'bad',
  },
  { id: 'a3', time: '12:30', title: 'Device synced', tone: 'good' },
];

describe('ActivityList', () => {
  it('expands entries with detail and keeps title-only entries closed', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => root.render(<ActivityList entries={entries} />));

    const items = container.querySelectorAll('.activity-item');
    const buttons = container.querySelectorAll('button');
    expect(items).toHaveLength(3);
    expect(buttons).toHaveLength(2);
    expect(container.querySelectorAll('.activity-item__chevron')).toHaveLength(2);
    expect(items[2].querySelector('button')).toBeNull();
    expect(items[2].querySelector('.activity-item__chevron')).toBeNull();
    expect(buttons[0].getAttribute('aria-expanded')).toBe('false');
    expect(buttons[1].getAttribute('aria-expanded')).toBe('false');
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
      buttons[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(buttons[1].getAttribute('aria-expanded')).toBe('true');
    expect(
      container.querySelectorAll('.activity-item--expanded .activity-item__detail')[1]?.textContent,
    ).toContain('first line\nsecond line');

    await act(async () => {
      buttons[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(buttons[0].getAttribute('aria-expanded')).toBe('false');
    await act(async () => root.unmount());
    container.remove();
  });
});
