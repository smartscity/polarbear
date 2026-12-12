use super::{
    model::RepositoryBindingDto, policy::stream_digest, scope::SyncScope, sync_plan::Manifest,
};
use crate::{app_paths::app_config_dir, cloud_sync_store};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

pub(crate) fn bindings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app_config_dir(app)?.join("repository-bindings.json"))
}

pub(crate) fn cloud_sync_database_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app_config_dir(app)?.join("cloud-sync.sqlite3"))
}

pub(crate) fn read_bindings(
    app: &tauri::AppHandle,
) -> Result<BTreeMap<String, RepositoryBindingDto>, String> {
    cloud_sync_store::load_bindings(&cloud_sync_database_path(app)?, &bindings_path(app)?)
}

pub(crate) fn write_bindings(
    app: &tauri::AppHandle,
    bindings: &BTreeMap<String, RepositoryBindingDto>,
) -> Result<(), String> {
    cloud_sync_store::replace_bindings(&cloud_sync_database_path(app)?, bindings)
}

pub(crate) fn read_binding(
    app: &tauri::AppHandle,
    workspace_ref: &str,
) -> Result<Option<RepositoryBindingDto>, String> {
    Ok(read_bindings(app)?.get(workspace_ref).cloned())
}

pub(crate) fn scan_sync_files(
    root: &Path,
    current: &Path,
) -> Result<BTreeMap<String, PathBuf>, String> {
    Ok(SyncScope::scan(root, current)?.1)
}

pub(crate) fn file_digest(path: &Path) -> Result<String, String> {
    stream_digest(fs::File::open(path).map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())
}

pub(super) fn local_snapshot(workspace_root: &str) -> Result<(SyncScope, Manifest), String> {
    let root = Path::new(workspace_root);
    let (scope, files) = SyncScope::scan(root, root)?;
    // Size and mtime are not content versions: external writers can preserve both.
    let manifest = files
        .iter()
        .map(|(path, file)| Ok((path.clone(), file_digest(file)?)))
        .collect::<Result<BTreeMap<_, _>, String>>()?;
    Ok((scope, manifest))
}

pub(crate) fn update_sync_outbox(
    app: &tauri::AppHandle,
    workspace_ref: &str,
    baseline: &Manifest,
    local_manifest: &BTreeMap<String, String>,
) -> Result<(), String> {
    let operations = local_manifest
        .iter()
        .filter(|(path, digest)| baseline.get(*path) != Some(*digest))
        .map(|(path, _)| (path.clone(), "upload".to_owned()))
        .chain(
            baseline
                .keys()
                .filter(|path| !local_manifest.contains_key(*path))
                .map(|path| (path.clone(), "delete".to_owned())),
        )
        .collect::<Vec<_>>();
    cloud_sync_store::replace_outbox(&cloud_sync_database_path(app)?, workspace_ref, &operations)
}
