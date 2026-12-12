use tauri::Manager;

// An unbundled macOS executable has no safe application bundle to replace.
#[cfg(any(target_os = "macos", test))]
fn in_app_bundle(executable: &std::path::Path) -> bool {
    let Some(macos) = executable.parent() else {
        return false;
    };
    let Some(contents) = macos.parent() else {
        return false;
    };
    macos.ends_with("MacOS")
        && contents.ends_with("Contents")
        && contents
            .parent()
            .and_then(|root| root.extension())
            .is_some_and(|ext| ext == "app")
}

#[tauri::command]
pub fn app_update_configured(app: tauri::AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    if !std::env::current_exe().is_ok_and(|path| in_app_bundle(&path)) {
        return false;
    }
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config.get("pubkey"))
        .and_then(serde_json::Value::as_str)
        .is_some_and(|key| !key.trim().is_empty())
}

/// Reap finished helpers, but never interrupt a meeting for an application update.
#[tauri::command]
pub async fn prepare_app_update(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let caption = app.state::<crate::live_caption::CaptionService>();
        caption.prepare_for_update().map_err(|error| {
            if error.code == "caption.sessionActive" {
                "captionActive".to_string()
            } else {
                error.code
            }
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::in_app_bundle;
    use std::path::Path;

    #[test]
    fn only_accept_macos_bundle_executables() {
        assert!(in_app_bundle(Path::new(
            "/Applications/Polarbear.app/Contents/MacOS/polarbear-desktop"
        )));
        assert!(!in_app_bundle(Path::new(
            "/tmp/target/release/polarbear-desktop"
        )));
        assert!(!in_app_bundle(Path::new(
            "/tmp/app/Contents/MacOS/polarbear-desktop"
        )));
        assert!(!in_app_bundle(Path::new(
            "/tmp/Test.app/Contents/Resources/engine"
        )));
    }
}
