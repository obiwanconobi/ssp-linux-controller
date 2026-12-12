//! Microbenchmarks for `NodeStore` lookups and delta application.
//!
//! The store is the committed 294-node simulator fixture. Mutating benches use
//! `iter_batched` so the store clone or pair rebuild is not part of the sample;
//! only the operation under test is timed.
//! Run with `cargo bench -p stomp-protocol --bench nodes`.

use criterion::{black_box, criterion_group, criterion_main, BatchSize, Criterion};
use serde_json::Value;
use stomp_protocol::NodeStore;

const LOOKUP_PATH: &str = r"root\app\router";

fn fixture_store() -> NodeStore {
    serde_json::from_str(include_str!("../../../fixtures/nodes/simulator-2.4.4.json"))
        .expect("node fixture parses")
}

/// The `browse`-shaped `(path, json)` pairs `replace_from_pairs` consumes.
fn browse_pairs(store: &NodeStore) -> Vec<(String, Value)> {
    store
        .iter()
        .map(|(path, node)| (path.clone(), Value::Object(node.raw().clone())))
        .collect()
}

fn benches(c: &mut Criterion) {
    let store = fixture_store();
    assert_eq!(store.len(), 294, "fixture node count changed");

    let identical = store
        .get(LOOKUP_PATH)
        .expect("fixture has a router node")
        .raw()
        .clone();
    let mut changed = identical.clone();
    // The router node's `value` is one outer array holding the router's slot
    // cells, so the inner list is what has to rotate; rotating the outer array
    // (length 1) is a no-op.
    let slots = changed
        .get_mut("value")
        .and_then(Value::as_array_mut)
        .and_then(|outer| outer.first_mut())
        .and_then(Value::as_array_mut)
        .expect("fixture router value is a list of slot lists");
    slots.rotate_left(1);
    assert_ne!(
        changed, identical,
        "merge_changed needs a different field map"
    );

    let pairs = browse_pairs(&store);

    c.bench_function("node_get", |b| b.iter(|| store.get(black_box(LOOKUP_PATH))));

    // Both merge benches use the same lifecycle — a cloned store per iteration,
    // with the clone excluded by `iter_batched` — so the two numbers differ only
    // in whether the merged router fields are identical or changed.
    c.bench_function("merge_identical", |b| {
        b.iter_batched(
            || store.clone(),
            |mut state| {
                state.merge(black_box(LOOKUP_PATH), black_box(&identical));
                state
            },
            BatchSize::SmallInput,
        )
    });

    c.bench_function("merge_changed", |b| {
        b.iter_batched(
            || store.clone(),
            |mut state| {
                state.merge(black_box(LOOKUP_PATH), black_box(&changed));
                state
            },
            BatchSize::SmallInput,
        )
    });

    c.bench_function("replace_294", |b| {
        b.iter_batched(
            || pairs.clone(),
            |pairs| {
                let mut state = NodeStore::new();
                state
                    .replace_from_pairs(black_box(pairs))
                    .expect("browse rows are objects");
                black_box(state)
            },
            BatchSize::SmallInput,
        )
    });
}

criterion_group!(nodes, benches);
criterion_main!(nodes);
