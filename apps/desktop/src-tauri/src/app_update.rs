use tauri::Manager;

#[tauri::command]
pub fn app_update_configured(app: tauri::AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config.get("pubkey"))
        .and_then(serde_json::Value::as_str)
        .is_some_and(|key| !key.trim().is_empty())
}

/// Stop the recording helper before Windows hands control to its installer.
#[tauri::command]
pub async fn prepare_app_update(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let caption = app.state::<crate::live_caption::CaptionService>();
        caption.halt();
        caption
            .stop_serialized()
            .map_err(|error| format!("{error:?}"))
    })
    .await
    .map_err(|error| error.to_string())?
}
