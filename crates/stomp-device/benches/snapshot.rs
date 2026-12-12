//! Microbenchmarks for the derived snapshot views the UI consumes.
//!
//! The inputs are the committed simulator fixtures, so the numbers are stable
//! and comparable across commits: 294 nodes and one full 2.4.4 snapshot.
//! Run with `cargo bench -p stomp-device --bench snapshot`.

use criterion::{black_box, criterion_group, criterion_main, Criterion};
use stomp_device::midi::midi_view;
use stomp_device::snapshot::{capabilities, library_lists, DeviceSnapshot};
use stomp_protocol::NodeStore;

fn fixture_store() -> NodeStore {
    serde_json::from_str(include_str!("../../../fixtures/nodes/simulator-2.4.4.json"))
        .expect("node fixture parses")
}

fn fixture_snapshot() -> DeviceSnapshot {
    #[derive(serde::Deserialize)]
    struct Fixture {
        snapshot: DeviceSnapshot,
    }
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../fixtures/snapshots/simulator-2.4.4.json"
    ))
    .expect("snapshot fixture parses");
    fixture.snapshot
}

fn benches(c: &mut Criterion) {
    let store = fixture_store();
    let snapshot = fixture_snapshot();
    let chain = &snapshot.chain;

    c.bench_function("library_lists", |b| {
        b.iter(|| library_lists(black_box(&store)))
    });
    c.bench_function("midi_view", |b| {
        b.iter(|| midi_view(black_box(&store), black_box(chain)))
    });
    c.bench_function("capabilities", |b| {
        b.iter(|| capabilities(black_box(&store), black_box(chain)))
    });
    c.bench_function("serialize_snapshot", |b| {
        b.iter(|| serde_json::to_string(black_box(&snapshot)).expect("snapshot serialises"))
    });
}

criterion_group!(snapshot, benches);
criterion_main!(snapshot);
