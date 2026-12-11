import type { LibrarySlotStatus } from '../../lib/libraryStatus';

export const KIND_LABEL: Record<string, string> = {
  nam: 'NAM',
  pnam: 'PNAM',
  ir: 'IR',
  vxamp: 'VXAMP',
};

export const SLOT_STATUS: Record<LibrarySlotStatus, { label: string; chip: string }> = {
  active: { label: 'Active', chip: 'chip--good' },
  'in-use': { label: 'In use', chip: 'chip--warn' },
  loaded: { label: 'Loaded', chip: '' },
  free: { label: 'Free', chip: 'chip--muted' },
};
