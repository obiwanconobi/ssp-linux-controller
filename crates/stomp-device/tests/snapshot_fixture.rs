//! Characterisation tests for the committed fixtures and the write wire format.
//!
//! These tests pin current behaviour: the derived snapshot views must match the
//! committed simulator snapshot, and the four UI write paths must emit exactly
//! the bytes the firmware already receives.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::json;

use stomp_device::midi::midi_view;
use stomp_device::snapshot::{
    capabilities, eq_view, input_view, library_lists, master_view, meters, DeviceSnapshot,
};
use stomp_device::{ChainEdit, Device};
use stomp_protocol::router::chain_blocks;
use stomp_protocol::{Node, NodeStore, ProtocolError, IR_PATH, NAM_PATH};
use stomp_transport::Transport;

#[derive(Deserialize)]
struct SnapshotFixture {
    snapshot: DeviceSnapshot,
}

fn node_store() -> NodeStore {
    serde_json::from_str(include_str!("../../../fixtures/nodes/simulator-2.4.4.json"))
        .expect("node fixture parses")
}

#[test]
fn derived_views_match_the_committed_simulator_snapshot() {
    let store = node_store();
    let expected: SnapshotFixture = serde_json::from_str(include_str!(
        "../../../fixtures/snapshots/simulator-2.4.4.json"
    ))
    .expect("committed snapshot parses");
    let expected = expected.snapshot;

    assert_eq!(library_lists(&store), expected.lists, "capture lists");
    assert_eq!(master_view(&store), expected.master, "master view");
    assert_eq!(input_view(&store), expected.input, "input view");
    assert_eq!(eq_view(&store), expected.eq, "global EQ");
    assert_eq!(meters(&store), expected.meters, "meters");
    assert_eq!(
        midi_view(&store, &expected.chain),
        expected.midi,
        "MIDI view"
    );
    assert_eq!(
        capabilities(&store, &expected.chain),
        expected.capabilities,
        "capabilities"
    );
    assert_eq!(chain_blocks(&store), expected.chain.blocks, "chain blocks");
}

/// Two capture lists that both contain a capture named `Shared`, with presets
/// referencing that name under each list. `used_by` must stay keyed by
/// `(list_path, capture)`, not by capture name alone.
fn library_store() -> NodeStore {
    let mut store = NodeStore::new();
    let mut put = |path: &str, value: serde_json::Value| {
        store.insert(path, Node::new(value.as_object().unwrap().clone()));
    };
    put(
        NAM_PATH,
        json!({"type":"list","item_type":"nam","value":["Shared","Amp B"],"size":1048576}),
    );
    put(
        IR_PATH,
        json!({"type":"list","item_type":"ir","value":["Shared","Cab B"],"size":4096}),
    );
    put(
        r"root\app\amp\type",
        json!({"type":"enum","value":"NAM","options":["NAM","Parametric NAM"]}),
    );
    // Preset A selects the shared amp capture and the other cab; preset B does
    // the reverse, so each list's `used_by` points at a different preset index.
    put(
        r"root\presets",
        json!({
            "type":"list",
            "item_type":"pst_pst",
            "value":["Preset A","Preset B"],
            "used":{
                "root\\app\\amp\\model":["Shared","Amp B"],
                "root\\app\\ir\\ir":["Cab B","Shared"]
            },
            "size":32768
        }),
    );
    put(
        r"root\app\preset",
        json!({"type":"plist","value":"Preset A","ref":"root\\presets"}),
    );
    // Both selectors point at the capture named `Shared`; only those slots are
    // live.
    put(
        r"root\app\amp\model",
        json!({"type":"plist","value":"Shared","ref":r"root\nam_amp"}),
    );
    put(
        r"root\app\ir\ir",
        json!({"type":"plist","value":"Shared","ref":r"root\ir_list"}),
    );
    store
}

#[test]
fn library_lists_keys_used_by_per_capture_list_and_marks_only_selected_slots() {
    let lists = library_lists(&library_store());

    let nam = lists
        .iter()
        .find(|list| list.path == NAM_PATH)
        .expect("NAM list");
    assert_eq!(nam.active_slot, Some(0));
    assert_eq!(
        nam.slots,
        vec![
            stomp_device::LibrarySlot {
                index: 0,
                name: "Shared".to_string(),
                used: true,
                active: true,
                used_by: vec![0],
            },
            stomp_device::LibrarySlot {
                index: 1,
                name: "Amp B".to_string(),
                used: true,
                active: false,
                used_by: vec![1],
            },
        ]
    );

    let ir = lists
        .iter()
        .find(|list| list.path == IR_PATH)
        .expect("IR list");
    assert_eq!(ir.active_slot, Some(0));
    assert_eq!(
        ir.slots,
        vec![
            stomp_device::LibrarySlot {
                index: 0,
                name: "Shared".to_string(),
                used: true,
                active: true,
                used_by: vec![1],
            },
            stomp_device::LibrarySlot {
                index: 1,
                name: "Cab B".to_string(),
                used: true,
                active: false,
                used_by: vec![0],
            },
        ]
    );
}

// ---- write-byte characterisation -------------------------------------------
//
// All four UI write commands go through `Device`'s request path, which appends
// `\r\n\0` to the command built by `stomp_protocol::command`. The expected
// bytes below mirror the inline command tests in `command.rs`, which remain the
// source of truth: compact JSON, one space after the verb, `value` before any
// other field. Later phases must not change this wire format.

/// A transport that records every write and answers enough commands to let
/// `Device` populate its node cache from `browse root`.
struct RecordingTransport {
    writes: Arc<Mutex<Vec<Vec<u8>>>>,
    pending: Vec<u8>,
}

impl RecordingTransport {
    fn new(writes: Arc<Mutex<Vec<Vec<u8>>>>) -> Self {
        Self {
            writes,
            pending: Vec::new(),
        }
    }

    fn reply(command: &[u8]) -> Option<String> {
        let text = String::from_utf8_lossy(command)
            .trim_end_matches('\0')
            .trim_end_matches(['\r', '\n'])
            .to_string();
        if text == "browse root" {
            // Ten typed nodes are enough for `browse_root` to replace the
            // cache. The router has one row so `edit_chain` has a matrix to
            // clear; the output volume backs `set_master`.
            return Some(
                [
                    r#"root:{"type":"item"}"#,
                    r#"root\app\output\vol:{"type":"float","value":50.0,"min":0.0,"max":100.0}"#,
                    r#"root\app\router:{"type":"router","value":[["root\\app\\gate","s","root\\app\\drive"]]}"#,
                    r#"root\app\gate:{"type":"item","item_type":"block","desc":"Gate"}"#,
                    r#"root\app\drive:{"type":"item","item_type":"block","desc":"Drive"}"#,
                    r#"root\app\comp:{"type":"item","item_type":"block","desc":"Compressor"}"#,
                    r#"root\app\delay:{"type":"item","item_type":"block","desc":"Delay"}"#,
                    r#"root\app\reverb:{"type":"item","item_type":"block","desc":"Reverb"}"#,
                    r#"root\app\amp:{"type":"item","item_type":"block","desc":"Amp"}"#,
                    r#"root\app\eq:{"type":"item","item_type":"block","desc":"EQ"}"#,
                ]
                .join("\r\n"),
            );
        }
        if text.starts_with("write ") {
            // Echo the written object back for the path so the request matcher
            // sees its acknowledgement.
            let body = text.trim_start_matches("write ");
            let (path, payload) = body.split_once(':')?;
            return Some(format!("{path}:{payload}"));
        }
        if text == r"read root\sys\_name" {
            return Some(r#"root\sys\_name:{"value":"StompStation PRO"}"#.to_string());
        }
        if text == "read root" {
            return Some(r#"root:{"type":"item"}"#.to_string());
        }
        None
    }
}

impl Transport for RecordingTransport {
    fn description(&self) -> String {
        "recording test transport".to_string()
    }

    fn open(&mut self) -> Result<(), ProtocolError> {
        Ok(())
    }

    fn close(&mut self) {}

    fn write_all(&mut self, bytes: &[u8]) -> Result<(), ProtocolError> {
        self.writes.lock().unwrap().push(bytes.to_vec());
        if let Some(reply) = Self::reply(bytes) {
            self.pending.extend_from_slice(reply.as_bytes());
            self.pending.push(0);
        }
        Ok(())
    }

    fn read(&mut self, buffer: &mut [u8], _timeout: Duration) -> Result<usize, ProtocolError> {
        let count = buffer.len().min(self.pending.len());
        buffer[..count].copy_from_slice(&self.pending[..count]);
        self.pending.drain(..count);
        Ok(count)
    }
}

fn recording_device() -> (Device, Arc<Mutex<Vec<Vec<u8>>>>) {
    let writes = Arc::new(Mutex::new(Vec::new()));
    let mut device = Device::new(RecordingTransport::new(Arc::clone(&writes)));
    device
        .browse_root()
        .expect("browse root populates the cache");
    (device, writes)
}

#[test]
fn ui_writes_emit_the_existing_wire_bytes() {
    let (mut device, writes) = recording_device();

    // set_control -> ActorCommand::SetValue -> Device::set_value.
    device
        .set_value(r"root\app\drive\gain", json!(6.5))
        .expect("set control");
    // set_block -> Device::set_block.
    device
        .set_block(r"root\app\drive", true)
        .expect("set block");
    // set_master -> Device::set_master (resolves the control from the cache).
    device.set_master("volume", 72.0).expect("set master");
    // edit_chain -> Device::edit_chain; Clear empties every movable cell but
    // preserves the link cell, so the router becomes [["","s",""]].
    device.edit_chain(ChainEdit::Clear).expect("edit chain");

    let writes = writes.lock().unwrap();
    assert_eq!(
        writes.len(),
        5,
        "expected browse root plus exactly four writes"
    );
    assert_eq!(writes[0], b"browse root\r\n\0");
    assert_eq!(
        writes[1], b"write root\\app\\drive\\gain:{\"value\":6.5}\r\n\0",
        "set_control wire bytes"
    );
    assert_eq!(
        writes[2], b"write root\\app\\drive\\on_off:{\"value\":\"ON\"}\r\n\0",
        "set_block wire bytes"
    );
    assert_eq!(
        writes[3], b"write root\\app\\output\\vol:{\"value\":72.0}\r\n\0",
        "set_master wire bytes"
    );
    assert_eq!(
        writes[4], b"write root\\app\\router:{\"value\":[[\"\",\"s\",\"\"]]}\r\n\0",
        "edit_chain wire bytes"
    );
}

#[test]
fn set_block_writes_off_as_the_same_command_with_off() {
    let (mut device, writes) = recording_device();
    device
        .set_block(r"root\app\drive", false)
        .expect("set block off");

    let writes = writes.lock().unwrap();
    assert_eq!(writes.len(), 2, "expected browse root plus one write");
    assert_eq!(
        writes[1], b"write root\\app\\drive\\on_off:{\"value\":\"OFF\"}\r\n\0",
        "set_block off wire bytes"
    );
}

// ---- device state characterisation -----------------------------------------
//
// The committed simulator node fixture can be replayed through `browse_root`,
// so these tests exercise the real `Device` state builder without a live
// pedal. The Plan 2 actor emission tests (meter-only poll vs full snapshot)
// remain Task 3's first step; this pins the device-level invariant they build
// on: a meter-only merge reaches `snapshot.meters` and changes nothing else,
// while a board change bumps the revision monotonically.

/// Replays the committed node fixture for `browse root`, a caller-supplied
/// frame for `read root`, and echoes writes so `Device` can complete them.
struct FixtureTransport {
    browse_reply: Vec<u8>,
    read_reply: Vec<u8>,
    pending: VecDeque<u8>,
}

impl FixtureTransport {
    fn new(browse_reply: Vec<u8>, read_reply: Vec<u8>) -> Self {
        Self {
            browse_reply,
            read_reply,
            pending: VecDeque::new(),
        }
    }

    fn enqueue(&mut self, reply: &[u8]) {
        self.pending.extend(reply.iter().copied());
        self.pending.push_back(0);
    }

    fn command_text(bytes: &[u8]) -> String {
        String::from_utf8_lossy(bytes)
            .trim_end_matches('\0')
            .trim_end_matches(['\r', '\n'])
            .to_string()
    }
}

impl Transport for FixtureTransport {
    fn description(&self) -> String {
        "fixture transport".to_string()
    }

    fn open(&mut self) -> Result<(), ProtocolError> {
        Ok(())
    }

    fn close(&mut self) {}

    fn write_all(&mut self, bytes: &[u8]) -> Result<(), ProtocolError> {
        let text = Self::command_text(bytes);
        if text == "browse root" {
            self.enqueue(&self.browse_reply.clone());
        } else if text == "read root" {
            self.enqueue(&self.read_reply.clone());
        } else if let Some(body) = text.strip_prefix("write ") {
            // Echo the written object for its path, matching what the device
            // returns so `request_protected` sees its acknowledgement.
            self.enqueue(body.as_bytes());
        }
        Ok(())
    }

    fn read(&mut self, buffer: &mut [u8], _timeout: Duration) -> Result<usize, ProtocolError> {
        let count = buffer.len().min(self.pending.len());
        for slot in buffer.iter_mut().take(count) {
            *slot = self.pending.pop_front().unwrap_or(0);
        }
        Ok(count)
    }
}

fn fixture_browse_reply() -> Vec<u8> {
    node_store()
        .iter()
        .map(|(path, node)| {
            format!(
                "{path}:{}\r\n",
                serde_json::to_string(node).expect("fixture node serialises")
            )
        })
        .collect::<String>()
        .into_bytes()
}

fn meter_only_reply() -> Vec<u8> {
    [
        r#"root\sys\_meters\_in0:{"value":-33.0}"#,
        r#"root\sys\_meters\_in1:{"value":-34.0}"#,
        r#"root\sys\_meters\_out0:{"value":-35.0}"#,
        r#"root\sys\_meters\_out1:{"value":-36.0}"#,
    ]
    .join("\r\n")
    .into_bytes()
}

#[test]
fn device_state_changes_only_meters_for_meter_only_merges_and_tracks_board_changes() {
    let mut device = Device::new(FixtureTransport::new(
        fixture_browse_reply(),
        meter_only_reply(),
    ));
    assert!(device.browse_root().expect("browse root") >= 250);

    let baseline = device.state();
    assert_eq!(
        baseline,
        device.state(),
        "state() must be deterministic for an unchanged store"
    );

    let revision = device.revision();
    let after_meters = {
        device.read_root().expect("meter-only read root");
        device.state()
    };
    assert_eq!(
        device.revision(),
        revision,
        "a read-only meter merge must not bump the device revision"
    );
    assert_ne!(
        after_meters.meters, baseline.meters,
        "the meter-only merge must reach snapshot.meters"
    );
    let mut without_meters = after_meters.clone();
    without_meters.meters = baseline.meters.clone();
    assert_eq!(
        without_meters, baseline,
        "a meter-only merge must change nothing except meters"
    );

    let volume = baseline
        .master
        .volume
        .clone()
        .expect("simulator fixture has a master volume");
    let changed = volume.value + 1.0;
    device
        .set_value(&volume.id, json!(changed))
        .expect("board write");
    let after_board = device.state();
    assert!(
        device.revision() > revision,
        "a board change must bump the revision"
    );
    assert_eq!(after_board.revision, device.revision());
    assert_eq!(
        after_board.master.volume.as_ref().map(|value| value.value),
        Some(changed),
        "the board change must reach the snapshot"
    );
    let mut unrelated = after_board.clone();
    unrelated.master = baseline.master.clone();
    unrelated.meters = baseline.meters.clone();
    unrelated.revision = baseline.revision;
    assert_eq!(
        unrelated, baseline,
        "a board write must change nothing except the written board slice"
    );

    device
        .set_value(&volume.id, json!(changed + 1.0))
        .expect("second board write");
    assert!(
        device.revision() > after_board.revision,
        "the revision must increase monotonically across board changes"
    );
}
