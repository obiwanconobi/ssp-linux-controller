mod actor;
mod commands;
mod credentials;
mod error;
mod state;
mod tone3000;

use state::AppState;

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
        .run(tauri::generate_context!())
        .expect("error while running StompStation");
}
