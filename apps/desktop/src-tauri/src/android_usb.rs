//! Android USB-OTG serial transport.
//!
//! Kotlin owns `UsbManager`, runtime permission, and the `UsbDeviceConnection`
//! lifetime. This module receives the raw fd, opens the CDC-ACM/CH34x/etc.
//! driver through `android-usb-serial`, and implements the same `Transport`
//! contract as the desktop serial path.

use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use android_usb_serial::{
    from_raw_fd, open_port, DataBits, LineConfig, NusbTransport, Parity, SerialPortHandle,
    StopBits, Transport as UsbTransport, UsbSerialError,
};
use jni::objects::{JClass, JObject, JString, JValue};
use jni::{jni_sig, jni_str, Env, JavaVM};
use stomp_protocol::ProtocolError;
use stomp_transport::{PortInfo, Result, Transport};

const BRIDGE_CLASS: &str = "pro.stompstation.desktop.UsbSerialBridge";

pub fn enumerate_ports() -> Vec<PortInfo> {
    match with_bridge(|env, class| {
        let result = env.call_static_method(
            class,
            jni_str!("enumerateJson"),
            jni_sig!("()Ljava/lang/String;"),
            &[],
        )?;
        let value = env.cast_local::<JString>(result.l()?)?;
        Ok(value.try_to_string(env)?)
    }) {
        Ok(raw) => crate::android_ports::parse_ports_json(&raw),
        Err(error) => {
            eprintln!("Android USB enumeration failed: {error}");
            Vec::new()
        }
    }
}

fn open_fd(device_name: &str, request_permission: bool) -> Result<i32> {
    with_bridge(|env, class| {
        let name = env.new_string(device_name)?;
        let result = env.call_static_method(
            class,
            jni_str!("openDeviceFd"),
            jni_sig!("(Ljava/lang/String;Z)I"),
            &[JValue::from(&name), JValue::Bool(request_permission)],
        )?;
        result.i()
    })
    .map_err(|error| ProtocolError::Io(format!("could not open Android USB port: {error}")))
}

fn close_fd(device_name: &str) {
    let _ = with_bridge(|env, class| {
        let name = env.new_string(device_name)?;
        env.call_static_method(
            class,
            jni_str!("closeDeviceFd"),
            jni_sig!("(Ljava/lang/String;)V"),
            &[JValue::from(&name)],
        )?;
        Ok(())
    });
}

fn map_usb(error: UsbSerialError) -> ProtocolError {
    match error {
        UsbSerialError::Disconnected => ProtocolError::ConnectionClosed,
        other => ProtocolError::Io(format!("USB serial: {other}")),
    }
}

pub struct AndroidSerialTransport {
    port: String,
    baud: u32,
    request_permission: bool,
    handle: Option<SerialPortHandle>,
}

impl AndroidSerialTransport {
    pub fn new(port: impl Into<String>, baud: u32, request_permission: bool) -> Self {
        Self {
            port: port.into(),
            baud,
            request_permission,
            handle: None,
        }
    }
}

impl Drop for AndroidSerialTransport {
    fn drop(&mut self) {
        self.close();
    }
}

impl Transport for AndroidSerialTransport {
    fn description(&self) -> String {
        format!("serial:{}@{}", self.port, self.baud)
    }

    fn open(&mut self) -> Result<()> {
        if self.handle.is_some() {
            return Ok(());
        }
        let fd = open_fd(&self.port, self.request_permission)?;
        let result = (|| -> Result<()> {
            let device = from_raw_fd(fd).map_err(map_usb)?;
            let nusb = NusbTransport::from_device(device).map_err(map_usb)?;
            let transport: Arc<dyn UsbTransport> = Arc::new(nusb);
            let mut handle = open_port(transport, 0).map_err(map_usb)?;
            handle
                .set_line_config(LineConfig {
                    baud_rate: self.baud,
                    data_bits: DataBits::Eight,
                    parity: Parity::None,
                    stop_bits: StopBits::One,
                })
                .map_err(map_usb)?;
            handle.set_dtr(true).map_err(map_usb)?;
            handle.start_reader().map_err(map_usb)?;
            self.handle = Some(handle);
            Ok(())
        })();
        if result.is_err() {
            self.handle.take();
            close_fd(&self.port);
        }
        result
    }

    fn close(&mut self) {
        // Dropping the handle closes the Rust driver; the Kotlin connection
        // must stay open until that happens.
        self.handle.take();
        close_fd(&self.port);
    }

    fn write_all(&mut self, bytes: &[u8]) -> Result<()> {
        let handle = self.handle.as_mut().ok_or(ProtocolError::NotConnected)?;
        let mut offset = 0;
        while offset < bytes.len() {
            let written = handle.write(&bytes[offset..]).map_err(map_usb)?;
            if written == 0 {
                return Err(ProtocolError::Io("USB write returned 0".into()));
            }
            offset += written;
        }
        Ok(())
    }

    fn read(&mut self, buffer: &mut [u8], timeout: Duration) -> Result<usize> {
        let handle = self.handle.as_mut().ok_or(ProtocolError::NotConnected)?;
        let deadline = Instant::now() + timeout;
        loop {
            match handle.try_read(buffer) {
                Ok(0) => {
                    if Instant::now() >= deadline {
                        return Ok(0);
                    }
                    thread::sleep(Duration::from_millis(1));
                }
                Ok(count) => return Ok(count),
                Err(error) => return Err(map_usb(error)),
            }
        }
    }
}

fn with_bridge<T>(
    call: impl FnOnce(&mut Env<'_>, &JClass<'_>) -> jni::errors::Result<T>,
) -> jni::errors::Result<T> {
    let context = ndk_context::android_context();
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) };
    vm.attach_current_thread(|env| {
        let context = unsafe { JObject::from_raw(env, context.context().cast()) };
        let loader = env
            .call_method(
                &context,
                jni_str!("getClassLoader"),
                jni_sig!("()Ljava/lang/ClassLoader;"),
                &[],
            )?
            .l()?;
        let class_name = env.new_string(BRIDGE_CLASS)?;
        let class = env
            .call_method(
                &loader,
                jni_str!("loadClass"),
                jni_sig!("(Ljava/lang/String;)Ljava/lang/Class;"),
                &[JValue::from(&class_name)],
            )?
            .l()?;
        let class = env.cast_local::<JClass>(class)?;
        call(env, &class)
    })
}
