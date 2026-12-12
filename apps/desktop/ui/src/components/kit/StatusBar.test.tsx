// @vitest-environment jsdom
import { Profiler } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { StatusBar } from './StatusBar';
import { useAppStore } from '../../stores/useAppStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('StatusBar selector bail-out', () => {
  it('does not commit when the save object is replaced with equal primitives', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let commits = 0;

    await act(async () => {
      root.render(
        <Profiler id="status" onRender={() => { commits += 1; }}>
          <StatusBar />
        </Profiler>,
      );
    });
    const before = commits;

    await act(async () => {
      useAppStore.setState((state) => ({ save: { ...state.save } }));
    });

    expect(commits).toBe(before);

    await act(async () => root.unmount());
    container.remove();
  });
});
