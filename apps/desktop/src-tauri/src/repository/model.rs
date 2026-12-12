use crate::repository_identity::RepositoryAccountDto;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectRepositoryProviderRequest {
    pub(crate) provider: String,
    pub(crate) token: String,
    pub(crate) base_url: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LinkWorkspaceRequest {
    pub(crate) workspace_ref: String,
    pub(crate) provider: Option<String>,
    pub(crate) owner: String,
    pub(crate) repo: String,
    pub(crate) branch: String,
    pub(crate) remote_path: String,
    pub(crate) base_url: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceSyncRequest {
    pub(crate) workspace_ref: String,
    pub(crate) dirty: bool,
    #[serde(default)]
    pub(super) mode: SyncMode,
    pub(super) operation_id: Option<String>,
    pub(super) plan_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RepositoryInfoDto {
    pub(crate) provider: String,
    pub(crate) owner: String,
    pub(crate) name: String,
    pub(crate) full_name: String,
    pub(crate) default_branch: String,
    pub(crate) private: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RepositoryBindingDto {
    pub(crate) workspace_ref: String,
    pub(crate) provider: String,
    pub(crate) owner: String,
    pub(crate) repo: String,
    pub(crate) branch: String,
    pub(crate) remote_path: String,
    pub(crate) base_url: Option<String>,
    pub(crate) last_sync_commit_sha: Option<String>,
    pub(crate) last_sync_at: Option<i64>,
    #[serde(default)]
    pub(crate) has_synced: bool,
    pub(crate) manifest: BTreeMap<String, String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RepositorySyncStatusDto {
    pub(crate) account: Option<RepositoryAccountDto>,
    pub(crate) binding: Option<RepositoryBindingDto>,
    pub(crate) local_changes: usize,
    pub(crate) remote_changed: bool,
    pub(crate) conflicts: Vec<String>,
    pub(super) plan_id: Option<String>,
    pub(super) changes: Vec<SyncChange>,
    pub(super) excluded_paths: Vec<String>,
    pub(super) conflict_copies: Vec<ConflictCopy>,
}

#[derive(Default, Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum SyncMode {
    #[default]
    Sync,
    Pull,
    Push,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum SyncAction {
    Upload,
    Download,
    DeleteLocal,
    DeleteRemote,
    Conflict,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub(super) struct SyncChange {
    pub path: String,
    pub action: SyncAction,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub(super) struct ConflictCopy {
    pub path: String,
    pub local: Option<String>,
    pub remote: Option<String>,
}
