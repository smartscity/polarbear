use super::{
    conflicts::ConflictReview,
    model::{
        RepositoryBindingDto, RepositorySyncStatusDto, SyncAction, SyncChange, SyncMode,
        WorkspaceSyncRequest,
    },
    policy::{content_digest, manifest_change_count, remote_manifest_changed},
    provider,
    scope::SyncScope,
    sync_plan::{action, directed_plan, Action, Manifest},
};
use crate::repository_identity::RepositoryAccountDto;
use reqwest::blocking::Client;
use std::{
    collections::BTreeMap,
    sync::Mutex,
    time::{Duration, Instant},
};

const STALE: &str = "Sync preview changed. Review the latest changes before syncing.";

/// A single reviewed operation may retain at most 8 MiB of download payloads.
/// Its manifest outlives its byte cache. A miss re-reads the same frozen commit.
pub(super) const DOWNLOAD_BUDGET: usize = 8 * 1024 * 1024;
const CACHE_LIFETIME: Duration = Duration::from_secs(120);

#[derive(Default)]
pub(super) struct Downloads {
    files: BTreeMap<String, Box<[u8]>>,
    bytes: usize,
}

impl Downloads {
    fn stage(&mut self, path: &str, bytes: Vec<u8>) {
        if bytes.len() <= DOWNLOAD_BUDGET - self.bytes {
            self.bytes += bytes.len();
            self.files.insert(path.to_owned(), bytes.into_boxed_slice());
        }
    }

    pub fn read(
        &mut self,
        client: &Client,
        frozen: &RepositoryBindingDto,
        path: &str,
    ) -> Result<Vec<u8>, String> {
        if let Some(bytes) = self.files.remove(path) {
            self.bytes -= bytes.len();
            return Ok(bytes.into_vec());
        }
        provider::provider_download_file(client, frozen, path)
    }
}

#[derive(Default)]
pub(super) struct Snapshot {
    pub manifest: Manifest,
    pub downloads: Downloads,
    pub conflicts: ConflictReview,
}

pub(super) fn snapshot(
    client: &Client,
    inputs: &Inputs,
    dirty: bool,
    progress: impl FnMut(&str, usize, usize),
) -> Result<Snapshot, String> {
    let mut frozen = inputs.binding.clone();
    frozen.branch.clone_from(&inputs.head);
    let baseline = inputs.baseline();
    let mut result = Snapshot::default();
    provider::visit_remote_files(client, &frozen, &inputs.scope, progress, |path, bytes| {
        result.observe(inputs, &baseline, dirty, path, bytes);
    })?;
    result.include_remote_deletions(inputs, &baseline, dirty);
    Ok(result)
}

impl Snapshot {
    pub fn observe(
        &mut self,
        inputs: &Inputs,
        baseline: &Manifest,
        dirty: bool,
        path: String,
        bytes: Vec<u8>,
    ) {
        let digest = content_digest(&bytes);
        if !dirty {
            let local = inputs.local.get(&path);
            match action(baseline.get(&path), local, Some(&digest)) {
                Action::Download if inputs.mode != SyncMode::Push => {
                    self.downloads.stage(&path, bytes)
                }
                Action::Conflict => self.conflicts.capture(
                    &inputs.binding.workspace_ref,
                    &path,
                    local,
                    Some(&bytes),
                ),
                _ => {}
            }
        }
        self.manifest.insert(path, digest);
    }

    pub fn include_remote_deletions(&mut self, inputs: &Inputs, baseline: &Manifest, dirty: bool) {
        if dirty {
            return;
        }
        for (path, base) in baseline {
            let local = inputs.local.get(path);
            if !self.manifest.contains_key(path)
                && action(Some(base), local, None) == Action::Conflict
            {
                self.conflicts
                    .capture(&inputs.binding.workspace_ref, path, local, None);
            }
        }
    }
}

#[derive(PartialEq, Eq)]
pub(super) struct Inputs {
    pub binding: RepositoryBindingDto,
    pub local: Manifest,
    pub scope: SyncScope,
    pub head: String,
    pub mode: SyncMode,
    pub account_id: String,
}

impl Inputs {
    pub fn baseline(&self) -> Manifest {
        if !self.binding.has_synced {
            return Manifest::new();
        }
        self.binding
            .manifest
            .iter()
            .filter(|(path, _)| self.scope.includes(path))
            .map(|(path, digest)| (path.clone(), digest.clone()))
            .collect()
    }

    fn status(
        &self,
        remote: &Manifest,
        account: RepositoryAccountDto,
        dirty: bool,
    ) -> RepositorySyncStatusDto {
        let baseline = self.baseline();
        let changes: Vec<_> = directed_plan(self.mode, &baseline, &self.local, remote)
            .0
            .into_iter()
            .filter_map(|(path, action)| {
                let action = match action {
                    Action::Upload => {
                        if self.local.contains_key(&path) {
                            SyncAction::Upload
                        } else {
                            SyncAction::DeleteRemote
                        }
                    }
                    Action::Download => {
                        if remote.contains_key(&path) {
                            SyncAction::Download
                        } else {
                            SyncAction::DeleteLocal
                        }
                    }
                    Action::Conflict => SyncAction::Conflict,
                    _ => return None,
                };
                Some(SyncChange { path, action })
            })
            .collect();
        let mut conflicts: Vec<_> = changes
            .iter()
            .filter(|c| c.action == SyncAction::Conflict)
            .map(|c| c.path.clone())
            .collect();
        if dirty {
            conflicts.push("Save current document before syncing.".to_owned());
        }
        RepositorySyncStatusDto {
            account: Some(account),
            binding: Some(self.binding.clone()),
            local_changes: manifest_change_count(&self.local, &baseline),
            remote_changed: remote_manifest_changed(remote, &baseline),
            conflicts,
            plan_id: None,
            conflict_copies: Vec::new(),
            changes,
            excluded_paths: self
                .binding
                .manifest
                .keys()
                .filter(|path| !self.scope.includes(path))
                .cloned()
                .collect(),
        }
    }
}

struct Preview {
    id: String,
    inputs: Inputs,
    remote: Snapshot,
    expires: Instant,
}

/// All windows share the native repository lease and the current confirmation.
struct Slot {
    pending: Option<Preview>,
    timer_running: bool,
}

static SLOT: Mutex<Slot> = Mutex::new(Slot {
    pending: None,
    timer_running: false,
});

/// One short-lived worker releases abandoned payloads even when the window closes.
fn expire_downloads() {
    while let Ok(mut slot) = SLOT.lock() {
        if let Some(plan) = &mut slot.pending {
            if !plan.remote.downloads.files.is_empty() {
                let delay = plan.expires.saturating_duration_since(Instant::now());
                if !delay.is_zero() {
                    drop(slot);
                    std::thread::sleep(delay);
                    continue;
                }
                plan.remote.downloads = Downloads::default();
            }
        }
        slot.timer_running = false;
        break;
    }
}

pub(super) fn invalidate() -> Result<(), String> {
    SLOT.lock().map_err(|_| STALE)?.pending.take();
    Ok(())
}

pub(super) fn discard(id: &str) -> Result<(), String> {
    let mut slot = SLOT.lock().map_err(|_| STALE)?;
    if slot
        .pending
        .as_ref()
        .is_some_and(|pending| pending.id == id)
    {
        slot.pending.take();
    }
    Ok(())
}

pub(super) fn issue(
    inputs: Inputs,
    mut remote: Snapshot,
    account: RepositoryAccountDto,
    dirty: bool,
) -> Result<RepositorySyncStatusDto, String> {
    let mut status = inputs.status(&remote.manifest, account, dirty);
    let mut slot = SLOT.lock().map_err(|_| STALE)?;
    if status.conflicts.is_empty() {
        let id = uuid::Uuid::new_v4().to_string();
        if !remote.downloads.files.is_empty() && !slot.timer_running {
            slot.timer_running = std::thread::Builder::new()
                .name("sync-cache".into())
                .spawn(expire_downloads)
                .is_ok();
            if !slot.timer_running {
                remote.downloads = Downloads::default();
            }
        }
        status.plan_id = Some(id.clone());
        slot.pending = Some(Preview {
            id,
            inputs,
            remote,
            expires: Instant::now() + CACHE_LIFETIME,
        });
    } else {
        if !dirty {
            status.conflict_copies = remote.conflicts.copies;
        }
        slot.pending = None;
    }
    Ok(status)
}

pub(super) fn confirm(inputs: &Inputs, request: &WorkspaceSyncRequest) -> Result<Snapshot, String> {
    let mut slot = SLOT.lock().map_err(|_| STALE)?;
    let pending = slot.pending.as_ref().ok_or(STALE)?;
    if request.plan_id.as_deref() != Some(pending.id.as_str()) {
        // A late confirmation from another window must not consume the current preview.
        return Err(STALE.to_owned());
    }
    let mut pending = slot.pending.take().ok_or(STALE)?;
    if &pending.inputs != inputs
        || request.workspace_ref != inputs.binding.workspace_ref
        || request.mode != inputs.mode
        || request.dirty
    {
        return Err(STALE.to_owned());
    }
    if pending.expires <= Instant::now() {
        pending.remote.downloads = Downloads::default();
    }
    Ok(pending.remote)
}
