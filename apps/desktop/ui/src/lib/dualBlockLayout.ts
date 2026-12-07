import type { Block, Control } from '../types';

export interface DualLaneLayout {
  role: 'A' | 'B';
  title: string;
  model: string;
  modelOptions: string[];
  modelControlId?: string;
  controls: Control[];
  typeControl?: Control;
  enabled: boolean;
  canToggle: boolean;
}

export interface DualBlockLayout {
  family: 'amp' | 'cab';
  mode: 'single' | 'dual';
  laneA: DualLaneLayout;
  laneB?: DualLaneLayout;
  panA?: Control;
  panB?: Control;
  shared: Control[];
}

const CAB_SHARED = new Set(['lvl', 'blend', 'locut', 'hicut']);

const canonical = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

const matches = (control: Control, name: string): boolean =>
  canonical(control.name) === canonical(name);

const find = (
  controls: readonly Control[],
  names: readonly string[],
  exclude?: ReadonlySet<string>,
): Control | undefined => {
  for (const name of names) {
    const found = controls.find(
      (control) => !exclude?.has(control.id) && matches(control, name),
    );
    if (found) return found;
  }
  return undefined;
};

const modelOptions = (model: string | undefined, options: string[] | undefined): string[] => {
  if (options?.length) return options;
  return model ? [model] : [];
};

/**
 * The firmware groups controls by editor folder, not by signal lane. In
 * particular, `nam2` can own both pan controls and `ir2` can repeat the cab's
 * shared cuts. Classify by control identity/name so the UI can show lane
 * controls and shared controls where they belong.
 */
export const dualBlockLayout = (block: Block): DualBlockLayout | null => {
  if (block.family !== 'amp' && block.family !== 'cab') return null;

  const family = block.family;
  const aControls = block.controls.filter((control) => control.visible !== false);
  const bControls = (block.secondLane?.controls ?? []).filter(
    (control) => control.visible !== false,
  );

  const modelIds = new Set<string>();
  for (const control of [...aControls, ...bControls]) {
    const key = canonical(control.name);
    if (key === 'model' || key === 'pmodel' || key === 'ir') modelIds.add(control.id);
    if (
      control.id === block.modelControlId ||
      control.id === block.secondLane?.modelControlId
    ) {
      modelIds.add(control.id);
    }
  }

  const typeA = aControls.find((control) => matches(control, 'type'));
  const typeB = bControls.find((control) => matches(control, 'type'));
  const typeIds = new Set(
    [typeA?.id, typeB?.id].filter((id): id is string => Boolean(id)),
  );

  const panA =
    find(aControls, ['pan1', 'pan']) ?? find(bControls, ['pan1']);
  const panB =
    find(bControls, ['pan2', 'pan3', 'pan'], panA ? new Set([panA.id]) : undefined) ??
    find(aControls, ['pan2'], panA ? new Set([panA.id]) : undefined);

  const shared: Control[] = [];
  let sharedIds = new Set<string>();
  let balanceA: Control | undefined;
  let balanceB: Control | undefined;

  if (family === 'cab') {
    const seen = new Set<string>();
    for (const control of [...aControls, ...bControls]) {
      const key = canonical(control.name);
      if (!CAB_SHARED.has(key)) continue;
      if (!seen.has(key)) {
        seen.add(key);
        shared.push(control);
      }
    }
    sharedIds = new Set(
      [...aControls, ...bControls]
        .filter((control) => CAB_SHARED.has(canonical(control.name)))
        .map((control) => control.id),
    );

    balanceA =
      find(aControls, ['balance', 'balance1']) ?? find(bControls, ['balance1']);
    balanceB =
      find(
        bControls,
        ['balance', 'balance2'],
        balanceA ? new Set([balanceA.id]) : undefined,
      ) ?? find(aControls, ['balance2'], balanceA ? new Set([balanceA.id]) : undefined);
  }

  const excluded = new Set<string>([
    ...modelIds,
    ...typeIds,
    ...sharedIds,
    ...(panA ? [panA.id] : []),
    ...(panB ? [panB.id] : []),
  ]);
  const excludedA = new Set(excluded);
  const excludedB = new Set(excluded);
  if (balanceB) excludedA.add(balanceB.id);
  if (balanceA) excludedB.add(balanceA.id);

  const laneACandidates = [...aControls];
  if (balanceA && !laneACandidates.some((control) => control.id === balanceA.id)) {
    laneACandidates.push(balanceA);
  }
  const laneBCandidates = [...bControls];
  if (balanceB && !laneBCandidates.some((control) => control.id === balanceB.id)) {
    laneBCandidates.push(balanceB);
  }

  const laneAControls = laneACandidates.filter((control) => !excludedA.has(control.id));
  const laneBControls = laneBCandidates.filter((control) => !excludedB.has(control.id));
  const laneB = block.secondLane;

  return {
    family,
    mode: laneB?.enabled ? 'dual' : 'single',
    laneA: {
      role: 'A',
      title: family === 'amp' ? 'Amp A' : 'IR A',
      model: block.model ?? '',
      modelOptions: modelOptions(block.model, block.modelOptions),
      modelControlId: block.modelControlId,
      controls: laneAControls,
      typeControl: typeA,
      enabled: true,
      canToggle: false,
    },
    laneB: laneB
      ? {
          role: 'B',
          title: family === 'amp' ? 'Amp B' : 'IR B',
          model: laneB.model ?? '',
          modelOptions: modelOptions(laneB.model, laneB.modelOptions),
          modelControlId: laneB.modelControlId,
          controls: laneBControls,
          typeControl: typeB,
          enabled: Boolean(laneB.enabled),
          canToggle: true,
        }
      : undefined,
    panA,
    panB,
    shared,
  };
};

export const formatPan = (value: number): string => {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value);
  if (rounded === 0) return 'C';
  return rounded < 0 ? `L${Math.abs(rounded)}` : `R${rounded}`;
};
