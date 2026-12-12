use super::policy::{allowed_sync_file, excluded_sync_path};
use gix_ignore::{glob::pattern::Case, Search};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

/// The same workspace-local rules govern both trees and the common baseline.
/// A path outside this scope is never interpreted as a deletion on either side.
#[derive(Default, Debug, PartialEq, Eq)]
pub(super) struct SyncScope {
    rules: BTreeMap<String, Search>,
    links: BTreeSet<String>,
}

fn path_key(path: &str) -> String {
    if cfg!(any(windows, target_os = "macos")) {
        path.to_ascii_lowercase()
    } else {
        path.to_owned()
    }
}

fn relative(root: &Path, path: &Path) -> Result<String, String> {
    let relative = path.strip_prefix(root).map_err(|e| e.to_string())?;
    let path = relative
        .to_str()
        .ok_or("Cloud Sync needs UTF-8 file names.")?;
    if !cfg!(windows) && path.contains('\\') {
        return Err("Cloud Sync cannot represent a literal backslash in a file name.".into());
    }
    Ok(path.replace(std::path::MAIN_SEPARATOR, "/"))
}

impl SyncScope {
    fn read_rules(&mut self, root: &Path, directory: &Path) -> Result<(), String> {
        let source = directory.join(".gitignore");
        match fs::symlink_metadata(&source) {
            Ok(metadata) if !metadata.is_file() => {
                return Err("Cloud Sync needs a regular .gitignore file.".into())
            }
            Ok(_) => (),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("Cannot inspect .gitignore: {e}")),
        }
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW);
        }
        let mut bytes = Vec::new();
        const LIMIT: u64 = 1024 * 1024;
        options
            .open(&source)
            .and_then(|f| f.take(LIMIT + 1).read_to_end(&mut bytes))
            .map_err(|e| format!("Cannot read .gitignore: {e}"))?;
        if bytes.len() as u64 > LIMIT || bytes.contains(&0) || std::str::from_utf8(&bytes).is_err()
        {
            return Err("Cloud Sync cannot safely interpret this .gitignore file.".into());
        }
        let mut rules = Search::default();
        rules.add_patterns_buffer(&bytes, source, Some(root), Default::default());
        self.rules
            .insert(path_key(&relative(root, directory)?), rules);
        Ok(())
    }

    fn excluded(&self, path: &str, directory: bool) -> bool {
        let key = path_key(path);
        if self.links.contains(&key) {
            return true;
        }
        let case = if cfg!(any(windows, target_os = "macos")) {
            Case::Fold
        } else {
            Case::Sensitive
        };
        // Closest file wins. Within one file the final matching rule wins.
        let mut current = key.as_str();
        while !current.is_empty() {
            current = current.rsplit_once('/').map_or("", |(parent, _)| parent);
            if let Some(hit) = self.rules.get(current).and_then(|rules| {
                rules.pattern_matching_relative_path(path.into(), Some(directory), case)
            }) {
                return !hit.pattern.is_negative();
            }
        }
        false
    }

    pub(super) fn includes(&self, path: &str) -> bool {
        if path.contains('\\')
            || path.split('/').any(|p| matches!(p, "" | "." | ".."))
            || !allowed_sync_file(Path::new(path))
        {
            return false;
        }
        // The remote may contain children of a directory pruned from the local walk.
        !path
            .match_indices('/')
            .any(|(end, _)| self.excluded(&path[..end], true))
            && !self.excluded(path, false)
    }

    /// A download can take long enough for a directory or its rules to change.
    /// Recheck only its ancestors before opening a conflict copy or writing a file.
    pub(super) fn verify_path(workspace: &str, path: &str) -> Result<(), String> {
        const CHANGED: &str = "Workspace scope changed during sync. Review the latest changes.";
        let root = Path::new(workspace);
        let mut current = Self::default();
        if !current.includes(path) {
            return Err(CHANGED.into());
        }
        current.read_rules(root, root)?;
        for (end, _) in path.match_indices('/') {
            let relative = &path[..end];
            if current.excluded(relative, true) {
                return Err(CHANGED.into());
            }
            let directory = root.join(relative);
            match fs::symlink_metadata(&directory) {
                Ok(metadata) if metadata.is_dir() => current.read_rules(root, &directory)?,
                Ok(_) => return Err(CHANGED.into()),
                Err(error) if error.kind() == ErrorKind::NotFound => break,
                Err(error) => return Err(error.to_string()),
            }
        }
        if !current.includes(path) {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    pub(super) fn scan(
        root: &Path,
        current: &Path,
    ) -> Result<(Self, BTreeMap<String, PathBuf>), String> {
        let mut scope = Self::default();
        let mut files = BTreeMap::new();
        let mut dir = root.to_owned();
        for part in current
            .strip_prefix(root)
            .map_err(|e| e.to_string())?
            .iter()
        {
            scope.read_rules(root, &dir)?;
            dir.push(part);
            let rel = relative(root, &dir)?;
            if excluded_sync_path(Path::new(&rel)) || scope.excluded(&rel, true) {
                return Ok((scope, files));
            }
        }
        scope.walk(root, current, &mut files)?;
        Ok((scope, files))
    }

    fn walk(
        &mut self,
        root: &Path,
        current: &Path,
        files: &mut BTreeMap<String, PathBuf>,
    ) -> Result<(), String> {
        self.read_rules(root, current)?;
        for entry in fs::read_dir(current).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            let key = relative(root, &path)?;
            if excluded_sync_path(Path::new(&key)) {
                continue;
            }
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            if !kind.is_file() && !kind.is_dir() {
                self.links.insert(path_key(&key));
            } else if kind.is_dir() {
                if !self.excluded(&key, true) {
                    self.walk(root, &path, files)?;
                }
            } else if self.includes(&key) {
                files.insert(key, path);
            }
        }
        Ok(())
    }
}
