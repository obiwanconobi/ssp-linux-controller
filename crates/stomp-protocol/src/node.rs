//! Node store. Raw device fields are preserved so an unknown firmware addition
//! can never break the tree.

use std::collections::BTreeSet;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{ProtocolError, Result};
use crate::normalize_path;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(transparent)]
pub struct Node(pub Map<String, Value>);

impl Node {
    pub fn new(fields: Map<String, Value>) -> Self {
        Self(fields)
    }

    pub fn raw(&self) -> &Map<String, Value> {
        &self.0
    }

    pub fn node_type(&self) -> &str {
        self.str_field("type")
    }

    pub fn item_type(&self) -> &str {
        self.str_field("item_type")
    }

    pub fn desc(&self) -> &str {
        self.str_field("desc")
    }

    pub fn style(&self) -> &str {
        self.str_field("style")
    }

    pub fn unit(&self) -> &str {
        self.str_field("unit")
    }

    pub fn dec(&self) -> Option<i64> {
        self.0.get("dec").and_then(Value::as_i64)
    }

    pub fn size(&self) -> Option<u64> {
        self.0.get("size").and_then(Value::as_u64)
    }

    pub fn chunk(&self) -> Option<u64> {
        self.0.get("chunk").and_then(Value::as_u64)
    }

    pub fn value(&self) -> Option<&Value> {
        self.0.get("value")
    }

    pub fn value_str(&self) -> Option<&str> {
        self.value().and_then(Value::as_str)
    }

    pub fn value_f64(&self) -> Option<f64> {
        self.value().and_then(as_f64)
    }

    pub fn value_bool(&self) -> Option<bool> {
        match self.value()? {
            Value::Bool(value) => Some(*value),
            Value::String(value) => match value.to_ascii_lowercase().as_str() {
                "on" | "true" | "yes" | "1" => Some(true),
                "off" | "false" | "no" | "0" => Some(false),
                _ => None,
            },
            Value::Number(number) => number.as_f64().map(|value| value != 0.0),
            _ => None,
        }
    }

    pub fn options(&self) -> Vec<String> {
        self.0
            .get("options")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .map(|item| match item {
                        Value::String(text) => text.clone(),
                        other => other.to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn reference(&self) -> Option<&str> {
        self.0.get("ref").and_then(Value::as_str)
    }

    pub fn min(&self) -> Option<f64> {
        self.0.get("min").and_then(as_f64)
    }

    pub fn max(&self) -> Option<f64> {
        self.0.get("max").and_then(as_f64)
    }

    fn str_field(&self, name: &str) -> &str {
        self.0.get(name).and_then(Value::as_str).unwrap_or("")
    }
}

fn as_f64(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str().and_then(|text| text.parse().ok()))
}

/// Ordered node cache keyed by firmware path.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct NodeStore {
    nodes: IndexMap<String, Node>,
    /// Monotonic count of stored-value changes made since construction.
    #[serde(skip)]
    revision: u64,
    /// Paths whose stored value changed since the last `take_changed`.
    #[serde(skip)]
    changed: BTreeSet<String>,
}

impl NodeStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn from_nodes(nodes: IndexMap<String, Node>) -> Self {
        Self {
            nodes,
            revision: 0,
            changed: BTreeSet::new(),
        }
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    /// Return the changed paths in sorted order and clear the set.
    pub fn take_changed(&mut self) -> Vec<String> {
        std::mem::take(&mut self.changed).into_iter().collect()
    }

    fn record_change(&mut self, path: String) {
        self.revision += 1;
        self.changed.insert(path);
    }

    pub fn insert(&mut self, path: impl Into<String>, node: Node) {
        let path = normalize_path(&path.into());
        let changed = self.nodes.get(&path) != Some(&node);
        self.nodes.insert(path.clone(), node);
        if changed {
            self.record_change(path);
        }
    }

    pub fn remove(&mut self, path: &str) -> Option<Node> {
        let path = normalize_path(path);
        let removed = self.nodes.shift_remove(&path);
        if removed.is_some() {
            self.record_change(path);
        }
        removed
    }

    pub fn get(&self, path: &str) -> Option<&Node> {
        self.nodes.get(&normalize_path(path))
    }

    pub fn get_mut(&mut self, path: &str) -> Option<&mut Node> {
        let key = normalize_path(path);
        self.nodes.get_mut(&key)
    }

    pub fn contains(&self, path: &str) -> bool {
        self.nodes.contains_key(&normalize_path(path))
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    pub fn iter(&self) -> impl Iterator<Item = (&String, &Node)> {
        self.nodes.iter()
    }

    pub fn paths(&self) -> impl Iterator<Item = &String> {
        self.nodes.keys()
    }

    pub fn value(&self, path: &str) -> Option<&Value> {
        self.get(path).and_then(Node::value)
    }

    pub fn value_str(&self, path: &str) -> Option<&str> {
        self.get(path).and_then(Node::value_str)
    }

    pub fn value_f64(&self, path: &str) -> Option<f64> {
        self.get(path).and_then(Node::value_f64)
    }

    /// Direct children of `path`, in browse-tree order.
    pub fn children(&self, path: &str) -> Vec<(&String, &Node)> {
        let prefix = format!("{}\\", normalize_path(path));
        self.nodes
            .iter()
            .filter(|(child, _)| {
                child
                    .strip_prefix(&prefix)
                    .is_some_and(|relative| !relative.is_empty() && !relative.contains('\\'))
            })
            .collect()
    }

    /// Apply `read root` deltas. Unknown paths are inserted, not rejected.
    pub fn apply_deltas<'a>(&mut self, lines: impl IntoIterator<Item = (&'a str, &'a Value)>) {
        for (path, value) in lines {
            if !value.is_object() {
                continue;
            }
            let path = normalize_path(path);
            match self.nodes.get_mut(&path) {
                Some(node) => node.0 = value.as_object().cloned().unwrap_or_default(),
                None => {
                    if let Some(object) = value.as_object() {
                        self.nodes.insert(path, Node::new(object.clone()));
                    }
                }
            }
        }
    }

    /// Merge one `path:json` update into the cache, creating the node if needed.
    pub fn merge(&mut self, path: &str, fields: &Map<String, Value>) {
        let path = normalize_path(path);
        let changed = match self.nodes.get_mut(&path) {
            Some(node) => {
                let mut changed = false;
                for (key, value) in fields {
                    if node.0.get(key) != Some(value) {
                        changed = true;
                    }
                    node.0.insert(key.clone(), value.clone());
                }
                changed
            }
            None => {
                self.nodes.insert(path.clone(), Node::new(fields.clone()));
                true
            }
        };
        if changed {
            self.record_change(path);
        }
    }

    pub fn set_value(&mut self, path: &str, value: Value) {
        let path = normalize_path(path);
        let changed = {
            let node = self.nodes.entry(path.clone()).or_default();
            let changed = node.0.get("value") != Some(&value);
            node.0.insert("value".to_string(), value);
            changed
        };
        if changed {
            self.record_change(path);
        }
    }

    pub fn replace_from_pairs(&mut self, pairs: Vec<(String, Value)>) -> Result<()> {
        let mut next = IndexMap::with_capacity(pairs.len());
        for (path, value) in pairs {
            let Some(object) = value.as_object() else {
                return Err(ProtocolError::Protocol(format!(
                    "browse row for {path} is not an object"
                )));
            };
            next.insert(normalize_path(&path), Node::new(object.clone()));
        }
        let mut changed = Vec::new();
        for (path, node) in &next {
            if self.nodes.get(path) != Some(node) {
                changed.push(path.clone());
            }
        }
        for path in self.nodes.keys() {
            if !next.contains_key(path) {
                changed.push(path.clone());
            }
        }
        self.nodes = next;
        for path in changed {
            self.record_change(path);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn store() -> NodeStore {
        let mut store = NodeStore::new();
        store.insert(
            r"root\app\drive",
            Node::new(
                json!({"type":"item","item_type":"block"})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        );
        store.insert(
            r"root\app\drive\gain",
            Node::new(
                json!({"type":"float","value":6.5,"min":0,"max":10})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        );
        store.insert(
            r"root\app\drive\folder\sub",
            Node::new(
                json!({"type":"float","value":2.0})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        );
        store
    }

    #[test]
    fn children_are_direct_only() {
        let store = store();
        let names: Vec<&str> = store
            .children(r"root\app\drive")
            .iter()
            .map(|(path, _)| crate::path_name(path))
            .collect();
        assert_eq!(names, vec!["gain"]);
    }

    #[test]
    fn unknown_fields_survive() {
        let node = Node::new(
            json!({"type":"float","value":1.0,"future_field":{"x":1}})
                .as_object()
                .unwrap()
                .clone(),
        );
        assert_eq!(node.raw()["future_field"]["x"], 1);
    }

    #[test]
    fn double_escaped_paths_are_normalized() {
        let mut store = NodeStore::new();
        store.insert(
            r"root\\app\\gate",
            Node::new(json!({"type":"item"}).as_object().unwrap().clone()),
        );
        assert!(store.contains(r"root\app\gate"));
    }

    #[test]
    fn identical_merge_does_not_bump_revision() {
        let mut store = NodeStore::new();
        store.merge(
            r"root\app\amp",
            &json!({"value": 1, "type": "float"})
                .as_object()
                .unwrap()
                .clone(),
        );
        let revision = store.revision();
        store.take_changed();
        store.merge(
            r"root\app\amp",
            &json!({"value": 1}).as_object().unwrap().clone(),
        );
        assert_eq!(store.revision(), revision);
        assert!(store.take_changed().is_empty());
    }

    #[test]
    fn changed_merge_records_the_path_once() {
        let mut store = NodeStore::new();
        store.merge(
            r"root\app\amp",
            &json!({"value": 1}).as_object().unwrap().clone(),
        );
        store.take_changed();
        let revision = store.revision();
        store.merge(
            r"root\app\amp",
            &json!({"value": 2}).as_object().unwrap().clone(),
        );
        assert!(
            store.revision() > revision,
            "a real value change must increment the revision"
        );
        let after_first = store.revision();
        store.merge(
            r"root\app\amp",
            &json!({"value": 3}).as_object().unwrap().clone(),
        );
        assert!(
            store.revision() > after_first,
            "a second real change must increment the revision again"
        );
        assert_eq!(store.take_changed(), vec![r"root\app\amp".to_string()]);
        assert!(store.take_changed().is_empty());
    }

    #[test]
    fn replace_from_pairs_only_records_real_changes() {
        let mut store = NodeStore::new();
        store.merge(r"root\a", &json!({"value": 1}).as_object().unwrap().clone());
        store.take_changed();
        let revision = store.revision();
        store
            .replace_from_pairs(vec![(r"root\a".into(), json!({"value": 1}))])
            .unwrap();
        assert_eq!(store.revision(), revision);
        assert!(store.take_changed().is_empty());
        store
            .replace_from_pairs(vec![(r"root\a".into(), json!({"value": 2}))])
            .unwrap();
        assert!(store.revision() > revision);
        assert_eq!(store.take_changed(), vec![r"root\a".to_string()]);
    }

    #[test]
    fn set_value_only_records_real_value_changes() {
        let mut store = NodeStore::new();
        store.merge(r"root\a", &json!({"value": 1}).as_object().unwrap().clone());
        store.take_changed();
        let revision = store.revision();

        store.set_value(r"root\a", json!(1));
        assert_eq!(
            store.revision(),
            revision,
            "an identical value must not bump the revision"
        );
        assert!(store.take_changed().is_empty());

        store.set_value(r"root\a", json!(2));
        assert!(
            store.revision() > revision,
            "a real value change must increment the revision"
        );
        assert_eq!(store.take_changed(), vec![r"root\a".to_string()]);
        assert!(store.take_changed().is_empty());
    }

    #[test]
    fn insert_only_records_real_node_changes() {
        let mut store = NodeStore::new();
        let node = Node::new(json!({"value": 1}).as_object().unwrap().clone());

        store.insert(r"root\a", node.clone());
        assert!(
            store.revision() > 0,
            "inserting a new node must increment the revision"
        );
        assert_eq!(store.take_changed(), vec![r"root\a".to_string()]);

        let revision = store.revision();
        store.insert(r"root\a", node);
        assert_eq!(
            store.revision(),
            revision,
            "re-inserting an identical node must not bump the revision"
        );
        assert!(store.take_changed().is_empty());
    }

    #[test]
    fn remove_only_records_existing_nodes() {
        let mut store = NodeStore::new();
        store.insert(
            r"root\a",
            Node::new(json!({"value": 1}).as_object().unwrap().clone()),
        );
        store.take_changed();
        let revision = store.revision();

        assert!(store.remove(r"root\missing").is_none());
        assert_eq!(
            store.revision(),
            revision,
            "removing a missing path must not bump the revision"
        );
        assert!(store.take_changed().is_empty());

        assert!(store.remove(r"root\a").is_some());
        assert!(
            store.revision() > revision,
            "removing an existing node must increment the revision"
        );
        assert_eq!(store.take_changed(), vec![r"root\a".to_string()]);
        assert!(store.take_changed().is_empty());
    }

    #[test]
    fn replace_from_pairs_records_removals_and_ignores_reordering() {
        let mut store = NodeStore::new();
        store
            .replace_from_pairs(vec![
                (r"root\a".into(), json!({"value": 1})),
                (r"root\b".into(), json!({"value": 2})),
            ])
            .unwrap();
        store.take_changed();
        let revision = store.revision();

        // The same nodes in a different order are not a value change.
        store
            .replace_from_pairs(vec![
                (r"root\b".into(), json!({"value": 2})),
                (r"root\a".into(), json!({"value": 1})),
            ])
            .unwrap();
        assert_eq!(
            store.revision(),
            revision,
            "reordering unchanged nodes must not bump the revision"
        );
        assert!(store.take_changed().is_empty());

        // Dropping a node is a real change and must be recorded.
        store
            .replace_from_pairs(vec![(r"root\a".into(), json!({"value": 1}))])
            .unwrap();
        assert!(
            store.revision() > revision,
            "removing a node must increment the revision"
        );
        assert_eq!(store.take_changed(), vec![r"root\b".to_string()]);
        assert!(store.take_changed().is_empty());
    }

    #[test]
    fn take_changed_returns_sorted_paths_then_clears() {
        let mut store = NodeStore::new();
        store.set_value(r"root\b", json!(1));
        store.set_value(r"root\a", json!(1));
        store.set_value(r"root\c", json!(1));

        assert_eq!(store.revision(), 3);
        assert_eq!(
            store.take_changed(),
            vec![
                r"root\a".to_string(),
                r"root\b".to_string(),
                r"root\c".to_string(),
            ],
            "changed paths must be returned in sorted order"
        );
        assert!(store.take_changed().is_empty());
    }

    #[test]
    fn revision_state_is_not_serialised() {
        let mut store = NodeStore::new();
        store.merge(r"root\a", &json!({"value": 1}).as_object().unwrap().clone());
        let text = serde_json::to_string(&store).unwrap();
        let mut restored: NodeStore = serde_json::from_str(&text).unwrap();
        assert_eq!(restored.revision(), 0);
        assert!(restored.take_changed().is_empty());
    }
}
