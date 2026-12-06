// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsView } from './SettingsView';
import { useAppStore } from '../../stores/useAppStore';
import { cloneMidi, DEMO_MIDI } from '../../data/midi';

const click = async (element: Element | undefined) => {
  await act(async () => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

// Set a controlled select's value through the native setter and fire the
// `change` event React listens to, so onChange runs exactly as a user pick would.
const fireSelect = (select: HTMLSelectElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
};

describe('SettingsView MIDI section', () => {
  beforeEach(() => {
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI) });
  });

  const renderSection = async (label: string) => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<SettingsView />));

    const nav = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes(label),
    );
    await click(nav);
    return { container, root };
  };

  it('shows the channel and fixed-CC table when MIDI opens', async () => {
    const { container, root } = await renderSection('MIDI');

    expect(container.textContent).toContain('MIDI input');
    expect(container.textContent).toContain('Changes write to the pedal immediately');
    expect(container.textContent).toContain('Channel 1');
    expect(container.textContent).toContain('Fixed MIDI CC');
    expect(container.textContent).toContain('Drive On/Off');
    expect(container.textContent).toContain('Output volume');

    await act(async () => root.unmount());
    container.remove();
  });

  it('changing the MIDI address writes setMidiChannel', async () => {
    const setMidiChannel = vi.fn();
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI), setMidiChannel });
    const { container, root } = await renderSection('MIDI');

    const select = container.querySelector<HTMLSelectElement>('select[aria-label="MIDI address"]');
    expect(select).toBeTruthy();
    await act(async () => {
      fireSelect(select!, '4');
    });

    expect(setMidiChannel).toHaveBeenCalledWith(4);

    await act(async () => root.unmount());
    container.remove();
  });

  it('opens the controllers drawer from Manage controllers', async () => {
    const openMidiControllers = vi.fn();
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI), openMidiControllers });
    const { container, root } = await renderSection('MIDI');

    const manage = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Manage controllers'),
    );
    expect(manage).toBeTruthy();
    await click(manage);

    expect(openMidiControllers).toHaveBeenCalledWith(undefined, manage);

    await act(async () => root.unmount());
    container.remove();
  });

  it('opens the program change dialog from Edit PC map', async () => {
    const openMidiPcMap = vi.fn();
    useAppStore.setState({ midi: cloneMidi(DEMO_MIDI), openMidiPcMap });
    const { container, root } = await renderSection('MIDI');

    const edit = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Edit PC map'),
    );
    expect(edit).toBeTruthy();
    await click(edit);

    expect(openMidiPcMap).toHaveBeenCalledWith(edit);

    await act(async () => root.unmount());
    container.remove();
  });

  it('removes the fake MIDI over USB toggle from Audio & pedal', async () => {
    const { container, root } = await renderSection('Audio & pedal');

    expect(container.textContent).not.toContain('MIDI over USB');

    await act(async () => root.unmount());
    container.remove();
  });
});
