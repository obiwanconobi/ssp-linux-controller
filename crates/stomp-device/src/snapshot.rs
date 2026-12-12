//! UI-facing view models. These are the only values the React layer sees:
//! opaque IDs (currently device paths), typed controls, no sockets.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use stomp_eq::{BandType, EqBand};

use crate::device::AuthStatus;
use crate::midi::MidiView;
use stomp_protocol::editor::block_model_type;
use stomp_protocol::preset::preset_references;
use stomp_protocol::router::{ChainBlock, ChainSlot};
use stomp_protocol::NodeStore;
use stomp_protocol::{
    normalize_path, path_name, path_parent, GLOBAL_EQ_PATH, IR_PATH, NAM_DRIVE_PATH, NAM_PATH,
    PNAM_DRIVE_PATH, PNAM_PATH, VXAMP_PATH, VXAMP_SLOT_SIZE,
};

pub const INPUT_GAIN_1_PATH: &str = r"root\settings\input\gain1";
pub const INPUT_GAIN_2_PATH: &str = r"root\settings\input\gain2";
pub const INPUT_CONNECTED_1_PATH: &str = r"root\settings\input\_connected1";
pub const INPUT_CONNECTED_2_PATH: &str = r"root\settings\input\_connected2";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct DeviceSnapshot {
    pub revision: u64,
    pub connected: bool,
    pub device_name: String,
    pub firmware: String,
    pub device_id: String,
    pub usb_status: String,
    pub preset: PresetView,
    pub chain: ChainView,
    pub master: MasterView,
    pub input: InputView,
    pub meters: Meters,
    pub eq: Option<EqView>,
    pub lists: Vec<LibraryList>,
    pub capabilities: Capabilities,
    #[serde(default)]
    pub auth: AuthStatus,
    #[serde(default)]
    pub midi: MidiView,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PresetView {
    pub current: String,
    pub index: Option<usize>,
    pub names: Vec<String>,
    pub list_path: Option<String>,
    pub preset_path: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ChainView {
    pub router_present: bool,
    pub slots: Vec<ChainSlot>,
    pub blocks: Vec<ChainBlock>,
    pub available_blocks: Vec<AvailableBlock>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AvailableBlock {
    pub path: String,
    pub name: String,
    pub desc: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PresetColorView {
    pub id: String,
    pub value: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct MasterView {
    pub volume: Option<ControlValue>,
    pub tempo: Option<ControlValue>,
    pub preset_level: Option<ControlValue>,
    pub preset_color: Option<PresetColorView>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ControlValue {
    pub id: String,
    pub label: String,
    pub value: f64,
    pub min: f64,
    pub max: f64,
    pub step: f64,
    pub unit: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct InputView {
    pub gain1: Option<ControlValue>,
    pub gain2: Option<ControlValue>,
    pub connected1: Option<bool>,
    pub connected2: Option<bool>,
}

impl InputView {
    pub fn available(&self) -> bool {
        self.gain1.is_some() || self.gain2.is_some() || self.connected1.is_some()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Meters {
    pub input: [f32; 2],
    pub output: [f32; 2],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EqView {
    pub path: String,
    pub on_path: String,
    pub enabled: bool,
    pub bands: Vec<EqBandView>,
}

/// One EQ band as the UI sees it. `index` is always 1-based; `device_index` is
/// the firmware's own number (0-based on 2.4.4, 1-based on some simulators).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EqBandView {
    pub index: usize,
    pub device_index: usize,
    pub enabled: bool,
    pub kind: BandType,
    pub frequency: f64,
    pub gain_db: f64,
    pub q: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LibraryList {
    pub path: String,
    pub label: String,
    pub kind: String,
    pub slot_size: usize,
    pub active_slot: Option<usize>,
    pub slots: Vec<LibrarySlot>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LibrarySlot {
    pub index: usize,
    pub name: String,
    /// True when the slot holds a capture (non-empty name); unrelated to preset use.
    pub used: bool,
    /// True when a selector in the live signal chain points at this capture.
    pub active: bool,
    /// Preset slots whose `root\presets.used` entry points at this capture.
    #[serde(default)]
    pub used_by: Vec<usize>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Capabilities {
    pub router: bool,
    pub global_eq: bool,
    pub tuner: bool,
    pub dual_nam: bool,
    pub dual_ir: bool,
    pub parametric_nam: bool,
}

pub fn device_info(store: &NodeStore) -> (String, String, String, String) {
    (
        store
            .value_str(r"root\sys\_name")
            .unwrap_or_default()
            .to_string(),
        store
            .value_str(r"root\sys\_ver")
            .unwrap_or_default()
            .to_string(),
        store
            .value_str(r"root\sys\_id")
            .unwrap_or_default()
            .to_string(),
        store
            .value_str(r"root\usb\_status")
            .unwrap_or_default()
            .to_string(),
    )
}

pub fn master_view(store: &NodeStore) -> MasterView {
    let base = find_master_base(store);
    let Some(base) = base else {
        return MasterView::default();
    };
    let volume = control(store, &format!("{base}\\vol"), "Master volume", 1.0);
    let tempo = control(store, &format!("{base}\\tempo_bpm"), "Tempo", 1.0)
        .or_else(|| control(store, &format!("{base}\\pst\\tmp"), "Tempo", 1.0));
    // Firmware 2.5.3 exposes the preset level at `pst\level`. Keep the older
    // `lvl`/`vol` spellings as fallbacks for captured fixtures and older builds.
    let preset_level = control(store, &format!("{base}\\pst\\level"), "Preset level", 0.1)
        .or_else(|| control(store, &format!("{base}\\pst\\lvl"), "Preset level", 0.1))
        .or_else(|| control(store, &format!("{base}\\pst\\vol"), "Preset level", 0.1));
    let color_path = format!("{base}\\pst\\color");
    let preset_color = store
        .get(&color_path)
        .and_then(|node| node.value_str())
        .map(|value| PresetColorView {
            id: color_path,
            value: value.to_string(),
        });
    MasterView {
        volume,
        tempo,
        preset_level,
        preset_color,
    }
}

pub fn input_view(store: &NodeStore) -> InputView {
    InputView {
        gain1: control(store, INPUT_GAIN_1_PATH, "In 1 digital gain", 0.1),
        gain2: control(store, INPUT_GAIN_2_PATH, "In 2 digital gain", 0.1),
        connected1: store.get(INPUT_CONNECTED_1_PATH).and_then(|node| {
            node.value_bool().or_else(|| {
                node.value_str()
                    .map(|value| value.eq_ignore_ascii_case("YES"))
            })
        }),
        connected2: store.get(INPUT_CONNECTED_2_PATH).and_then(|node| {
            node.value_bool().or_else(|| {
                node.value_str()
                    .map(|value| value.eq_ignore_ascii_case("YES"))
            })
        }),
    }
}

fn find_master_base(store: &NodeStore) -> Option<String> {
    if store.contains(r"root\app\output\vol") {
        return Some(r"root\app\output".to_string());
    }
    if store.contains(r"root\app\master\vol") {
        return Some(r"root\app\master".to_string());
    }
    store
        .iter()
        .find(|(path, _)| {
            matches!(path_name(path), "master" | "output")
                && store.contains(&format!("{path}\\vol"))
        })
        .map(|(path, _)| path.clone())
}

fn control(store: &NodeStore, path: &str, label: &str, step: f64) -> Option<ControlValue> {
    let node = store.get(path)?;
    let value = node.value_f64()?;
    Some(ControlValue {
        id: path.to_string(),
        label: label.to_string(),
        value,
        min: node.min().unwrap_or(0.0),
        max: node.max().unwrap_or(100.0),
        step,
        unit: node.unit().to_string(),
    })
}

pub fn meters(store: &NodeStore) -> Meters {
    let read = |name: &str| {
        store
            .value_f64(&format!(r"root\sys\_meters\_{name}"))
            .unwrap_or(0.0) as f32
    };
    Meters {
        input: [read("in0"), read("in1")],
        output: [read("out0"), read("out1")],
    }
}

pub fn eq_view(store: &NodeStore) -> Option<EqView> {
    let mut path = if store.contains(GLOBAL_EQ_PATH) {
        GLOBAL_EQ_PATH.to_string()
    } else {
        store
            .iter()
            .find(|(candidate, node)| {
                path_name(candidate) == "global_eq" && node.node_type() == "item"
            })
            .map(|(path, _)| path.clone())?
    };
    if store.get(&path).is_none() {
        path = GLOBAL_EQ_PATH.to_string();
    }
    let on_path = format!("{path}\\on_off");
    let enabled = store
        .value_str(&on_path)
        .map(|value| value.eq_ignore_ascii_case("ON"))
        .unwrap_or(false);

    let editor = stomp_protocol::editor::block_editor(store, &path);
    let mut bands: std::collections::BTreeMap<usize, EqBand> = std::collections::BTreeMap::new();
    for control in editor.flatten_controls() {
        let (prefix, index) = match control.name.rsplit_once('_') {
            Some((prefix, index)) => (prefix, index),
            None => continue,
        };
        let Ok(index) = index.parse::<usize>() else {
            continue;
        };
        let band = bands
            .entry(index)
            .or_insert_with(|| EqBand::new(index, stomp_eq::BandType::Bell, 1000.0, 0.0, 0.707));
        match prefix {
            "band" => band.gain_db = control.numeric_value().unwrap_or(0.0),
            "freq" => band.frequency = control.numeric_value().unwrap_or(1000.0),
            "q" => band.q = control.numeric_value().unwrap_or(0.707),
            "type" => {
                band.kind = stomp_eq::BandType::parse(control.value.as_str().unwrap_or("BELL"))
            }
            _ => {}
        }
    }
    if bands.is_empty() {
        return None;
    }
    let one_based = bands.keys().next().is_some_and(|index| *index >= 1);
    let bands = bands
        .into_iter()
        .map(|(device_index, band)| EqBandView {
            index: if one_based {
                device_index
            } else {
                device_index + 1
            },
            device_index,
            enabled: band.enabled,
            kind: band.kind,
            frequency: band.frequency,
            gain_db: band.gain_db,
            q: band.q,
        })
        .collect();
    Some(EqView {
        path,
        on_path,
        enabled,
        bands,
    })
}

pub fn library_lists(store: &NodeStore) -> Vec<LibraryList> {
    let mut paths: Vec<String> = Vec::new();
    for path in [
        NAM_PATH,
        PNAM_PATH,
        NAM_DRIVE_PATH,
        PNAM_DRIVE_PATH,
        IR_PATH,
        VXAMP_PATH,
    ] {
        if store.contains(path) {
            paths.push(path.to_string());
        }
    }
    for (path, node) in store.iter() {
        let item_type = node.item_type().to_ascii_lowercase();
        let supported = matches!(item_type.as_str(), "nam" | "pnam" | "ir" | "wav" | "vxamp")
            || item_type.starts_with("nam_")
            || item_type.starts_with("pnam_")
            || item_type.starts_with("ir_")
            || item_type.starts_with("wav_")
            || item_type.starts_with("vxamp_");
        if node.node_type() == "list" && supported && !paths.contains(path) {
            paths.push(path.clone());
        }
    }

    // Index preset references by (capture list, capture) in one pass so each
    // slot is an O(1) lookup instead of a full reference scan.
    let references = preset_references(store);
    let mut used_by_capture: HashMap<(&str, &str), Vec<usize>> = HashMap::new();
    for reference in &references {
        if reference.list_path.is_empty() || reference.capture.is_empty() {
            continue;
        }
        used_by_capture
            .entry((reference.list_path.as_str(), reference.capture.as_str()))
            .or_default()
            .push(reference.preset_index);
    }
    for presets in used_by_capture.values_mut() {
        presets.sort_unstable();
        presets.dedup();
    }

    let kinds: HashMap<String, String> = paths
        .iter()
        .filter_map(|path| {
            let node = store.get(path)?;
            Some((path.clone(), list_kind(path, node.item_type())))
        })
        .collect();
    // All live selectors are grouped by list in one store pass, then resolved
    // per list (the model-type check still walks that selector's block).
    let active_slots_by_list = active_slots_by_list(store, &kinds);

    let mut out = Vec::new();
    for path in paths {
        let Some(node) = store.get(&path) else {
            continue;
        };
        let Some(kind) = kinds.get(&path).cloned() else {
            continue;
        };
        let names: Vec<String> = node
            .value()
            .and_then(|value| value.as_array())
            .map(|items| {
                items
                    .iter()
                    .map(|item| item.as_str().unwrap_or_default().to_string())
                    .collect()
            })
            .unwrap_or_default();
        let active_slots: &[usize] = active_slots_by_list
            .get(&path)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let active_slot = active_slots.first().copied();
        let slots = names
            .into_iter()
            .enumerate()
            .map(|(index, name)| {
                let used_by = used_by_capture
                    .get(&(path.as_str(), name.as_str()))
                    .cloned()
                    .unwrap_or_default();
                LibrarySlot {
                    index,
                    used: !name.is_empty(),
                    active: active_slots.contains(&index),
                    name,
                    used_by,
                }
            })
            .collect();
        let slot_size =
            node.size()
                .map(|size| size as usize)
                .unwrap_or_else(|| match kind.as_str() {
                    "pnam" => stomp_protocol::PNAM_SLOT_SIZE,
                    "ir" => stomp_protocol::IR_LENGTH * 4,
                    "vxamp" => VXAMP_SLOT_SIZE,
                    _ => stomp_protocol::NAM_SLOT_SIZE,
                });
        out.push(LibraryList {
            label: list_label(&path, node.desc()),
            path,
            kind,
            slot_size,
            active_slot,
            slots,
        });
    }
    out
}

fn list_kind(path: &str, item_type: &str) -> String {
    if path == NAM_PATH || path == NAM_DRIVE_PATH {
        "nam"
    } else if path == PNAM_PATH || path == PNAM_DRIVE_PATH {
        "pnam"
    } else if path == IR_PATH {
        "ir"
    } else if path == VXAMP_PATH {
        "vxamp"
    } else {
        let item_type = item_type.to_ascii_lowercase();
        match item_type.as_str() {
            "pnam" => "pnam",
            "ir" => "ir",
            "vxamp" => "vxamp",
            value if value.starts_with("pnam") => "pnam",
            value if value.starts_with("ir") || value.starts_with("wav") => "ir",
            value if value.starts_with("vxamp") => "vxamp",
            _ => "nam",
        }
    }
    .to_string()
}

/// Group every `plist` selector by the capture list it references, in store
/// order, so each list resolves its own selectors without rescanning the store.
fn active_slots_by_list(
    store: &NodeStore,
    kinds: &HashMap<String, String>,
) -> HashMap<String, Vec<usize>> {
    let mut selectors: HashMap<String, Vec<&String>> = HashMap::new();
    for (plist_path, node) in store.iter() {
        if node.node_type() != "plist" {
            continue;
        }
        let Some(list_path) = node.reference() else {
            continue;
        };
        let list_path = normalize_path(list_path);
        if !kinds.contains_key(&list_path) {
            continue;
        }
        selectors.entry(list_path).or_default().push(plist_path);
    }

    let mut active = HashMap::new();
    for (list_path, kind) in kinds {
        let Some(plist_paths) = selectors.get(list_path) else {
            continue;
        };
        let slots = resolve_active_slots(store, list_path, kind, plist_paths);
        if !slots.is_empty() {
            active.insert(list_path.clone(), slots);
        }
    }
    active
}

fn resolve_active_slots(
    store: &NodeStore,
    list_path: &str,
    list_kind: &str,
    plist_paths: &[&String],
) -> Vec<usize> {
    let names = store
        .get(list_path)
        .and_then(|list| list.value())
        .and_then(|value| value.as_array());
    let Some(names) = names else {
        return Vec::new();
    };

    // Primary lane selectors come first, then dual-lane (`nam2`/`ir2`) ones,
    // so the headline `active_slot` stays stable while every live selector is
    // marked. A dual amp/IR chain can use two entries from the same list.
    let mut primary = Vec::new();
    let mut secondary = Vec::new();
    for plist_path in plist_paths {
        let Some(node) = store.get(plist_path.as_str()) else {
            continue;
        };
        if node.node_type() != "plist" || node.reference() != Some(list_path) {
            continue;
        }
        // Empty selectors are not a selected model. In particular, the hidden
        // `pmodel`/`model` field for the other NAM mode is often left empty and
        // would otherwise match the first empty slot.
        let Some(name) = node.value_str().filter(|name| !name.trim().is_empty()) else {
            continue;
        };
        if list_kind != "ir" {
            // A block in NAM mode can keep a stale non-empty value in the
            // hidden pmodel (and vice versa). Only consider the selector that
            // belongs to the block's current model type.
            let model_type = block_model_type(plist_path, store);
            if (model_type == "nam" && list_kind != "nam")
                || (model_type == "pnam" && list_kind != "pnam")
            {
                continue;
            }
        }
        let Some(index) = names.iter().position(|item| item.as_str() == Some(name)) else {
            continue;
        };
        if plist_path.contains("\\nam2\\") || plist_path.contains("\\ir2\\") {
            // A disabled second lane keeps its last model name; it is not part
            // of the live chain, so it must not read as ACTIVE.
            let lane_enabled = store
                .get(&format!("{}\\on_off", path_parent(plist_path)))
                .and_then(|node| node.value_bool())
                .unwrap_or(true);
            if lane_enabled {
                secondary.push(index);
            }
        } else {
            primary.push(index);
        }
    }

    let mut active = Vec::new();
    for index in primary.into_iter().chain(secondary) {
        if !active.contains(&index) {
            active.push(index);
        }
    }
    active
}

fn list_label(path: &str, desc: &str) -> String {
    if !desc.trim().is_empty() {
        return desc.to_string();
    }
    match path {
        NAM_PATH => "Amp models".to_string(),
        NAM_DRIVE_PATH => "Drive models".to_string(),
        PNAM_PATH => "Parametric amp models".to_string(),
        PNAM_DRIVE_PATH => "Parametric drive models".to_string(),
        IR_PATH => "Cabinet IRs".to_string(),
        VXAMP_PATH => "VXAMP models".to_string(),
        _ => path_name(path).replace('_', " ").to_title_case(),
    }
}

trait TitleCase {
    fn to_title_case(&self) -> String;
}

impl TitleCase for String {
    fn to_title_case(&self) -> String {
        self.split_whitespace()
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
}

pub fn capabilities(store: &NodeStore, chain: &ChainView) -> Capabilities {
    let dual_nam = chain
        .blocks
        .iter()
        .any(|block| block.family == "amp" && store.contains(&format!("{}\\nam2", block.path)));
    let dual_ir = chain
        .blocks
        .iter()
        .any(|block| block.family == "cab" && store.contains(&format!("{}\\ir2", block.path)));
    let parametric_nam = store
        .iter()
        .any(|(_, node)| node.item_type().eq_ignore_ascii_case("pnam"));
    Capabilities {
        router: chain.router_present,
        global_eq: store.contains(GLOBAL_EQ_PATH),
        tuner: store.contains(r"root\settings\tuner"),
        dual_nam,
        dual_ir,
        parametric_nam,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use stomp_protocol::node::Node;

    fn put(store: &mut NodeStore, path: &str, value: Value) {
        store.insert(path, Node::new(value.as_object().unwrap().clone()));
    }

    fn model_store() -> NodeStore {
        let mut store = NodeStore::new();
        put(
            &mut store,
            NAM_PATH,
            json!({"type":"list","item_type":"nam","value":["","Amp A","Amp B"],"size":1048576}),
        );
        put(
            &mut store,
            PNAM_PATH,
            json!({"type":"list","item_type":"pnam","value":["","PNAM A","PNAM B"],"size":2097152}),
        );
        put(
            &mut store,
            r"root\app\amp",
            json!({"type":"item","item_type":"block","desc":"Amp"}),
        );
        put(
            &mut store,
            r"root\app\amp\type",
            json!({"type":"enum","value":"NAM","options":["NAM","Parametric NAM"]}),
        );
        put(
            &mut store,
            r"root\app\amp\model",
            json!({"type":"plist","value":"","ref":"root\\nam_amp"}),
        );
        put(
            &mut store,
            r"root\app\amp\pmodel",
            json!({"type":"plist","value":"","ref":"root\\pnam_list"}),
        );
        store
    }

    fn active_slot(store: &NodeStore, path: &str) -> Option<usize> {
        library_lists(store)
            .into_iter()
            .find(|list| list.path == path)
            .and_then(|list| list.active_slot)
    }

    #[test]
    fn master_view_prefers_the_2_5_3_preset_level_path() {
        let mut store = NodeStore::new();
        put(
            &mut store,
            r"root\app\output\vol",
            json!({"type":"float","value":72.0,"min":0.0,"max":100.0}),
        );
        put(
            &mut store,
            r"root\app\output\pst\level",
            json!({"type":"float","value":3.4,"min":-20.0,"max":20.0,"unit":"dB"}),
        );
        put(
            &mut store,
            r"root\app\output\pst\lvl",
            json!({"type":"float","value":-8.0,"min":-12.0,"max":12.0,"unit":"dB"}),
        );

        let master = master_view(&store);
        let level = master.preset_level.expect("preset level");
        assert_eq!(level.id, r"root\app\output\pst\level");
        assert!((level.value - 3.4).abs() < f64::EPSILON);
        assert!((level.min + 20.0).abs() < f64::EPSILON);
        assert!((level.max - 20.0).abs() < f64::EPSILON);
        assert!((level.step - 0.1).abs() < f64::EPSILON);
    }

    #[test]
    fn master_view_reads_the_per_preset_led_colour() {
        let mut store = NodeStore::new();
        put(
            &mut store,
            r"root\app\output\vol",
            json!({"type":"float","value":72.0,"min":0.0,"max":100.0}),
        );
        put(
            &mut store,
            r"root\app\output\pst\color",
            json!({"type":"item","item_type":"color","value":"001cff"}),
        );

        let colour = master_view(&store).preset_color.expect("preset colour");
        assert_eq!(colour.id, r"root\app\output\pst\color");
        assert_eq!(colour.value, "001cff");
    }

    #[test]
    fn master_view_keeps_legacy_preset_level_fallbacks() {
        let mut store = NodeStore::new();
        put(
            &mut store,
            r"root\app\output\vol",
            json!({"type":"float","value":72.0,"min":0.0,"max":100.0}),
        );
        put(
            &mut store,
            r"root\app\output\pst\lvl",
            json!({"type":"float","value":-8.0,"min":-12.0,"max":12.0,"unit":"dB"}),
        );
        let level = master_view(&store).preset_level.expect("legacy level");
        assert_eq!(level.id, r"root\app\output\pst\lvl");
    }

    #[test]
    fn input_view_reads_gain_ranges_and_read_only_connections() {
        let mut store = NodeStore::new();
        put(
            &mut store,
            INPUT_GAIN_1_PATH,
            json!({"type":"float","value":-3.5,"min":-15.0,"max":15.0,"unit":"dB"}),
        );
        put(
            &mut store,
            INPUT_GAIN_2_PATH,
            json!({"type":"float","value":6.0,"min":-15.0,"max":15.0,"unit":"dB"}),
        );
        put(
            &mut store,
            INPUT_CONNECTED_1_PATH,
            json!({"type":"enum","value":"YES","options":["NO","YES"]}),
        );
        put(
            &mut store,
            INPUT_CONNECTED_2_PATH,
            json!({"type":"enum","value":"NO","options":["NO","YES"]}),
        );

        let input = input_view(&store);
        assert!(input.available());
        let gain1 = input.gain1.expect("gain1");
        assert!((gain1.value + 3.5).abs() < f64::EPSILON);
        assert!((gain1.min + 15.0).abs() < f64::EPSILON);
        assert!((gain1.max - 15.0).abs() < f64::EPSILON);
        assert!((gain1.step - 0.1).abs() < f64::EPSILON);
        assert_eq!(input.connected1, Some(true));
        assert_eq!(input.connected2, Some(false));
    }

    #[test]
    fn active_slot_ignores_empty_and_hidden_model_selectors() {
        let mut store = model_store();
        assert_eq!(active_slot(&store, NAM_PATH), None);
        assert_eq!(active_slot(&store, PNAM_PATH), None);

        store.set_value(r"root\app\amp\model", json!("Amp B"));
        assert_eq!(active_slot(&store, NAM_PATH), Some(2));
        assert_eq!(active_slot(&store, PNAM_PATH), None);

        store.set_value(r"root\app\amp\type", json!("Parametric NAM"));
        store.set_value(r"root\app\amp\pmodel", json!("PNAM A"));
        assert_eq!(active_slot(&store, NAM_PATH), None);
        assert_eq!(active_slot(&store, PNAM_PATH), Some(1));
    }

    #[test]
    fn library_lists_marks_every_live_selector_active() {
        let mut store = model_store();
        store.set_value(r"root\app\amp\model", json!("Amp B"));
        put(
            &mut store,
            r"root\app\amp\nam2",
            json!({"type":"item","item_type":"block","desc":"Amp 2"}),
        );
        put(
            &mut store,
            r"root\app\amp\nam2\model",
            json!({"type":"plist","value":"Amp A","ref":"root\\nam_amp"}),
        );

        let lists = library_lists(&store);
        let nam = lists
            .iter()
            .find(|list| list.path == NAM_PATH)
            .expect("NAM list");
        assert_eq!(
            nam.active_slot,
            Some(2),
            "the primary lane stays the headline active slot"
        );
        assert!(nam.slots[2].active, "primary lane model is live");
        assert!(nam.slots[1].active, "second lane model is also live");
        assert!(!nam.slots[0].active);
    }

    #[test]
    fn library_lists_ignores_a_disabled_second_lane() {
        let mut store = model_store();
        store.set_value(r"root\app\amp\model", json!("Amp B"));
        put(
            &mut store,
            r"root\app\amp\nam2",
            json!({"type":"item","item_type":"block","desc":"Amp 2"}),
        );
        put(
            &mut store,
            r"root\app\amp\nam2\on_off",
            json!({"type":"bool","value":false}),
        );
        put(
            &mut store,
            r"root\app\amp\nam2\model",
            json!({"type":"plist","value":"Amp A","ref":"root\\nam_amp"}),
        );

        let lists = library_lists(&store);
        let nam = lists
            .iter()
            .find(|list| list.path == NAM_PATH)
            .expect("NAM list");
        assert_eq!(nam.active_slot, Some(2));
        assert!(
            !nam.slots[1].active,
            "a disabled second lane is not in the live chain"
        );
    }

    #[test]
    fn library_lists_maps_vxamp_entries_and_active_selector() {
        let mut store = NodeStore::new();
        put(
            &mut store,
            VXAMP_PATH,
            json!({
                "type":"list",
                "item_type":"vxamp",
                "value":["Legacy A",""],
                "size":VXAMP_SLOT_SIZE
            }),
        );
        put(
            &mut store,
            r"root\app\vxamp",
            json!({"type":"item","item_type":"block","desc":"VxAmp"}),
        );
        put(
            &mut store,
            r"root\app\vxamp\model",
            json!({"type":"plist","value":"Legacy A","ref":"root\\vxamp_list","desc":"Model"}),
        );

        let lists = library_lists(&store);
        let vxamp = lists
            .iter()
            .find(|list| list.path == VXAMP_PATH)
            .expect("VXAMP list");
        assert_eq!(vxamp.kind, "vxamp");
        assert_eq!(vxamp.slot_size, VXAMP_SLOT_SIZE);
        assert_eq!(vxamp.active_slot, Some(0));
        assert_eq!(vxamp.slots[0].name, "Legacy A");
        assert!(vxamp.slots[0].used);
    }
}
