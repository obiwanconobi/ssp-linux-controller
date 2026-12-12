//! MIDI controller configuration view model and discovery.
//!
//! Reads the raw MIDI nodes (channel, PC map, six assignable controllers, fixed
//! CC reference, and clock) and derives the snapshot the UI consumes. All
//! discovery is read-only: this module never writes to a device.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use stomp_protocol::editor::{block_editor, is_continuous};
use stomp_protocol::preset::preset_state;
use stomp_protocol::{normalize_path, path_name, path_parent, NodeStore};

use crate::snapshot::{ChainView, ControlValue, DeviceSnapshot};

/// The MIDI section of the device snapshot.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct MidiView {
    pub channel: Option<MidiChannelView>,
    pub pc_map: Option<MidiPcMapView>,
    pub controllers: Vec<MidiControllerView>,
    pub link_targets: Vec<MidiTargetView>,
    pub fixed_cc: Vec<FixedCcView>,
    pub clock: Option<MidiClockView>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MidiChannelView {
    pub path: String,
    pub value: u8,
    pub min: u8,
    pub max: u8,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MidiPcMapView {
    pub path: String,
    pub entries: Vec<usize>,
    pub preset_count: usize,
}

/// Result of an Apply attempt. A conflict is not an IPC error: the dialog needs
/// the current array to show Reload/Overwrite without losing the draft.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum MidiPcMapApplyResult {
    Applied {
        snapshot: DeviceSnapshot,
    },
    Conflict {
        current: Vec<usize>,
        snapshot: DeviceSnapshot,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MidiScope {
    Preset,
    Global,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MidiControllerView {
    pub path: String,
    pub label: String,
    pub scope: MidiScope,
    pub index: usize,
    pub source: String,
    pub source_options: Vec<String>,
    pub address: Option<ControlValue>,
    pub address_set: bool,
    pub learn: bool,
    pub position: Option<f64>,
    pub links: Vec<MidiLinkView>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MidiLinkState {
    /// Linkable continuous control in the current chain.
    Active,
    /// Target exists, but is not in this preset or is hidden by the current model.
    Inactive,
    /// Target exists, but is an enum/bool/option switch/EQ band that v1 cannot link.
    Unsupported,
    /// No matching path exists in any known block.
    Missing,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MidiLinkView {
    /// 1..3
    pub slot: usize,
    /// Stored value; None for an empty slot.
    pub path: Option<String>,
    pub target: Option<MidiTargetView>,
    pub min: f64,
    pub max: f64,
    /// None for an empty slot.
    pub state: Option<MidiLinkState>,
    /// e.g. "Not in this preset", "Model hidden".
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MidiTargetView {
    pub path: String,
    pub block: String,
    pub label: String,
    /// float | pfloat | number | enum | bool | ...
    pub kind: String,
    pub unit: String,
    pub min: f64,
    pub max: f64,
    /// Block is in the current chain and the control is visible.
    pub active: bool,
    /// Visible continuous control that has a menu/badge.
    pub linkable: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FixedCcView {
    pub cc: u8,
    pub path: String,
    pub label: String,
    pub behavior: String,
    pub target_path: String,
    pub available: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MidiClockView {
    pub path: String,
    pub value: f64,
    pub active: bool,
}

/// Derive the MIDI view from the raw store and the current chain.
pub fn midi_view(store: &NodeStore, chain: &ChainView) -> MidiView {
    let target_index = build_target_index(store, chain);
    let controllers = controller_paths(store)
        .into_iter()
        .map(|(path, scope, index, label)| {
            controller_view(store, &path, scope, index, label, &target_index)
        })
        .collect();
    MidiView {
        channel: channel_view(store),
        pc_map: pc_map_view(store),
        controllers,
        link_targets: link_targets_with_index(&target_index),
        fixed_cc: fixed_cc_views(store, chain, &target_index),
        clock: clock_view(store),
    }
}

/// Discover assignable controllers: `(path, scope, index, label)`.
///
/// Matches the live shape — `node_type() == "item"` with `value == "mctrl"` —
/// under the preset and global scopes. Preset controllers come first, each
/// scope sorted by path, with a 1-based `index` within the scope.
pub(crate) fn controller_paths(store: &NodeStore) -> Vec<(String, MidiScope, usize, String)> {
    let mut out = Vec::new();
    for (scope, dir) in [
        (MidiScope::Preset, r"root\app\output\pst"),
        (MidiScope::Global, r"root\settings\misc"),
    ] {
        let mut found: Vec<(String, String)> = Vec::new();
        for (path, node) in store.children(dir) {
            if node.node_type() == "item"
                && node.item_type() == "module"
                && node.value_str() == Some("mctrl")
            {
                let label = if node.desc().is_empty() {
                    path_name(path).to_string()
                } else {
                    node.desc().to_string()
                };
                found.push((path.clone(), label));
            }
        }
        found.sort_by(|left, right| left.0.cmp(&right.0));
        for (index, (path, label)) in found.into_iter().enumerate() {
            out.push((path, scope, index + 1, label));
        }
    }
    out
}

/// Resolve a controller by its discovered path and validate that the node is a
/// real assignable controller (`type=item`, `item_type=module`, `value=mctrl`).
///
/// Returns the canonical (normalized) discovered path, or `None` when `path` is
/// not one of the controllers [`controller_paths`] discovered. This is the
/// gate every typed write passes through, so the UI can never point a write at
/// an arbitrary node path.
pub fn controller_by_path(store: &NodeStore, path: &str) -> Option<String> {
    let path = normalize_path(path);
    controller_paths(store)
        .into_iter()
        .find(|(candidate, _, _, _)| *candidate == path)
        .map(|(candidate, _, _, _)| candidate)
}

/// Linkable picker targets for the current chain: visible `float`/`pfloat`/
/// `number` controls that are not option switches and not parametric-EQ bands.
pub(crate) fn link_targets(store: &NodeStore, chain: &ChainView) -> Vec<MidiTargetView> {
    link_targets_with_index(&build_target_index(store, chain))
}

/// Picker targets from an already-built index. `midi_view` builds the index
/// once for controllers, links, fixed CC labels, and this list.
fn link_targets_with_index(index: &HashMap<String, TargetEntry>) -> Vec<MidiTargetView> {
    let mut targets: Vec<MidiTargetView> = index
        .values()
        .filter(|entry| entry.linkable())
        .map(TargetEntry::to_target_view)
        .collect();
    targets.sort_by(|left, right| {
        left.block
            .cmp(&right.block)
            .then_with(|| left.label.cmp(&right.label))
            .then_with(|| left.path.cmp(&right.path))
    });
    targets
}

/// Internal index entry: a control with enough context to classify link state.
struct TargetEntry {
    path: String,
    block: String,
    label: String,
    kind: String,
    unit: String,
    min: f64,
    max: f64,
    in_chain: bool,
    visible: bool,
    continuous: bool,
    option_switch: bool,
    eq_band: bool,
}

impl TargetEntry {
    fn active(&self) -> bool {
        self.in_chain && self.visible
    }

    /// A control the parameter menu can link: visible, in the chain, continuous,
    /// and neither an option switch nor an excluded parametric-EQ band.
    fn linkable(&self) -> bool {
        self.active() && self.continuous && !self.option_switch && !self.eq_band
    }

    fn to_target_view(&self) -> MidiTargetView {
        MidiTargetView {
            path: self.path.clone(),
            block: self.block.clone(),
            label: self.label.clone(),
            kind: self.kind.clone(),
            unit: self.unit.clone(),
            min: self.min,
            max: self.max,
            active: self.active(),
            linkable: self.linkable(),
        }
    }
}

/// Index every control in the current chain plus the available blocks, keyed by
/// normalized path. Includes hidden, discrete, and out-of-chain controls so
/// existing links resolve to `Inactive`/`Unsupported` instead of `Missing`.
fn build_target_index(store: &NodeStore, chain: &ChainView) -> HashMap<String, TargetEntry> {
    let mut blocks: Vec<(String, bool)> = Vec::new();
    for block in &chain.blocks {
        if !blocks.iter().any(|(path, _)| path == &block.path) {
            blocks.push((block.path.clone(), true));
        }
    }
    for block in &chain.available_blocks {
        if !blocks.iter().any(|(path, _)| path == &block.path) {
            blocks.push((block.path.clone(), false));
        }
    }

    let mut index = HashMap::new();
    for (block_path, in_chain) in blocks {
        let editor = block_editor(store, &block_path);
        for control in editor.flatten_controls() {
            let path = normalize_path(&control.path);
            let entry = TargetEntry {
                path: path.clone(),
                block: editor.label.clone(),
                label: control.label_or_name().to_string(),
                kind: control.kind.clone(),
                unit: control.unit.clone(),
                min: control.display_span().0,
                max: control.display_span().1,
                in_chain,
                visible: control.visible,
                continuous: is_continuous(control),
                option_switch: control.options.len() > 1,
                eq_band: is_parametric_eq(&path),
            };
            index.entry(path).or_insert(entry);
        }
    }
    index
}

/// Whether a control path belongs to the excluded parametric-EQ band group.
fn is_parametric_eq(path: &str) -> bool {
    let path = normalize_path(path);
    path == r"root\app\parametric_eq"
        || path.starts_with(r"root\app\parametric_eq\")
        || path.starts_with(r"root\app\parametric_eq-")
}

fn channel_view(store: &NodeStore) -> Option<MidiChannelView> {
    const PATH: &str = r"root\settings\misc\midi_a";
    let node = store.get(PATH)?;
    if node.node_type() != "enum" {
        return None;
    }
    let value = node.value_str()?.trim().parse::<u8>().ok()?;
    let options: Vec<u8> = node
        .options()
        .iter()
        .filter_map(|option| option.trim().parse::<u8>().ok())
        .collect();
    let min = options.iter().copied().min()?;
    let max = options.iter().copied().max()?;
    Some(MidiChannelView {
        path: PATH.to_string(),
        value,
        min,
        max,
    })
}

/// Read the 60-entry PC map from `root\cpst`, or `None` if the node is missing
/// or is not exactly 60 integers.
pub fn pc_entries(store: &NodeStore) -> Option<Vec<usize>> {
    const PATH: &str = r"root\cpst";
    let node = store.get(PATH)?;
    let entries: Vec<usize> = node
        .value()?
        .as_array()?
        .iter()
        .map(|value| value.as_u64().map(|number| number as usize))
        .collect::<Option<Vec<_>>>()?;
    (entries.len() == 60).then_some(entries)
}

fn pc_map_view(store: &NodeStore) -> Option<MidiPcMapView> {
    const PATH: &str = r"root\cpst";
    Some(MidiPcMapView {
        path: PATH.to_string(),
        entries: pc_entries(store)?,
        preset_count: preset_state(store).names.len(),
    })
}

fn clock_view(store: &NodeStore) -> Option<MidiClockView> {
    const PATH: &str = r"root\midi_tempo";
    let value = store.value_f64(PATH)?;
    Some(MidiClockView {
        path: PATH.to_string(),
        value,
        active: value > 0.0,
    })
}

fn controller_view(
    store: &NodeStore,
    path: &str,
    scope: MidiScope,
    index: usize,
    label: String,
    target_index: &HashMap<String, TargetEntry>,
) -> MidiControllerView {
    let src_path = format!("{path}\\src");
    let source = store.value_str(&src_path).unwrap_or_default().to_string();
    let source_options = store
        .get(&src_path)
        .map(|node| node.options())
        .unwrap_or_default();
    let address = address_control(store, &format!("{path}\\opt1_address"));
    let address_set = address
        .as_ref()
        .is_some_and(|control| control.value >= 32.0);
    let learn = store
        .get(&format!("{path}\\lrn"))
        .and_then(|node| node.value_bool())
        .unwrap_or(false);
    let position = store.value_f64(&format!("{path}\\_st"));
    MidiControllerView {
        path: path.to_string(),
        label,
        scope,
        index,
        source,
        source_options,
        address,
        address_set,
        learn,
        position,
        links: link_views(store, path, target_index),
    }
}

fn address_control(store: &NodeStore, path: &str) -> Option<ControlValue> {
    let node = store.get(path)?;
    let value = node.value_f64()?;
    Some(ControlValue {
        id: path.to_string(),
        label: "Address".to_string(),
        value,
        min: node.min().unwrap_or(32.0),
        max: node.max().unwrap_or(127.0),
        step: 1.0,
        unit: node.unit().to_string(),
    })
}

fn link_views(
    store: &NodeStore,
    controller: &str,
    target_index: &HashMap<String, TargetEntry>,
) -> Vec<MidiLinkView> {
    (1..=3)
        .map(|slot| {
            let base = format!("{controller}\\lnk{slot}");
            let stored = store
                .value_str(&format!("{base}\\lnk"))
                .map(str::to_string)
                .filter(|value| !value.trim().is_empty());
            let min = store.value_f64(&format!("{base}\\min")).unwrap_or(0.0);
            let max = store.value_f64(&format!("{base}\\max")).unwrap_or(100.0);

            let Some(stored) = stored else {
                return MidiLinkView {
                    slot,
                    path: None,
                    target: None,
                    min,
                    max,
                    state: None,
                    detail: None,
                };
            };
            let path = normalize_path(&stored);
            match target_index.get(&path) {
                None => MidiLinkView {
                    slot,
                    path: Some(path),
                    target: None,
                    min,
                    max,
                    state: Some(MidiLinkState::Missing),
                    detail: None,
                },
                Some(entry) => {
                    let (state, detail) = classify_link(entry);
                    MidiLinkView {
                        slot,
                        path: Some(path),
                        target: Some(entry.to_target_view()),
                        min,
                        max,
                        state: Some(state),
                        detail,
                    }
                }
            }
        })
        .collect()
}

fn classify_link(entry: &TargetEntry) -> (MidiLinkState, Option<String>) {
    if entry.eq_band {
        return (
            MidiLinkState::Unsupported,
            Some("Parametric EQ band".to_string()),
        );
    }
    if entry.option_switch {
        return (
            MidiLinkState::Unsupported,
            Some("Option switch".to_string()),
        );
    }
    if !entry.continuous {
        return (
            MidiLinkState::Unsupported,
            Some("Not a continuous control".to_string()),
        );
    }
    if entry.in_chain && entry.visible {
        return (MidiLinkState::Active, None);
    }
    if !entry.in_chain {
        return (
            MidiLinkState::Inactive,
            Some("Not in this preset".to_string()),
        );
    }
    (MidiLinkState::Inactive, Some("Model hidden".to_string()))
}

fn fixed_cc_views(
    store: &NodeStore,
    chain: &ChainView,
    target_index: &HashMap<String, TargetEntry>,
) -> Vec<FixedCcView> {
    let mut out = Vec::new();
    for (path, node) in store.children("root") {
        let name = path_name(path);
        if !name.starts_with("_cc") {
            continue;
        }
        let Some(cc) = node.value_f64().map(|value| value as u8) else {
            continue;
        };
        let target_path = node.reference().map(normalize_path).unwrap_or_default();
        let behavior = fixed_cc_behavior(&target_path);
        let label = fixed_cc_label(store, chain, target_index, &target_path);
        out.push(FixedCcView {
            cc,
            path: path.clone(),
            label,
            behavior,
            available: fixed_cc_available(chain, &target_path),
            target_path,
        });
    }
    out.sort_by_key(|view| view.cc);
    out
}

fn fixed_cc_behavior(target: &str) -> String {
    if target.ends_with(r"\on_off") {
        "0–63 off · 64–127 on".to_string()
    } else if target == r"root\app\output\vol" {
        "continuous 0–127".to_string()
    } else if target == r"root\pst_up" || target == r"root\pst_down" {
        "trigger".to_string()
    } else {
        "target-specific".to_string()
    }
}

fn fixed_cc_label(
    store: &NodeStore,
    chain: &ChainView,
    target_index: &HashMap<String, TargetEntry>,
    target: &str,
) -> String {
    match target {
        r"root\pst_up" => return "Preset up".to_string(),
        r"root\pst_down" => return "Preset down".to_string(),
        r"root\app\output\vol" => return "Output volume".to_string(),
        _ => {}
    }
    if target.ends_with(r"\on_off") {
        let block = path_parent(target);
        return format!("{} On/Off", block_label_for(store, chain, block));
    }
    if let Some(entry) = target_index.get(target) {
        return format!("{} · {}", entry.block, entry.label);
    }
    friendly_path_label(target)
}

fn block_label_for(store: &NodeStore, chain: &ChainView, block_path: &str) -> String {
    for block in &chain.blocks {
        if block.path == block_path {
            return block.label.clone();
        }
    }
    for block in &chain.available_blocks {
        if block.path == block_path {
            let name = if block.name.is_empty() {
                &block.desc
            } else {
                &block.name
            };
            return name.clone();
        }
    }
    let label = block_editor(store, block_path).label;
    if !label.is_empty() {
        label
    } else {
        friendly_path_label(block_path)
    }
}

fn fixed_cc_available(chain: &ChainView, target: &str) -> bool {
    if matches!(
        target,
        r"root\pst_up" | r"root\pst_down" | r"root\app\output\vol"
    ) {
        return true;
    }
    chain
        .blocks
        .iter()
        .any(|block| target == block.path || target.starts_with(&format!("{}\\", block.path)))
}

fn friendly_path_label(path: &str) -> String {
    let name = path_name(path).replace('_', " ");
    if name.trim().is_empty() {
        path.to_string()
    } else {
        title_case(&name)
    }
}

fn title_case(text: &str) -> String {
    text.split_whitespace()
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use stomp_protocol::node::{Node, NodeStore};
    use stomp_protocol::router::ChainBlock;

    use crate::snapshot::{AvailableBlock, ChainView};

    fn put(store: &mut NodeStore, path: &str, value: Value) {
        store.insert(path, Node::new(value.as_object().unwrap().clone()));
    }

    fn chain_block(path: &str, label: &str) -> ChainBlock {
        ChainBlock {
            path: path.to_string(),
            label: label.to_string(),
            family: "utility".to_string(),
            on: Some(true),
            on_path: format!("{path}\\on_off"),
            in_chain: true,
            control_revision: 0,
        }
    }

    fn available_block(path: &str, name: &str) -> AvailableBlock {
        AvailableBlock {
            path: path.to_string(),
            name: name.to_string(),
            desc: name.to_string(),
        }
    }

    fn add_link(store: &mut NodeStore, controller: &str, slot: usize, target: &str) {
        put(
            store,
            &format!(r"{controller}\lnk{slot}\lnk"),
            json!({"type":"item","item_type":"link","value": target}),
        );
        put(
            store,
            &format!(r"{controller}\lnk{slot}\min"),
            json!({"type":"float","value":0.0,"min":0.0,"max":100.0}),
        );
        put(
            store,
            &format!(r"{controller}\lnk{slot}\max"),
            json!({"type":"float","value":100.0,"min":0.0,"max":100.0}),
        );
    }

    fn linkable_store() -> (NodeStore, ChainView) {
        let mut store = NodeStore::new();
        // drive block (in chain): gain (float), boost (pfloat option switch), mode (enum)
        put(
            &mut store,
            r"root\app\drive",
            json!({"type":"item","item_type":"block","desc":"Drive"}),
        );
        put(
            &mut store,
            r"root\app\drive\gain",
            json!({"type":"float","value":6.0,"min":0.0,"max":10.0,"desc":"Gain"}),
        );
        put(
            &mut store,
            r"root\app\drive\boost",
            json!({"type":"pfloat","value":0.0,"min":0.0,"max":1.0,"style":"voptions:ON|OFF","desc":"Boost"}),
        );
        put(
            &mut store,
            r"root\app\drive\mode",
            json!({"type":"enum","value":"A","options":["A","B"],"desc":"Mode"}),
        );
        // parametric_eq block (in chain): band gain (excluded from link targets)
        put(
            &mut store,
            r"root\app\parametric_eq",
            json!({"type":"item","item_type":"block","desc":"Parametric EQ"}),
        );
        put(
            &mut store,
            r"root\app\parametric_eq\band_1",
            json!({"type":"float","value":0.0,"min":-20.0,"max":20.0,"desc":"Band 1"}),
        );
        // delay block (available, not in chain): mix (float)
        put(
            &mut store,
            r"root\app\delay",
            json!({"type":"item","item_type":"block","desc":"Delay"}),
        );
        put(
            &mut store,
            r"root\app\delay\mix",
            json!({"type":"float","value":20.0,"min":0.0,"max":100.0,"desc":"Mix"}),
        );

        let chain = ChainView {
            blocks: vec![
                chain_block(r"root\app\drive", "Drive"),
                chain_block(r"root\app\parametric_eq", "Parametric EQ"),
            ],
            available_blocks: vec![available_block(r"root\app\delay", "Delay")],
            ..Default::default()
        };
        (store, chain)
    }

    #[test]
    fn discovers_all_six_controllers_from_live_shape() {
        let mut store = NodeStore::new();
        put(
            &mut store,
            r"root\app\output\pst\ctl1",
            json!({"type":"item","item_type":"module","value":"mctrl","desc":"Controller 1"}),
        );
        put(
            &mut store,
            r"root\app\output\pst\ctl2",
            json!({"type":"item","item_type":"module","value":"mctrl","desc":"Controller 2"}),
        );
        put(
            &mut store,
            r"root\app\output\pst\ctl3",
            json!({"type":"item","item_type":"module","value":"mctrl","desc":"Controller 3"}),
        );
        put(
            &mut store,
            r"root\settings\misc\ctl3",
            json!({"type":"item","item_type":"module","value":"mctrl","desc":"Global Controller 1"}),
        );
        put(
            &mut store,
            r"root\settings\misc\ctl4",
            json!({"type":"item","item_type":"module","value":"mctrl","desc":"Global Controller 2"}),
        );
        put(
            &mut store,
            r"root\settings\misc\ctl5",
            json!({"type":"item","item_type":"module","value":"mctrl","desc":"Global Controller 3"}),
        );
        // A module without value="mctrl" must be ignored (e.g. the preset level module).
        put(
            &mut store,
            r"root\app\output\pst\level",
            json!({"type":"item","item_type":"module","value":"pst","desc":"Level"}),
        );
        // `value="mctrl"` with a non-module `item_type` must also be ignored:
        // discovery requires type=item + item_type=module + value=mctrl.
        put(
            &mut store,
            r"root\app\output\pst\ctl9",
            json!({"type":"item","item_type":"folder","value":"mctrl","desc":"Not a module"}),
        );

        let view = midi_view(&store, &ChainView::default());
        assert_eq!(view.controllers.len(), 6, "{:#?}", view.controllers);
        let preset: Vec<_> = view
            .controllers
            .iter()
            .filter(|c| c.scope == MidiScope::Preset)
            .collect();
        let global: Vec<_> = view
            .controllers
            .iter()
            .filter(|c| c.scope == MidiScope::Global)
            .collect();
        assert_eq!(preset.len(), 3);
        assert_eq!(global.len(), 3);
        assert!(preset.iter().all(|c| c.label.starts_with("Controller ")));
        assert!(global
            .iter()
            .all(|c| c.label.starts_with("Global Controller ")));
        assert!(preset.iter().all(|c| c.index >= 1 && c.index <= 3));
    }

    #[test]
    fn excludes_option_switches_and_parametric_eq_from_link_targets() {
        let (store, chain) = linkable_store();
        let targets = link_targets(&store, &chain);
        let paths: Vec<&str> = targets.iter().map(|t| t.path.as_str()).collect();
        assert_eq!(paths, vec![r"root\app\drive\gain"], "{:#?}", targets);
        assert!(targets.iter().all(|t| t.linkable && t.active));
    }

    #[test]
    fn resolves_active_inactive_unsupported_and_missing_links() {
        let (mut store, chain) = linkable_store();
        put(
            &mut store,
            r"root\app\output\pst\ctl1",
            json!({"type":"item","item_type":"module","value":"mctrl","desc":"Controller 1"}),
        );
        add_link(
            &mut store,
            r"root\app\output\pst\ctl1",
            1,
            r"root\app\drive\gain",
        ); // Active
        add_link(
            &mut store,
            r"root\app\output\pst\ctl1",
            2,
            r"root\app\delay\mix",
        ); // Inactive
        add_link(
            &mut store,
            r"root\app\output\pst\ctl1",
            3,
            r"root\app\drive\mode",
        ); // Unsupported
        put(
            &mut store,
            r"root\app\output\pst\ctl2",
            json!({"type":"item","item_type":"module","value":"mctrl","desc":"Controller 2"}),
        );
        add_link(
            &mut store,
            r"root\app\output\pst\ctl2",
            1,
            r"root\app\ghost\param",
        ); // Missing

        let view = midi_view(&store, &chain);
        let ctl1 = view
            .controllers
            .iter()
            .find(|c| c.scope == MidiScope::Preset && c.index == 1)
            .expect("controller 1");
        assert_eq!(ctl1.links.len(), 3);
        assert_eq!(ctl1.links[0].state, Some(MidiLinkState::Active));
        assert_eq!(ctl1.links[0].path.as_deref(), Some(r"root\app\drive\gain"));
        assert!(ctl1.links[0].target.is_some());

        assert_eq!(ctl1.links[1].state, Some(MidiLinkState::Inactive));
        assert_eq!(ctl1.links[1].path.as_deref(), Some(r"root\app\delay\mix"));
        assert_eq!(ctl1.links[1].detail.as_deref(), Some("Not in this preset"));

        assert_eq!(ctl1.links[2].state, Some(MidiLinkState::Unsupported));
        assert_eq!(ctl1.links[2].path.as_deref(), Some(r"root\app\drive\mode"));

        let ctl2 = view
            .controllers
            .iter()
            .find(|c| c.scope == MidiScope::Preset && c.index == 2)
            .expect("controller 2");
        assert_eq!(ctl2.links[0].state, Some(MidiLinkState::Missing));
        assert_eq!(ctl2.links[0].target, None);
    }

    #[test]
    fn maps_channel_pc_map_fixed_cc_and_clock() {
        let mut store = NodeStore::new();
        put(
            &mut store,
            r"root\settings\misc\midi_a",
            json!({"type":"enum","value":"4","options":["0","1","2","3","4","5","6","7","8","9","10","11","12","13","14","15"],"desc":"MIDI Address"}),
        );
        put(
            &mut store,
            r"root\cpst",
            json!({"type":"ctrl","src":"midipc","ref":"root\\app\\preset","value":[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59]}),
        );
        put(
            &mut store,
            r"root\midi_tempo",
            json!({"type":"ctrl","src":"midick","ref":"root\\app\\output\\tempo_bpm","value":120.5}),
        );
        put(
            &mut store,
            r"root\_cc1",
            json!({"type":"ctrl","src":"midicc","value":1,"ref":"root\\app\\drive\\on_off"}),
        );
        put(
            &mut store,
            r"root\_cc2",
            json!({"type":"ctrl","src":"midicc","value":7,"ref":"root\\app\\output\\vol"}),
        );
        put(
            &mut store,
            r"root\_cc3",
            json!({"type":"ctrl","src":"midicc","value":64,"ref":"root\\pst_up"}),
        );
        put(
            &mut store,
            r"root\presets",
            json!({"type":"list","item_type":"pst_pst","value":["A","B","C"]}),
        );
        put(
            &mut store,
            r"root\app\drive",
            json!({"type":"item","item_type":"block","desc":"Drive"}),
        );
        put(
            &mut store,
            r"root\app\drive\on_off",
            json!({"type":"enum","value":"ON","options":["ON","OFF"]}),
        );

        let chain = ChainView {
            blocks: vec![chain_block(r"root\app\drive", "Drive")],
            ..Default::default()
        };
        let view = midi_view(&store, &chain);

        let channel = view.channel.expect("channel");
        assert_eq!(channel.value, 4);
        assert_eq!(channel.min, 0);
        assert_eq!(channel.max, 15);
        assert_eq!(channel.path, r"root\settings\misc\midi_a");

        let pc_map = view.pc_map.expect("pc map");
        assert_eq!(pc_map.entries.len(), 60);
        assert_eq!(pc_map.entries[0], 0);
        assert_eq!(pc_map.entries[59], 59);
        assert_eq!(pc_map.preset_count, 3);

        let clock = view.clock.expect("clock");
        assert!(clock.active);
        assert!((clock.value - 120.5).abs() < f64::EPSILON);

        assert_eq!(view.fixed_cc.len(), 3);
        let on_off = view.fixed_cc.iter().find(|c| c.cc == 1).unwrap();
        assert_eq!(on_off.behavior, "0–63 off · 64–127 on");
        assert!(on_off.label.ends_with("On/Off"), "{:?}", on_off.label);
        assert!(on_off.available);
        assert_eq!(on_off.target_path, r"root\app\drive\on_off");

        let vol = view.fixed_cc.iter().find(|c| c.cc == 7).unwrap();
        assert_eq!(vol.behavior, "continuous 0–127");
        assert_eq!(vol.label, "Output volume");

        let pst_up = view.fixed_cc.iter().find(|c| c.cc == 64).unwrap();
        assert_eq!(pst_up.behavior, "trigger");
        assert_eq!(pst_up.label, "Preset up");
    }

    #[test]
    fn address_below_32_is_reported_as_not_set() {
        let mut store = NodeStore::new();
        put(
            &mut store,
            r"root\app\output\pst\ctl1",
            json!({"type":"item","item_type":"module","value":"mctrl","desc":"Controller 1"}),
        );
        put(
            &mut store,
            r"root\app\output\pst\ctl1\opt1_address",
            json!({"type":"float","value":0.0,"min":32.0,"max":127.0,"dec":0}),
        );
        put(
            &mut store,
            r"root\app\output\pst\ctl2",
            json!({"type":"item","item_type":"module","value":"mctrl","desc":"Controller 2"}),
        );
        put(
            &mut store,
            r"root\app\output\pst\ctl2\opt1_address",
            json!({"type":"float","value":42.0,"min":32.0,"max":127.0,"dec":0}),
        );

        let view = midi_view(&store, &ChainView::default());
        let ctl1 = view
            .controllers
            .iter()
            .find(|c| c.index == 1)
            .expect("controller 1");
        assert!(ctl1.address.is_some());
        assert!(!ctl1.address_set, "0.0 is below the 32 minimum");

        let ctl2 = view
            .controllers
            .iter()
            .find(|c| c.index == 2)
            .expect("controller 2");
        assert!(ctl2.address.is_some());
        assert!(ctl2.address_set);
        assert!((ctl2.address.as_ref().unwrap().value - 42.0).abs() < f64::EPSILON);
    }

    #[test]
    fn controller_by_path_accepts_only_discovered_mctrl_nodes() {
        let mut store = NodeStore::new();
        put(
            &mut store,
            r"root\app\output\pst\ctl1",
            json!({"type":"item","item_type":"module","value":"mctrl","desc":"Controller 1"}),
        );
        put(
            &mut store,
            r"root\app\output\pst\level",
            json!({"type":"item","item_type":"module","value":"pst","desc":"Level"}),
        );

        assert_eq!(
            controller_by_path(&store, r"root\app\output\pst\ctl1").as_deref(),
            Some(r"root\app\output\pst\ctl1")
        );
        assert_eq!(
            controller_by_path(&store, r"root\app\output\pst\level"),
            None
        );
        assert_eq!(
            controller_by_path(&store, r"root\app\output\pst\ghost"),
            None
        );
    }

    #[test]
    fn missing_midi_nodes_yield_an_empty_view_without_panicking() {
        let store = NodeStore::new();
        let view = midi_view(&store, &ChainView::default());
        assert!(view.channel.is_none());
        assert!(view.pc_map.is_none());
        assert!(view.clock.is_none());
        assert!(view.controllers.is_empty());
        assert!(view.link_targets.is_empty());
        assert!(view.fixed_cc.is_empty());
    }
}
