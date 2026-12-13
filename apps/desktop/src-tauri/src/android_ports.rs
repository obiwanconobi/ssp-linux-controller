use stomp_transport::PortInfo;

/// Map the Kotlin `UsbSerialBridge.enumerateJson` shape to the same `PortInfo`
/// the desktop serial enumerator returns. Unknown/denied string fields become
/// empty; probing only needs the device key and VID/PID.
pub fn parse_ports_json(raw: &str) -> Vec<PortInfo> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Vec::new();
    };
    let Some(ports) = value.get("ports").and_then(serde_json::Value::as_object) else {
        return Vec::new();
    };
    let mut result: Vec<PortInfo> = ports
        .iter()
        .map(|(device, info)| {
            let product = info
                .get("product")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default();
            let manufacturer = info
                .get("manufacturer")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default();
            let description = if !product.is_empty() {
                product.to_string()
            } else if !manufacturer.is_empty() {
                manufacturer.to_string()
            } else {
                "USB serial".to_string()
            };
            PortInfo {
                device: device.clone(),
                description,
                usb: true,
                vendor_id: string_field(info, "vid"),
                product_id: string_field(info, "pid"),
                serial_number: string_field(info, "serial_number"),
            }
        })
        .collect();
    result.sort_by(|left, right| left.device.cmp(&right.device));
    result
}

fn string_field(info: &serde_json::Value, key: &str) -> Option<String> {
    info.get(key)
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_usb_port_metadata() {
        let ports = parse_ports_json(
            r#"{"ports":{"/dev/bus/usb/001/002":{"type":"Usb","vid":"0x1A86","pid":"0x7523","manufacturer":"","product":"CH340","serial_number":"","interfaces":[{"id":0,"class":255,"subclass":0,"protocol":0}]}}}"#,
        );
        assert_eq!(ports.len(), 1);
        assert_eq!(ports[0].device, "/dev/bus/usb/001/002");
        assert_eq!(ports[0].description, "CH340");
        assert!(ports[0].usb);
        assert_eq!(ports[0].vendor_id.as_deref(), Some("0x1A86"));
        assert_eq!(ports[0].product_id.as_deref(), Some("0x7523"));
    }

    #[test]
    fn tolerates_missing_port_metadata() {
        let ports = parse_ports_json(r#"{"ports":{"/dev/bus/usb/001/003":{"vid":null}}}"#);
        assert_eq!(ports.len(), 1);
        assert_eq!(ports[0].description, "USB serial");
        assert_eq!(ports[0].vendor_id, None);
    }
}
