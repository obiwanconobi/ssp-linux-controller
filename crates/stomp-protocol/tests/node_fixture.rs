use stomp_protocol::NodeStore;

#[test]
fn simulator_node_fixture_round_trips() {
    let text = include_str!("../../../fixtures/nodes/simulator-2.4.4.json");
    let store: NodeStore = serde_json::from_str(text).expect("fixture parses");
    assert!(
        store.len() >= 250,
        "expected >= 250 nodes, got {}",
        store.len()
    );
    assert!(store.get(r"root").is_some());
    assert!(store.get(r"root\app\router").is_some());
    let again: NodeStore = serde_json::from_str(&serde_json::to_string(&store).unwrap()).unwrap();
    assert_eq!(store, again);
}
