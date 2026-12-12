use super::model::SyncMode;
use std::collections::{BTreeMap, BTreeSet};

pub(super) type Manifest = BTreeMap<String, String>;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Action {
    Converged,
    Download,
    Upload,
    Conflict,
}

/// Absence is a versioned state, not an empty file. Decisions never read mutable IO.
pub(super) fn action(
    base: Option<&String>,
    local: Option<&String>,
    remote: Option<&String>,
) -> Action {
    if local == remote {
        Action::Converged
    } else if local == base {
        Action::Download
    } else if remote == base {
        Action::Upload
    } else {
        Action::Conflict
    }
}

pub(super) fn plan(
    baseline: &Manifest,
    local: &Manifest,
    remote: &Manifest,
) -> BTreeMap<String, Action> {
    baseline
        .keys()
        .chain(local.keys())
        .chain(remote.keys())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(|path| {
            let action = action(baseline.get(path), local.get(path), remote.get(path));
            (path.clone(), action)
        })
        .collect()
}

/// One-direction commands leave the opposite side pending. In particular,
/// a pull never replaces a divergent edit and a push never mutates local files.
pub(super) fn directed_plan(
    mode: SyncMode,
    baseline: &Manifest,
    local: &Manifest,
    remote: &Manifest,
) -> (BTreeMap<String, Action>, bool) {
    let mut actions = plan(baseline, local, remote);
    let mut pending_downloads = false;
    actions.retain(|_, action| match action {
        Action::Download if mode == SyncMode::Push => {
            pending_downloads = true;
            false
        }
        Action::Upload if mode == SyncMode::Pull => false,
        _ => true,
    });
    (actions, pending_downloads)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn three_way_plan_covers_content_and_existence_without_a_preferred_side() {
        let cases = [
            (Some("B"), Some("L"), Some("B"), Action::Upload),
            (Some("B"), Some("B"), Some("R"), Action::Download),
            (Some("B"), Some("L"), Some("L"), Action::Converged),
            (Some("B"), Some("L"), Some("R"), Action::Conflict),
            (None, Some("L"), Some("R"), Action::Conflict),
            (Some("B"), None, Some("R"), Action::Conflict),
            (Some("B"), Some("L"), None, Action::Conflict),
            (Some("B"), None, None, Action::Converged),
            (Some("B"), None, Some("B"), Action::Upload),
            (Some("B"), Some("B"), None, Action::Download),
            (None, None, Some("R"), Action::Download),
            (None, Some("L"), None, Action::Upload),
        ];
        let manifest = |value: Option<&str>| {
            value
                .map(|v| BTreeMap::from([("note.md".into(), v.into())]))
                .unwrap_or_default()
        };
        for (b, l, r, expected) in cases {
            assert_eq!(
                plan(&manifest(b), &manifest(l), &manifest(r)).get("note.md"),
                Some(&expected)
            );
        }
    }
}
