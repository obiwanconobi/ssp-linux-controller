//! Bluetooth LE transport over the pedal's Nordic UART Service.

use uuid::{uuid, Uuid};

pub const NUS_SERVICE: Uuid = uuid!("6e400001-b5a3-f393-e0a9-e50e24dcca9e");
pub const NUS_WRITE: Uuid = uuid!("6e400002-b5a3-f393-e0a9-e50e24dcca9e");
pub const NUS_NOTIFY: Uuid = uuid!("6e400003-b5a3-f393-e0a9-e50e24dcca9e");

/// ATT writes carry a 3-byte header; the BLE minimum payload is 20 bytes.
pub fn write_chunk_size(mtu: u16) -> usize {
    usize::from(mtu.saturating_sub(3)).max(20)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunk_size_keeps_att_overhead_and_a_20_byte_floor() {
        assert_eq!(write_chunk_size(23), 20);
        assert_eq!(write_chunk_size(247), 244);
        assert_eq!(write_chunk_size(0), 20);
    }
}
