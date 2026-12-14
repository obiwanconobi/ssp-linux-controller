mod actor;
#[cfg(any(target_os = "android", test))]
mod android_ports;
#[cfg(target_os = "android")]
mod android_usb;
mod commands;
mod credentials;
mod error;
mod state;
mod tone3000;
mod upload_cache;

use state::AppState;

/// Values accepted by the opt-in test-hook environment variables.
fn truthy(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

fn env_truthy(name: &str) -> bool {
    std::env::var(name)
        .map(|value| truthy(&value))
        .unwrap_or(false)
}

/// `STOMPSTATION_PERF_LOG` enables startup marker lines on stderr. Inert when
/// unset, so shipping behaviour is unchanged.
pub(crate) fn perf_log_enabled() -> bool {
    env_truthy("STOMPSTATION_PERF_LOG")
}

/// `STOMPSTATION_READONLY` rejects every actor write command. Only the
/// hardware read-only harness sets it; it is inert otherwise.
pub(crate) fn perf_readonly_enabled() -> bool {
    env_truthy("STOMPSTATION_READONLY")
}

/// `STOMPSTATION_NO_DEVICE` makes auto-connect fail immediately instead of
/// probing mDNS/USB/BLE. The S1 perf scenario sets it so a pedal attached to
/// the measurement host is never touched. Inert when unset.
pub(crate) fn perf_no_device_enabled() -> bool {
    env_truthy("STOMPSTATION_NO_DEVICE")
}

/// `STOMPSTATION_CONNECT` makes the Rust side own the only device session.
pub(crate) fn perf_connect_target() -> Option<String> {
    std::env::var("STOMPSTATION_CONNECT")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Write a machine-readable startup marker with a wall-clock timestamp.
pub(crate) fn perf_log_always(marker: &str) {
    let ts_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    eprintln!("perf:{marker} ts_ms={ts_ms}");
}

/// Marker helper gated by `STOMPSTATION_PERF_LOG`.
pub(crate) fn perf_log(marker: &str) {
    if perf_log_enabled() {
        perf_log_always(marker);
    }
}

/// How long a resize/focus burst is allowed to settle before the actor hears
/// about the window state.
const FOREGROUND_DEBOUNCE: std::time::Duration = std::time::Duration::from_millis(100);

/// Keep the actor's polling cadence in step with the window.
///
/// The window event callback runs on the event loop thread, and querying
/// `is_visible`/`is_minimized` there would block on a message only the event
/// loop can answer. The callback therefore just wakes a debounce thread, which
/// reads the window once the burst is over and sends the transition to the
/// actor. A resize storm thus becomes one update, not hundreds.
fn track_window_foreground(window: tauri::WebviewWindow, actor: crate::actor::ActorHandle) {
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    window.on_window_event(move |event| {
        if matches!(
            event,
            tauri::WindowEvent::Resized(_)
                | tauri::WindowEvent::Focused(_)
                | tauri::WindowEvent::ScaleFactorChanged { .. }
        ) {
            let _ = tx.send(());
        }
    });

    let thread_window = window.clone();
    let spawned = std::thread::Builder::new()
        .name("stomp-foreground".to_string())
        .spawn(move || {
            // The actor starts foreground. Nothing is sent until the first
            // real transition, so a startup focus blip is harmless.
            let mut applied = true;
            while rx.recv().is_ok() {
                // Coalesce the burst: wait for it to go quiet, then read the
                // window once.
                let deadline = std::time::Instant::now() + FOREGROUND_DEBOUNCE;
                loop {
                    let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                    if remaining.is_zero() {
                        break;
                    }
                    match rx.recv_timeout(remaining) {
                        Ok(()) => continue,
                        Err(_) => break,
                    }
                }
                let visible = thread_window.is_visible().unwrap_or(true)
                    && !thread_window.is_minimized().unwrap_or(false);
                if visible != applied {
                    applied = visible;
                    actor.set_foreground(visible);
                }
            }
        });
    if let Err(error) = spawned {
        eprintln!("StompStation foreground tracker unavailable: {error}");
    }
}

#[cfg(target_os = "android")]
fn init_android_certificate_verifier() {
    use jni::{objects::JObject, JavaVM};

    let context = ndk_context::android_context();
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) };
    let result = vm.attach_current_thread(|env| -> jni::errors::Result<()> {
        let context = unsafe { JObject::from_raw(env, context.context().cast()) };
        rustls_platform_verifier::android::init_with_env(env, context)
    });
    if let Err(error) = result {
        eprintln!("TONE3000 TLS verifier initialization failed: {error}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // WebKitGTK 2.54's Skia compositor can reuse stale layer contents and paint
    // another pedal's label inside a block (observed on NVIDIA/Wayland). The
    // TextureMapper fallback does not; keep it until the upstream regression is
    // fixed. An explicit setting still wins so the faster path can be tested.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_USE_SKIA_FOR_COMPOSITION").is_none() {
        std::env::set_var("WEBKIT_USE_SKIA_FOR_COMPOSITION", "0");
        eprintln!("WebKitGTK: using TextureMapper composition (Skia disabled)");
    }

    let state = AppState::default();
    let demo = std::env::args().any(|argument| argument == "--demo")
        || std::env::var("STOMPSTATION_DEMO")
            .map(|value| {
                matches!(
                    value.trim().to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes" | "on"
                )
            })
            .unwrap_or(false);
    state
        .demo_allowed
        .store(demo, std::sync::atomic::Ordering::SeqCst);

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_blec::init());
    builder
        .manage(state)
        .setup(|app| {
            #[cfg(target_os = "android")]
            init_android_certificate_verifier();
            let state = tauri::Manager::state::<AppState>(app);
            state.actor.attach_app(app.handle().clone());
            if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
                match window.url() {
                    Ok(url) => eprintln!("StompStation window URL: {url}"),
                    Err(error) => eprintln!("StompStation window URL unavailable: {error}"),
                }
                track_window_foreground(window, state.actor.clone());
            }
            // Startup timing marker: the window exists and the webview is being
            // loaded. Emitted before the perf connect so the marker order is
            // window-ready -> first-snapshot -> bootstrap-complete.
            perf_log("window-ready");
            if let Some(address) = perf_connect_target() {
                // The perf hook owns the session; the UI adopts it through the
                // bootstrap `perf_connection` flag instead of auto-connecting.
                // Connect synchronously so the bootstrap response already
                // reports `connected: true`.
                let actor = state.actor.clone();
                match tauri::async_runtime::block_on(actor.call(|reply| {
                    crate::actor::ActorCommand::Connect {
                        address: address.clone(),
                        password: None,
                        reply,
                    }
                })) {
                    Ok(info) => {
                        eprintln!(
                            "perf:connect-ok address={} firmware={}",
                            info.address, info.firmware
                        );
                    }
                    Err(error) => {
                        eprintln!("perf:connect-error message={}", error.message);
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_bootstrap,
            commands::list_serial_ports,
            commands::discover_wifi,
            commands::get_bluetooth_status,
            commands::scan_bluetooth,
            commands::open_bluetooth_settings,
            commands::connect,
            commands::auto_connect,
            commands::reconnect,
            commands::set_password,
            commands::load_device_password,
            commands::save_device_password,
            commands::forget_device_password,
            commands::disconnect,
            commands::get_snapshot,
            commands::refresh,
            commands::set_foreground,
            commands::set_paused,
            commands::select_block,
            commands::set_control,
            commands::set_block,
            commands::set_preset,
            commands::save_preset,
            commands::rename_preset,
            commands::move_preset,
            commands::move_list_item,
            commands::edit_chain,
            commands::set_master,
            commands::set_input_gain,
            commands::set_eq_band,
            commands::set_eq_type,
            commands::set_eq_enabled,
            commands::set_alias,
            commands::set_midi_channel,
            commands::set_controller_source,
            commands::set_controller_address,
            commands::set_controller_learn,
            commands::set_controller_link,
            commands::set_controller_range,
            commands::set_midi_pc_map,
            commands::get_wifi_status,
            commands::set_wifi_credentials,
            commands::factory_reset,
            commands::preflight_upload,
            commands::begin_upload,
            commands::cancel_upload,
            commands::download_list_item,
            commands::cancel_download,
            commands::export_preset,
            commands::preflight_preset_import,
            commands::import_preset_bundle,
            commands::rename_list_item,
            commands::delete_list_item,
            commands::tuner_open,
            commands::tuner_poll,
            commands::tuner_close,
            commands::copy_diagnostics,
            commands::open_project_page,
            commands::open_tone3000_page,
            commands::open_tone3000_downloads_folder,
            commands::tone3000_status,
            commands::tone3000_reconnect,
            commands::tone3000_download_settings,
            commands::tone3000_set_downloads_dir,
            commands::tone3000_begin_select,
            commands::tone3000_cancel_flow,
            commands::tone3000_set_foreground,
            commands::tone3000_take_flow,
            commands::tone3000_list,
            commands::tone3000_get_tone,
            commands::tone3000_download_model,
            commands::tone3000_list_downloads,
            commands::tone3000_delete_download,
            commands::tone3000_clear_downloads,
            commands::tone3000_sign_out,
            commands::scan_captures,
            commands::list_block_presets,
            commands::save_block_preset,
            commands::delete_block_preset,
            commands::open_block_presets_folder,
        ])
        .build(tauri::generate_context!())
        .expect("error while building StompStation")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                stomp_transport::shutdown_discovery();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::truthy;

    #[test]
    fn perf_env_truthy_accepts_documented_values() {
        for value in ["1", "true", "TRUE", "yes", "on", " 1 "] {
            assert!(truthy(value), "{value} should enable the hook");
        }
        for value in ["", "0", "false", "no", "off", "2"] {
            assert!(!truthy(value), "{value} should not enable the hook");
        }
    }
}
