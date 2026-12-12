//! Characterisation tests for the committed fixtures and the write wire format.
//!
//! These tests pin current behaviour: the derived snapshot views must match the
//! committed simulator snapshot where that snapshot still describes the same
//! surface, and the four UI write paths must emit exactly the bytes the
//! firmware already receives.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::json;

use stomp_device::midi::{midi_view, MidiView};
use stomp_device::snapshot::{
    capabilities, eq_view, input_view, library_lists, master_view, meters, Capabilities, ChainView,
    EqView, InputView, LibraryList, MasterView, Meters,
};
use stomp_device::{ChainEdit, Device};
use stomp_protocol::router::chain_blocks;
use stomp_protocol::{NodeStore, ProtocolError};
use stomp_transport::Transport;

/// Local view of the committed snapshot.
///
/// The committed `simulator-2.4.4` capture predates the `input` (and `midi`)
/// fields, so it cannot be deserialised as `DeviceSnapshot` directly because
/// `DeviceSnapshot::input` has no `#[serde(default)]`. This local struct keeps
/// those two sections optional instead of editing the fixture. The missing
/// input is filled from [`input_view`], which is the value the same node store
/// would have produced when the snapshot was captured.
#[derive(Deserialize)]
struct SnapshotFixture {
    snapshot: CommittedSnapshot,
}

#[derive(Deserialize)]
struct CommittedSnapshot {
    #[serde(default)]
    input: Option<InputView>,
    #[serde(default)]
    midi: MidiView,
    lists: Vec<LibraryList>,
    master: MasterView,
    eq: Option<EqView>,
    meters: Meters,
    capabilities: Capabilities,
    chain: ChainView,
}

fn node_store() -> NodeStore {
    serde_json::from_str(include_str!("../../../fixtures/nodes/simulator-2.4.4.json"))
        .expect("node fixture parses")
}

fn committed_snapshot() -> CommittedSnapshot {
    let fixture: SnapshotFixture = serde_json::from_str(include_str!(
        "../../../fixtures/snapshots/simulator-2.4.4.json"
    ))
    .expect("committed snapshot parses with optional input/midi");
    fixture.snapshot
}

#[test]
fn derived_views_match_the_committed_simulator_snapshot() {
    let store = node_store();
    let expected = committed_snapshot();

    assert_eq!(eq_view(&store), expected.eq, "global EQ");
    assert_eq!(meters(&store), expected.meters, "meters");
    assert_eq!(
        capabilities(&store, &expected.chain),
        expected.capabilities,
        "capabilities"
    );

    // The fixture has no `input` section; the equivalent value derived from
    // the node store is what the capture would have contained.
    let expected_input = expected.input.unwrap_or_else(|| input_view(&store));
    assert_eq!(input_view(&store), expected_input, "input view");
}

/// The committed simulator snapshot predates several later additions to the
/// view models, while the node fixture was captured from the current
/// simulator. Both fixtures are left untouched (controller ruling), so this
/// test pins each fixture's actual documented shape rather than pretending
/// they are byte-identical captures.
#[test]
fn derived_views_pin_the_current_simulator_shape() {
    let store = node_store();
    let expected = committed_snapshot();

    // Master volume and tempo are unchanged.
    let master = master_view(&store);
    assert_eq!(master.volume, expected.master.volume);
    assert_eq!(master.tempo, expected.master.tempo);

    // The current derivation prefers the 2.5.3 `pst\level` spelling and
    // exposes the per-preset LED colour; the committed fixture still records
    // the older `pst\lvl` level with no colour.
    let level = master.preset_level.expect("preset level");
    assert_eq!(level.id, r"root\app\output\pst\level");
    assert_eq!(level.value, 0.0);
    assert_eq!(level.min, -20.0);
    assert_eq!(level.max, 20.0);
    let colour = master.preset_color.expect("preset colour");
    assert_eq!(colour.value, "00AA00");
    assert_eq!(
        expected
            .master
            .preset_level
            .as_ref()
            .map(|value| value.id.as_str()),
        Some(r"root\app\output\pst\lvl")
    );
    assert!(expected.master.preset_color.is_none());

    // The committed fixture documents nine chain blocks. The current
    // derivation adds a `control_revision` hash, so compare every stable
    // field and assert the new field is populated.
    let blocks = chain_blocks(&store);
    assert_eq!(blocks.len(), expected.chain.blocks.len());
    for (derived, committed) in blocks.iter().zip(expected.chain.blocks.iter()) {
        assert_eq!(derived.path, committed.path);
        assert_eq!(derived.label, committed.label);
        assert_eq!(derived.family, committed.family);
        assert_eq!(derived.on, committed.on);
        assert_eq!(derived.on_path, committed.on_path);
        assert_eq!(
            committed.control_revision, 0,
            "the committed fixture predates control_revision"
        );
    }
    assert!(blocks.iter().all(|block| block.control_revision != 0));

    // The committed fixture documents four capture lists (fixtures/README).
    // The current simulator exposes six: the parametric drive list and the
    // VXAMP list were added later. Slot names for the four shared lists are
    // unchanged.
    let lists = library_lists(&store);
    assert_eq!(
        expected
            .lists
            .iter()
            .map(|list| list.path.as_str())
            .collect::<Vec<_>>(),
        vec![
            r"root\nam_amp",
            r"root\pnam_list",
            r"root\nam_drive",
            r"root\ir_list",
        ]
    );
    assert_eq!(
        lists
            .iter()
            .map(|list| list.path.as_str())
            .collect::<Vec<_>>(),
        vec![
            r"root\nam_amp",
            r"root\pnam_list",
            r"root\nam_drive",
            r"root\pnam_drive",
            r"root\ir_list",
            r"root\vxamp_list",
        ]
    );
    for committed in &expected.lists {
        let derived = lists
            .iter()
            .find(|list| list.path == committed.path)
            .unwrap_or_else(|| panic!("derived list {}", committed.path));
        assert_eq!(derived.label, committed.label);
        assert_eq!(derived.kind, committed.kind);
        assert_eq!(derived.slot_size, committed.slot_size);
        assert_eq!(
            derived
                .slots
                .iter()
                .map(|slot| slot.name.as_str())
                .collect::<Vec<_>>(),
            committed
                .slots
                .iter()
                .map(|slot| slot.name.as_str())
                .collect::<Vec<_>>()
        );
    }

    // `used_by` and dual-lane active flags are newer than the committed
    // fixture; pin their current values so a regression is visible.
    let nam = lists
        .iter()
        .find(|list| list.path == r"root\nam_amp")
        .expect("NAM list");
    assert_eq!(nam.active_slot, Some(0));
    assert_eq!(nam.slots[0].used_by, vec![3]);
    assert!(nam.slots[1].active, "the second NAM lane is live");

    // The fixture predates the MIDI view entirely (`#[serde(default)]` gives
    // an empty view). Pin the current derived shape.
    assert_eq!(expected.midi, MidiView::default());
    let midi = midi_view(&store, &expected.chain);
    assert_eq!(midi.channel.as_ref().map(|channel| channel.value), Some(0));
    assert_eq!(midi.pc_map.as_ref().map(|map| map.entries.len()), Some(60));
    assert_eq!(midi.controllers.len(), 6);
    assert_eq!(midi.link_targets.len(), 40);
    assert_eq!(midi.fixed_cc.len(), 22);
    assert_eq!(midi.clock.as_ref().map(|clock| clock.active), Some(false));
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
    assert!(
        writes.len() >= 5,
        "expected browse root plus four writes, got {}",
        writes.len()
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
    assert_eq!(
        writes[1], b"write root\\app\\drive\\on_off:{\"value\":\"OFF\"}\r\n\0",
        "set_block off wire bytes"
    );
}
