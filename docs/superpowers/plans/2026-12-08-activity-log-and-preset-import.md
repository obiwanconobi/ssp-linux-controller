# Activity Log and Preset Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the activity log into copied diagnostic reports, make activity details expandable, and accept the official app's `1.x` preset bundles.

**Architecture:** The bundle crate relaxes one manifest-version gate while keeping all structural validation. The UI gains one shared `ActivityList` component that owns expand/collapse behavior for every activity surface, and the existing `copyDiagnostics` store action appends the in-memory log to the report text.

**Tech Stack:** Rust (stomp-preset-bundle, cargo test), React 19 + TypeScript (Vite, Vitest, jsdom), plain CSS in `apps/desktop/ui/src/styles/app.css`.

**Spec:** `docs/superpowers/specs/2026-12-08-activity-log-and-preset-import-design.md`

## Global Constraints

- Accept manifest major versions `1` and `2` only; reject everything else.
- No change to upload protocol, device import order, or safety checks other than the version gate.
- Activity detail collapsed: one line with ellipsis. Expanded: `white-space: pre-wrap`, `overflow-wrap: anywhere`, full message visible.
- Activity entries without a detail have no chevron and no toggle.
- The report section is headed `activity log (newest first):`.
- Report entry format: `- <time> [<tone>] <title> — <detail>`; no dash when there is no detail.
- Do not touch or commit the existing unrelated changes in `apps/desktop/src-tauri/src/actor.rs`, `crates/stomp-device/src/device.rs`, or `apps/desktop/src-tauri/gen/schemas/acl-manifests.json`.

## Review Focus

- A detail containing `\n` must keep its line breaks in both the expanded row and the copied report; continuation lines in the report are indented two spaces.
- An entry with no detail must render no chevron and no button, and must not become expandable.
- A malformed or missing version must still be rejected even though `1.x` is now accepted.
- A `3.x` manifest must still be rejected so the version gate remains meaningful.
- Copying a report with an empty activity log must still produce a coherent section, not a dangling heading.

---

### Task 1: Accept official 1.x preset bundles

**Files:**
- Modify: `crates/stomp-preset-bundle/src/lib.rs:315-325` (version gate)
- Modify: `crates/stomp-preset-bundle/src/lib.rs:726-737` (existing rejection test)
- Modify: `crates/stomp-preset-bundle/src/lib.rs:673-759` (tests module, new tests)
- Modify: `docs/DEVICE_SAFETY.md:191`
- Modify: `docs/DEVELOPMENT.md:40`

**Interfaces:**
- Consumes: existing `BundleManifest`, `validate_manifest`, `write_bundle_to_vec`, `read_bundle`.
- Produces: no new public API; `validate_manifest` accepts major `1` and `2`.

- [ ] **Step 1: Write the failing tests**

Add these tests inside the existing `mod tests` in `crates/stomp-preset-bundle/src/lib.rs`:

```rust
#[test]
fn accepts_official_one_x_bundle_versions() {
    let (mut manifest, dependencies) = bundle();
    manifest.version = "1.5.12".to_string();
    let bytes = write_bundle_to_vec(&manifest, &preset_bytes(), &dependencies).unwrap();
    let loaded = read_bundle(&bytes).unwrap();
    assert_eq!(loaded.manifest.version, "1.5.12");
}

#[test]
fn still_rejects_unknown_bundle_majors() {
    let (mut manifest, dependencies) = bundle();
    manifest.version = "3.0.0".to_string();
    assert!(write_bundle_to_vec(&manifest, &preset_bytes(), &dependencies).is_err());

    manifest.version = "not-a-version".to_string();
    assert!(write_bundle_to_vec(&manifest, &preset_bytes(), &dependencies).is_err());
}
```

Also change the version line in the existing `rejects_wrong_dependency_kinds_and_manifest_versions` test from `"1.9.0"` to `"3.9.0"`:

```rust
manifest.version = "3.9.0".to_string();
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p stomp-preset-bundle accepts_official_one_x_bundle_versions -v`

Expected: FAIL with `unsupported bundle version "1.5.12"; this build imports 2.x bundles`.

- [ ] **Step 3: Relax the version gate**

Replace the version check in `validate_manifest`:

```rust
if !matches!(major, Some(1 | 2)) {
    return Err(BundleError::Manifest(format!(
        "unsupported bundle version {:?}; this build imports 1.x and 2.x bundles",
        manifest.version
    )));
}
```

- [ ] **Step 4: Run the crate tests**

Run: `cargo test -p stomp-preset-bundle -v`

Expected: all tests pass, including `accepts_official_one_x_bundle_versions`, `still_rejects_unknown_bundle_majors`, and the updated `rejects_wrong_dependency_kinds_and_manifest_versions`.

- [ ] **Step 5: Update the docs**

In `docs/DEVICE_SAFETY.md`, change the manifest bullet from a `2.x` version to `1.x` or `2.x`:

```markdown
- `bdinfo.json` must name `StompStation`/`StompStation PRO`, a `1.x` or `2.x`
  version, `root\presets`, a `.pst` entry under `preset/`, and dependencies that
  resolve to one of the six capture lists.
```

In `docs/DEVELOPMENT.md`, change the preset-bundle row to say imports accept `1.x` and `2.x` manifests while keeping the structural checks. Keep the existing descriptions of path, preset, dependency, and capacity validation.

- [ ] **Step 6: Verify the real bundles**

Run: `cargo run -q -p stomp-cli -- inspect-bundle "/home/conner/Downloads/BT_StompStation PRO/BT MKV Clean.zip"`

Expected: JSON containing `"preset_name": "BT MKV Clean"` and both dependencies, with no version error.

- [ ] **Step 7: Commit**

```bash
git add crates/stomp-preset-bundle/src/lib.rs docs/DEVICE_SAFETY.md docs/DEVELOPMENT.md
git commit -m "fix(presets): accept official 1.x preset bundles"
```

---

### Task 2: Shared expandable activity list

**Files:**
- Create: `apps/desktop/ui/src/components/kit/ActivityList.tsx`
- Create: `apps/desktop/ui/src/components/kit/ActivityList.test.tsx`
- Modify: `apps/desktop/ui/src/styles/app.css:1780-1786` (detail rules and new toggle rules)
- Modify: `apps/desktop/ui/src/components/app/ActivityDrawer.tsx:39-50`
- Modify: `apps/desktop/ui/src/features/settings/SettingsView.tsx:1525-1536`
- Modify: `apps/desktop/ui/src/features/library/LibraryView.tsx:1915-1926`
- Modify: `apps/desktop/ui/src/components/kit/UtilityRail.tsx:102-113`

**Interfaces:**
- Consumes: `ActivityEntry` from `apps/desktop/ui/src/types.ts`.
- Produces:

```ts
export interface ActivityListProps {
  entries: ActivityEntry[];
  variant?: 'compact' | 'full';
  className?: string;
}

export const ActivityList: (props: ActivityListProps) => JSX.Element;
```

- [ ] **Step 1: Write the failing test**

Create `apps/desktop/ui/src/components/kit/ActivityList.test.tsx`:

```tsx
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd apps/desktop/ui && npm test -- ActivityList`

Expected: FAIL because `./ActivityList` does not exist.

- [ ] **Step 3: Implement the component**

Create `apps/desktop/ui/src/components/kit/ActivityList.tsx`:

```tsx
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { ActivityEntry } from '../../types';

export interface ActivityListProps {
  entries: ActivityEntry[];
  variant?: 'compact' | 'full';
  className?: string;
}

export const ActivityList = ({
  entries,
  variant = 'full',
  className,
}: ActivityListProps) => {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });

  return (
    <ul
      className={['activity-list', `activity-list--${variant}`, className]
        .filter(Boolean)
        .join(' ')}
    >
      {entries.map((entry) => {
        const isExpanded = expanded.has(entry.id);
        return (
          <li
            key={entry.id}
            className={`activity-item${isExpanded ? ' activity-item--expanded' : ''}`}
          >
            <span
              className={`activity-dot activity-dot--${entry.tone ?? 'neutral'}`}
              aria-hidden="true"
            />
            {entry.detail ? (
              <button
                type="button"
                className="activity-item__body activity-item__body--toggle"
                aria-expanded={isExpanded}
                title={isExpanded ? 'Collapse message' : 'Show full message'}
                onClick={() => toggle(entry.id)}
              >
                <span className="activity-item__title">
                  <strong>{entry.title}</strong>
                  <ChevronDown
                    className="activity-item__chevron"
                    size={11}
                    aria-hidden="true"
                  />
                </span>
                <span className="activity-item__detail">{entry.detail}</span>
              </button>
            ) : (
              <div className="activity-item__body">
                <strong>{entry.title}</strong>
              </div>
            )}
            <span className="activity-item__time mono">{entry.time}</span>
          </li>
        );
      })}
    </ul>
  );
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd apps/desktop/ui && npm test -- ActivityList`

Expected: PASS.

- [ ] **Step 5: Update the CSS**

Replace the existing `.activity-item__body span` rule in `apps/desktop/ui/src/styles/app.css` with:

```css
.activity-item__title {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.activity-item__title strong {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.activity-item__chevron {
  flex: 0 0 auto;
  color: var(--muted-2);
  transition: transform var(--dur-ui) var(--ease-out);
}

.activity-item--expanded .activity-item__chevron {
  transform: rotate(180deg);
}

.activity-item__body--toggle {
  width: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.activity-item__body--toggle:hover .activity-item__title strong {
  color: var(--text);
}

.activity-item__body--toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.activity-item__detail {
  color: var(--muted);
  font-size: 10px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.activity-item--expanded .activity-item__detail {
  overflow: visible;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
```

Keep the existing `.activity-item__body strong` font/color rules above it.

- [ ] **Step 6: Replace the four duplicated lists**

In `ActivityDrawer.tsx`, import `ActivityList` from `../kit/ActivityList` and replace the `<ul>...</ul>` block with:

```tsx
<ActivityList entries={activity} />
```

In `SettingsView.tsx`, import `ActivityList` from `../../components/kit/ActivityList` and replace the diagnostics activity `<ul>` with:

```tsx
<ActivityList entries={activity.slice(0, 8)} />
```

In `LibraryView.tsx`, import `ActivityList` from `../../components/kit/ActivityList` and replace the activity tab `<ul>` with:

```tsx
<ActivityList entries={activity} />
```

In `UtilityRail.tsx`, import `ActivityList` from `./ActivityList` and replace the compact `<ul>` with:

```tsx
<ActivityList entries={activity.slice(0, 6)} variant="compact" />
```

- [ ] **Step 7: Run the UI checks**

Run: `cd apps/desktop/ui && npm test -- ActivityList`

Expected: PASS.

Run: `cd apps/desktop/ui && npm run lint`

Expected: no TypeScript errors.

- [ ] **Step 8: Commit**

```bash
git add apps/desktop/ui/src/components/kit/ActivityList.tsx \
  apps/desktop/ui/src/components/kit/ActivityList.test.tsx \
  apps/desktop/ui/src/styles/app.css \
  apps/desktop/ui/src/components/app/ActivityDrawer.tsx \
  apps/desktop/ui/src/features/settings/SettingsView.tsx \
  apps/desktop/ui/src/features/library/LibraryView.tsx \
  apps/desktop/ui/src/components/kit/UtilityRail.tsx
git commit -m "feat(ui): make activity entries expandable"
```

---

### Task 3: Include the activity log in copied reports

**Files:**
- Modify: `apps/desktop/ui/src/stores/useAppStore.ts:4711-4758`
- Modify: `apps/desktop/ui/src/stores/useAppStore.test.ts:46-111` (mock client)
- Modify: `apps/desktop/ui/src/stores/useAppStore.test.ts` (new test near the preset import tests)

**Interfaces:**
- Consumes: `ActivityEntry` from `apps/desktop/ui/src/types.ts`; existing `copyDiagnostics` action.
- Produces: no new public API; copied text gains an activity section.

- [ ] **Step 1: Write the failing test**

First add a `copyDiagnostics` mock to the `client` object in `useAppStore.test.ts`:

```ts
copyDiagnostics: vi.fn(async () => [
  'StompStation PRO diagnostic report',
  'transport: network 127.0.0.1:45678',
  'connection: connected',
].join('\n')),
```

Then add this test near the preset import tests:

```ts
it('includes the full activity log in the copied diagnostic report', async () => {
  await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
  const writeText = vi.fn(async (_text: string) => undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  useAppStore.setState({
    activity: [
      {
        id: 'activity-test',
        time: '12:34',
        title: 'Preset import failed',
        detail: 'bundle manifest is invalid\nunsupported bundle version "1.5.12"',
        tone: 'bad',
      },
    ],
  });

  useAppStore.getState().copyDiagnostics();

  await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  const report = writeText.mock.calls[0][0];
  expect(report).toContain('activity log (newest first):');
  expect(report).toContain(
    '- 12:34 [bad] Preset import failed — bundle manifest is invalid\n  unsupported bundle version "1.5.12"',
  );
});

it('reports an empty activity log without a dangling heading', async () => {
  await useAppStore.getState().connectReal('tcp:127.0.0.1:45678');
  const writeText = vi.fn(async (_text: string) => undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  useAppStore.setState({ activity: [] });

  useAppStore.getState().copyDiagnostics();

  await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).toContain(
    'activity log (newest first):\n- no activity recorded',
  );
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd apps/desktop/ui && npm test -- useAppStore`

Expected: FAIL because the report does not contain `activity log (newest first):`.

- [ ] **Step 3: Implement the report section**

Add this helper near the existing `now` helper in `useAppStore.ts`:

```ts
const activityReport = (activity: ActivityEntry[]) => {
  const lines = ['', 'activity log (newest first):'];
  if (activity.length === 0) {
    lines.push('- no activity recorded');
    return lines.join('\n');
  }
  for (const entry of activity) {
    const tone = entry.tone ?? 'neutral';
    const [first, ...rest] = (entry.detail ?? '').split(/\r?\n/);
    lines.push(
      entry.detail
        ? `- ${entry.time} [${tone}] ${entry.title} — ${first}`
        : `- ${entry.time} [${tone}] ${entry.title}`,
    );
    for (const line of rest) {
      lines.push(`  ${line}`);
    }
  }
  return lines.join('\n');
};
```

In `copyDiagnostics`, append the section after the Tauri/demo report is built and before the clipboard write:

```ts
text = `${text}\n${activityReport(get().activity)}`;
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd apps/desktop/ui && npm test -- useAppStore`

Expected: PASS, including the new report test and the existing preset import activity test.

- [ ] **Step 5: Run the full UI test suite**

Run: `cd apps/desktop/ui && npm test`

Expected: all tests pass.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/ui/src/stores/useAppStore.ts apps/desktop/ui/src/stores/useAppStore.test.ts
git commit -m "feat(report): include the activity log in copied reports"
```

---

## Final Verification

- [ ] `cargo test -p stomp-preset-bundle -v`
- [ ] `cd apps/desktop/ui && npm test`
- [ ] `cd apps/desktop/ui && npm run lint`
- [ ] `cargo run -q -p stomp-cli -- inspect-bundle "/home/conner/Downloads/BT_StompStation PRO/BT MKV Clean.zip"`
- [ ] `git status --short` shows only the intended files plus the user's pre-existing modifications.
