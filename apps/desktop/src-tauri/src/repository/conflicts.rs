use super::{model::ConflictCopy, policy::content_digest, scope::SyncScope};
use crate::workspace_paths::workspace_path;
use std::{
    fs,
    io::{ErrorKind, Read},
    path::Path,
};

pub(super) const COPY_BUDGET: usize = 512 * 1024;

/// A display-only copy is optional. A missing, changed or unsupported version
/// still blocks synchronization even if the comparison cannot be rendered.
#[derive(Default)]
pub(super) struct ConflictReview {
    pub copies: Vec<ConflictCopy>,
    used: usize,
}

impl ConflictReview {
    pub fn capture(
        &mut self,
        workspace: &str,
        path: &str,
        local: Option<&String>,
        remote: Option<&[u8]>,
    ) {
        let extension = Path::new(path).extension().and_then(|value| value.to_str());
        if !extension.is_some_and(|value| {
            value.eq_ignore_ascii_case("md") || value.eq_ignore_ascii_case("markdown")
        }) {
            return;
        }
        let remaining = COPY_BUDGET - self.used;
        let remote_length = remote.map_or(0, <[u8]>::len);
        if remote_length > remaining || SyncScope::verify_path(workspace, path).is_err() {
            return;
        }
        let remote = match remote {
            Some(bytes) => match std::str::from_utf8(bytes) {
                Ok(text) if !text.contains('\0') => Some(text),
                _ => return,
            },
            None => None,
        };
        let Ok(local) = checked_local(workspace, path, local, remaining - remote_length) else {
            return;
        };
        self.used += remote_length + local.as_ref().map_or(0, String::len);
        self.copies.push(ConflictCopy {
            path: path.to_owned(),
            local,
            remote: remote.map(str::to_owned),
        });
    }
}

fn checked_local(
    workspace: &str,
    path: &str,
    expected: Option<&String>,
    limit: usize,
) -> Result<Option<String>, ()> {
    let actual = workspace_path(workspace, path).map_err(|_| ())?;
    match fs::symlink_metadata(&actual) {
        Err(error) if error.kind() == ErrorKind::NotFound && expected.is_none() => return Ok(None),
        Ok(metadata) if metadata.is_file() && metadata.len() <= limit as u64 => (),
        _ => return Err(()),
    }
    let expected = expected.ok_or(())?;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut text = String::new();
    options
        .open(actual)
        .and_then(|file| file.take(limit as u64 + 1).read_to_string(&mut text))
        .map_err(|_| ())?;
    if text.len() > limit || text.contains('\0') || content_digest(text.as_bytes()) != *expected {
        return Err(());
    }
    Ok(Some(text))
}
