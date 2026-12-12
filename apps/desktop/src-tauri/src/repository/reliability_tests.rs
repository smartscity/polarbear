#![allow(clippy::unwrap_used)]
use super::{
    model::{RepositoryBindingDto, SyncMode, WorkspaceSyncRequest},
    policy::content_digest,
    preview::{self, Inputs, Snapshot},
    provider,
    scope::SyncScope,
    store,
    sync_coordinator::{self, PublishedCommit, SyncIo},
    sync_plan::Manifest,
};
use crate::{
    cloud_sync_store::{self, SyncCheckpoints},
    repository_identity::RepositoryAccountDto,
};
use serde_json::json;
use std::{collections::BTreeMap, fs, path::PathBuf, time::Instant};

static PREVIEW_TEST: std::sync::Mutex<()> = std::sync::Mutex::new(());

struct Folder(PathBuf);
impl Folder {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("pb-review-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn binding() -> RepositoryBindingDto {
    serde_json::from_value(json!({"workspaceRef":"/test/a","provider":"github","owner":"demo","repo":"notes","branch":"main","remotePath":"docs","manifest":{}})).unwrap()
}
fn account() -> RepositoryAccountDto {
    serde_json::from_value(
        json!({"provider":"github","accountId":"account","login":"demo","connectedAt":100}),
    )
    .unwrap()
}
fn inputs() -> Inputs {
    Inputs {
        binding: binding(),
        mode: SyncMode::Sync,
        scope: SyncScope::default(),
        local: Manifest::new(),
        head: "frozen".into(),
        account_id: "account".into(),
    }
}
fn request(plan_id: Option<String>) -> WorkspaceSyncRequest {
    serde_json::from_value(
        json!({"workspaceRef":"/test/a","dirty":false,"planId":plan_id,"operationId":"test-event"}),
    )
    .unwrap()
}

#[test]
fn gitignore_scope_covers_nested_overrides_absent_remote_paths_and_former_baselines() {
    let root = Folder::new();
    let dir = &root.0;
    fs::create_dir_all(dir.join("notes/inner")).unwrap();
    fs::create_dir_all(dir.join("private")).unwrap();
    fs::write(
        dir.join(".gitignore"),
        "private/\n*.pdf\n**/secret.*\n!private/keep.md\n",
    )
    .unwrap();
    fs::write(dir.join("notes/.gitignore"), "!public.pdf\n/root-only.md\n").unwrap();
    for path in [
        "notes/public.pdf",
        "notes/root-only.md",
        "notes/inner/root-only.md",
        "notes/inner/secret.md",
        "private/keep.md",
        "private/notes.pdf",
        "other.pdf",
        "visible.md",
    ] {
        fs::write(dir.join(path), path).unwrap();
    }
    let (scope, local) = store::local_snapshot(dir.to_str().unwrap()).unwrap();
    assert_eq!(
        local.keys().map(String::as_str).collect::<Vec<_>>(),
        ["notes/inner/root-only.md", "notes/public.pdf", "visible.md"]
    );
    assert_eq!(
        store::scan_sync_files(dir, &dir.join("notes"))
            .unwrap()
            .len(),
        2
    );
    assert!(store::scan_sync_files(dir, &dir.join("private"))
        .unwrap()
        .is_empty());
    for path in [
        "private/keep.md",
        "private/missing.md",
        "missing/secret.md",
        "other.pdf",
        "notes/root-only.md",
        "notes/inner/secret.md",
    ] {
        assert!(!scope.includes(path), "{path}");
    }
    assert!(scope.includes("elsewhere/root-only.md"));
    let mut session = inputs();
    session.scope = scope;
    session.local = local;
    session.binding.has_synced = true;
    session.binding.manifest = Manifest::from([
        ("private/missing.md".into(), content_digest(b"hidden")),
        ("visible.md".into(), content_digest(b"visible")),
    ]);
    assert_eq!(
        session.baseline().keys().collect::<Vec<_>>(),
        ["visible.md"]
    );
}

#[test]
fn excluded_paths_are_informational_and_never_planned_as_deletions_or_uploads() {
    let _guard = PREVIEW_TEST.lock().unwrap();
    let dir = Folder::new();
    fs::write(dir.0.join(".gitignore"), "private/\nignored.md").unwrap();
    fs::write(dir.0.join("ignored.md"), b"private local edit").unwrap();
    for mode in [SyncMode::Pull, SyncMode::Push, SyncMode::Sync] {
        let mut session = inputs();
        session.mode = mode;
        (session.scope, session.local) = store::local_snapshot(dir.0.to_str().unwrap()).unwrap();
        session.binding.has_synced = true;
        session.binding.manifest = Manifest::from([
            ("private/absent.md".into(), content_digest(b"previous")),
            ("ignored.md".into(), content_digest(b"previous")),
        ]);
        let status = preview::issue(session, Snapshot::default(), account(), false).unwrap();
        assert_eq!(status.local_changes, 0);
        assert!(!status.remote_changed);
        assert!(status.changes.is_empty());
        assert!(status.plan_id.is_some());
        assert_eq!(
            serde_json::to_value(&status).unwrap()["excludedPaths"],
            json!(["ignored.md", "private/absent.md"])
        );
        preview::invalidate().unwrap();
    }
}

#[test]
fn unreadable_ignore_rules_stop_scope_discovery() {
    let dir = Folder::new();
    fs::write(dir.0.join(".gitignore"), b"invalid\0entry").unwrap();
    assert!(SyncScope::scan(&dir.0, &dir.0).is_err());
}

fn snapshot(manifest: Manifest) -> Snapshot {
    Snapshot {
        manifest,
        ..Default::default()
    }
}

#[test]
fn review_previews_the_effective_first_link_and_rejects_replay_or_changed_inputs() {
    let _guard = PREVIEW_TEST.lock().unwrap();
    let remote: Manifest = (0..1000)
        .map(|i| (format!("{i}.md"), content_digest(b"remote")))
        .collect();
    let legacy = || {
        let mut data = inputs();
        data.binding.manifest.clone_from(&remote);
        data
    };
    let status = preview::issue(legacy(), snapshot(remote.clone()), account(), false).unwrap();
    assert_eq!(status.local_changes, 0);
    assert!(status.remote_changed);
    assert_eq!(status.changes.len(), 1000);
    assert!(status.excluded_paths.is_empty());
    assert!(status.conflicts.is_empty());
    assert!(serde_json::to_value(&status).unwrap()["changes"]
        .as_array()
        .unwrap()
        .iter()
        .all(|v| v["action"] == "download"));
    let apply = request(status.plan_id);
    assert!(preview::confirm(&legacy(), &request(Some("late".into()))).is_err());
    preview::discard("late").unwrap();
    assert_eq!(
        preview::confirm(&legacy(), &apply).unwrap().manifest,
        remote
    );
    let discarded = request(
        preview::issue(legacy(), snapshot(remote.clone()), account(), false)
            .unwrap()
            .plan_id,
    );
    preview::discard(discarded.plan_id.as_deref().unwrap()).unwrap();
    assert!(preview::confirm(&legacy(), &discarded).is_err());
    assert!(preview::confirm(&legacy(), &apply).is_err());
    let root = Folder::new();
    fs::write(root.0.join(".gitignore"), "ignored/").unwrap();
    for index in 0..10 {
        let stamp = preview::issue(legacy(), snapshot(remote.clone()), account(), false)
            .unwrap()
            .plan_id;
        let mut now = legacy();
        match index {
            0 => now.binding.workspace_ref.push('b'),
            1 => now.binding.repo.push('b'),
            2 => now.head.push('b'),
            3 => now.mode = SyncMode::Pull,
            4 => now.scope = SyncScope::scan(&root.0, &root.0).unwrap().0,
            5 => now.binding.branch.push('b'),
            6 => now.account_id.push('b'),
            7 => {
                now.local.insert("new.md".into(), content_digest(b"new"));
            }
            8 => now.binding.remote_path.push('b'),
            _ => now.binding.has_synced = true,
        }
        assert!(preview::confirm(&now, &request(stamp)).is_err());
    }
    for index in 0..3 {
        let stamp = preview::issue(legacy(), snapshot(remote.clone()), account(), false)
            .unwrap()
            .plan_id;
        let mut changed = request(stamp);
        match index {
            0 => changed.workspace_ref.push('b'),
            1 => changed.dirty = true,
            _ => changed.mode = SyncMode::Push,
        }
        assert!(preview::confirm(&legacy(), &changed).is_err());
    }
    let mut data = legacy();
    data.local.insert("1.md".into(), content_digest(b"edited"));
    let conflict = preview::issue(data, snapshot(remote.clone()), account(), false).unwrap();
    assert_eq!(conflict.conflicts, ["1.md"]);
    assert!(conflict.plan_id.is_none());
    assert!(preview::issue(legacy(), snapshot(remote), account(), true)
        .unwrap()
        .plan_id
        .is_none());

    let mut data = inputs();
    data.binding.has_synced = true;
    data.binding.manifest = Manifest::from([
        ("local.md".into(), content_digest(b"L")),
        ("remote.md".into(), content_digest(b"R")),
    ]);
    data.local.insert("local.md".into(), content_digest(b"L"));
    data.local.insert("new.md".into(), content_digest(b"new"));
    let remote = Manifest::from([("remote.md".into(), content_digest(b"R"))]);
    let status = preview::issue(data, snapshot(remote), account(), false).unwrap();
    assert_eq!(
        serde_json::to_value(status).unwrap()["changes"],
        json!([
            {"path":"local.md","action":"deleteLocal"},
            {"path":"new.md","action":"upload"},
            {"path":"remote.md","action":"deleteRemote"}
        ])
    );
    preview::invalidate().unwrap();
}

#[test]
fn durable_checkpoints_touch_each_acknowledged_file_once_and_leave_other_workspaces_intact() {
    for count in [100, 1000, 5000] {
        let root = Folder::new();
        let db = root.0.join("sync.sqlite3");
        let mut current = binding();
        let mut peer = binding();
        peer.workspace_ref = "/unrelated".into();
        peer.manifest
            .insert("untouched.md".into(), content_digest(b"untouched"));
        cloud_sync_store::replace_bindings(
            &db,
            &BTreeMap::from([
                (current.workspace_ref.clone(), current.clone()),
                (peer.workspace_ref.clone(), peer.clone()),
            ]),
        )
        .unwrap();
        let observer = rusqlite::Connection::open(&db).unwrap();
        observer.execute_batch("CREATE TABLE writes (action TEXT);
          CREATE TRIGGER insert_file AFTER INSERT ON sync_file_state BEGIN INSERT INTO writes VALUES ('insert'); END;
          CREATE TRIGGER update_file AFTER UPDATE ON sync_file_state BEGIN INSERT INTO writes VALUES ('update'); END;
          CREATE TRIGGER delete_file AFTER DELETE ON sync_file_state BEGIN INSERT INTO writes VALUES ('delete'); END;").unwrap();
        let mut checkpoints = SyncCheckpoints::open(&db).unwrap();
        let mut baseline = Manifest::new();
        let start = Instant::now();
        for i in 0..count {
            let path = format!("doc-{i}.md");
            baseline.insert(path.clone(), content_digest(b"test"));
            checkpoints
                .record(&mut current, &baseline, Some(&path), None)
                .unwrap();
            if i == count / 2 {
                let saved =
                    cloud_sync_store::load_bindings(&db, &root.0.join("legacy.json")).unwrap();
                assert_eq!(saved[&current.workspace_ref].manifest, baseline);
                assert!(saved[&current.workspace_ref].last_sync_commit_sha.is_none());
                checkpoints = SyncCheckpoints::open(&db).unwrap();
            }
        }
        checkpoints
            .record(&mut current, &baseline, None, Some(("head", 123)))
            .unwrap();
        let elapsed = start.elapsed();
        let changes: i64 = observer
            .query_row("SELECT count(*) FROM writes", [], |row| row.get(0))
            .unwrap();
        println!("SQLite checkpoints: files={count} transactions={} file_row_mutations={changes} elapsed_ms={:.2}",count+1,elapsed.as_secs_f64()*1000.);
        assert_eq!(changes, count);
        let saved = cloud_sync_store::load_bindings(&db, &root.0.join("legacy.json")).unwrap();
        assert_eq!(saved[&peer.workspace_ref], peer);
        assert_eq!(saved[&current.workspace_ref], current);
        assert_eq!(current.last_sync_commit_sha.as_deref(), Some("head"));
        let mut stale = current.clone();
        stale.branch = "changed".into();
        assert!(checkpoints
            .record(&mut stale, &Manifest::new(), None, None)
            .is_err());
        assert_eq!(stale.manifest, baseline);
        baseline.remove("doc-0.md");
        checkpoints
            .record(&mut current, &baseline, Some("doc-0.md"), None)
            .unwrap();
        assert_eq!(
            cloud_sync_store::load_bindings(&db, &root.0.join("legacy.json")).unwrap()
                [&current.workspace_ref]
                .manifest,
            baseline
        );
    }
}

#[test]
fn github_ignores_remote_blobs_before_download_or_size_validation() {
    let root = Folder::new();
    fs::write(root.0.join(".gitignore"), "private/\n**/secret.*").unwrap();
    let scope = SyncScope::scan(&root.0, &root.0).unwrap().0;
    let target = binding();
    let tree = serde_json::from_value(json!({"tree":[
        {"type":"blob", "path":"docs/private/big.pdf", "size":999999999},
        {"type":"blob", "path":"docs/missing/secret.md"},
        {"type":"blob", "path":"other/other.md"},
        {"type":"blob", "path":"docs/visible.md", "size":7}
    ]}))
    .unwrap();
    let paths = provider::github_remote_paths(tree, &target, &scope).unwrap();
    assert_eq!(paths, [("visible.md".to_owned(), Some(7))]);
    for tree in [
        json!({"tree":[{"type":"blob", "path":"docs/big.pdf", "size":999999999}]}),
        json!({"tree":[], "truncated":true}),
    ] {
        assert!(provider::github_remote_paths(
            serde_json::from_value(tree).unwrap(),
            &target,
            &scope
        )
        .is_err());
    }
}

struct ReviewedIo {
    client: reqwest::blocking::Client,
    frozen: RepositoryBindingDto,
    downloads: preview::Downloads,
    writes: Vec<String>,
}

impl SyncIo for ReviewedIo {
    fn read_local(&mut self, _: &str, _: usize) -> Result<Vec<u8>, String> {
        panic!("Pull cannot stage an upload")
    }
    fn read_remote(&mut self, commit: &str, path: &str) -> Result<Vec<u8>, String> {
        assert_eq!(commit, self.frozen.branch);
        self.downloads.read(&self.client, &self.frozen, path)
    }
    fn apply_local(
        &mut self,
        path: &str,
        expected: Option<&str>,
        bytes: Option<&[u8]>,
    ) -> Result<(), String> {
        crate::document_save::apply_sync_change(&self.frozen.workspace_ref, path, expected, bytes)?;
        self.writes.push(path.to_owned());
        Ok(())
    }
    fn publish(
        &mut self,
        _: &str,
        _: &BTreeMap<String, Option<Vec<u8>>>,
    ) -> Result<PublishedCommit, String> {
        panic!("Pull cannot publish")
    }
    fn checkpoint(
        &mut self,
        baseline: &Manifest,
        _: &str,
        _: bool,
        _: Option<&str>,
    ) -> Result<(), String> {
        self.frozen.manifest.clone_from(baseline);
        self.frozen.has_synced = true;
        Ok(())
    }
}

#[test]
fn gitlab_review_reuses_only_in_scope_downloads_and_retries_a_failed_cache_miss() {
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };
    let _guard = PREVIEW_TEST.lock().unwrap();
    let root = Folder::new();
    fs::create_dir(root.0.join("notes")).unwrap();
    fs::write(root.0.join("notes/.gitignore"), "*.md\n!important.md").unwrap();
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut target = binding();
    target.provider = "gitlab".into();
    target.workspace_ref = root.0.to_str().unwrap().to_owned();
    target.base_url = Some(format!("http://{}", server.local_addr().unwrap()));
    let mut connected = account();
    assert!(provider::validate_destination(&connected, &target).is_err());
    connected.provider.clone_from(&target.provider);
    assert!(provider::validate_destination(&connected, &target).is_err());
    connected.base_url.clone_from(&target.base_url);
    provider::validate_destination(&connected, &target).unwrap();

    let server = thread::spawn(move || {
        let mut requests = Vec::new();
        let head = r#"{"commit":{"id":"reviewed-commit"}}"#;
        let tree = json!([
            {"type":"blob","path":"docs/notes/private.md"},
            {"type":"blob","path":"docs/notes/important.md"},
            {"type":"blob","path":"docs/notes/larger.pdf"},
            {"type":"blob","path":"elsewhere.md"}
        ])
        .to_string();
        let large = "x".repeat(preview::DOWNLOAD_BUDGET);
        // The first small file consumes some budget. The large file falls back
        // to a second GET, which fails. On retry only the large file is pending.
        for body in [
            head, &tree, "accepted", &large, head, "failure", head, &tree, "accepted", &large, head,
        ] {
            let (mut stream, _) = server.accept().unwrap();
            let mut bytes = [0u8; 4096];
            let length = stream.read(&mut bytes).unwrap();
            requests.push(
                String::from_utf8_lossy(&bytes[..length])
                    .lines()
                    .next()
                    .unwrap()
                    .to_owned(),
            );
            let status = if body == "failure" {
                "503 Unavailable"
            } else {
                "200 OK"
            };
            write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            )
            .unwrap();
        }
        requests
    });

    let mut io = ReviewedIo {
        client: provider::gitlab_client("fixture-only").unwrap(),
        frozen: target.clone(),
        downloads: Default::default(),
        writes: Vec::new(),
    };
    for round in 0..2 {
        let inspect = || {
            let (scope, local) = store::local_snapshot(&target.workspace_ref).unwrap();
            let head = provider::provider_branch_head_sha(&io.client, &target).unwrap();
            Inputs {
                binding: target.clone(),
                mode: SyncMode::Pull,
                scope,
                local,
                head,
                account_id: "account".into(),
            }
        };
        let inputs = inspect();
        let mut reported = Vec::new();
        let snapshot = preview::snapshot(&io.client, &inputs, false, |path, index, total| {
            reported.push((path.to_owned(), index, total))
        })
        .unwrap();
        assert_eq!(
            reported,
            [
                ("notes/important.md".into(), 1, 2),
                ("notes/larger.pdf".into(), 2, 2)
            ]
        );
        let status = preview::issue(inputs, snapshot, connected.clone(), false).unwrap();
        assert_eq!(status.changes.len(), 2 - round);
        let mut request = request(status.plan_id);
        request.mode = SyncMode::Pull;
        request.workspace_ref.clone_from(&target.workspace_ref);
        let inputs = inspect();
        let approved = preview::confirm(&inputs, &request).unwrap();
        io.frozen.branch.clone_from(&inputs.head);
        io.downloads = approved.downloads;
        let outcome = sync_coordinator::synchronize(
            &mut io,
            &inputs.baseline(),
            &inputs.local,
            &approved.manifest,
            &inputs.head,
            inputs.mode,
        );
        if round == 0 {
            assert!(outcome.is_err());
            assert_eq!(io.writes, ["notes/important.md"]);
            assert_eq!(
                io.frozen.manifest,
                Manifest::from([("notes/important.md".into(), content_digest(b"accepted"))])
            );
            fs::write(root.0.join("notes/important.md"), "independent edit").unwrap();
            target.has_synced = true;
            target.manifest.clone_from(&io.frozen.manifest);
        } else {
            assert!(outcome.unwrap().conflicts.is_empty());
            assert_eq!(io.writes, ["notes/important.md", "notes/larger.pdf"]);
            assert_eq!(
                fs::read(root.0.join("notes/important.md")).unwrap(),
                b"independent edit"
            );
            assert_eq!(
                fs::metadata(root.0.join("notes/larger.pdf")).unwrap().len(),
                preview::DOWNLOAD_BUDGET as u64
            );
        }
    }
    let requests = server.join().unwrap();
    for index in [0, 4, 6, 10] {
        assert!(requests[index].contains("/repository/branches/main "));
    }
    for index in [1, 7] {
        assert!(requests[index].contains("/repository/tree?ref=reviewed-commit"));
    }
    for index in [2, 8] {
        assert!(requests[index]
            .contains("/repository/files/docs%2Fnotes%2Fimportant.md/raw?ref=reviewed-commit"));
    }
    for index in [3, 5, 9] {
        assert!(requests[index]
            .contains("/repository/files/docs%2Fnotes%2Flarger.pdf/raw?ref=reviewed-commit"));
    }
    println!("GitLab loopback: 2 previews and 2 confirmed pulls, 4 head checks, 2 trees, 4 preview reads, 1 failed over-budget fetch, 0 repeated successful reads during apply, 2 local writes");
}

#[test]
fn conflict_preview_copies_checked_markdown_and_keeps_missing_sides_explicit() {
    let _guard = PREVIEW_TEST.lock().unwrap();
    let dir = Folder::new();
    let workspace = dir.0.to_str().unwrap();
    fs::write(dir.0.join("both.md"), "local 文").unwrap();
    fs::write(dir.0.join("gone.markdown"), "saved").unwrap();
    fs::write(dir.0.join("changed.md"), "version 1").unwrap();
    fs::write(dir.0.join("image.png"), "readable").unwrap();
    fs::write(dir.0.join("blocked.md"), "private").unwrap();
    fs::write(dir.0.join("binary.md"), [255]).unwrap();
    let mut session = inputs();
    session.binding.workspace_ref = workspace.into();
    session.binding.has_synced = true;
    for path in ["gone.markdown", "missing.md", "returned.md"] {
        session
            .binding
            .manifest
            .insert(path.into(), content_digest(b"base"));
    }
    (session.scope, session.local) = store::local_snapshot(workspace).unwrap();
    let baseline = session.baseline();
    fs::write(dir.0.join("changed.md"), "version 2").unwrap();
    fs::write(dir.0.join("returned.md"), "recreated").unwrap();
    fs::write(dir.0.join(".gitignore"), "blocked.md").unwrap();
    let mut remote = Snapshot::default();
    for path in [
        "both.md",
        "missing.md",
        "returned.md",
        "changed.md",
        "image.png",
        "blocked.md",
        "binary.md",
    ] {
        remote.observe(&session, &baseline, false, path.into(), b"remote".to_vec());
    }
    remote.include_remote_deletions(&session, &baseline, false);
    let status = preview::issue(session, remote, account(), false).unwrap();
    assert!(status.plan_id.is_none());
    assert_eq!(status.conflicts.len(), 8);
    assert_eq!(
        serde_json::to_value(&status).unwrap()["conflictCopies"],
        json!([
            {"path":"both.md","local":"local 文","remote":"remote"},
            {"path":"missing.md","local":null,"remote":"remote"},
            {"path":"gone.markdown","local":"saved","remote":null}
        ])
    );
}

#[test]
fn conflict_copies_obey_the_total_utf8_byte_budget_and_skip_dirty_or_invalid_data() {
    let _guard = PREVIEW_TEST.lock().unwrap();
    let dir = Folder::new();
    for path in ["first.md", "next.md", "extra.md", "invalid.md", "nul.md"] {
        fs::write(dir.0.join(path), "文").unwrap();
    }
    for dirty in [true, false] {
        let mut session = inputs();
        session.binding.workspace_ref = dir.0.to_str().unwrap().into();
        (session.scope, session.local) =
            store::local_snapshot(&session.binding.workspace_ref).unwrap();
        let mut remote = Snapshot::default();
        for (path, bytes) in [
            ("nul.md", b"x\0y".to_vec()),
            ("invalid.md", vec![255]),
            ("first.md", vec![b'x'; super::conflicts::COPY_BUDGET - 7]),
            ("next.md", b"1".to_vec()),
            ("extra.md", b"2".to_vec()),
        ] {
            remote.observe(&session, &Manifest::new(), dirty, path.into(), bytes);
        }
        let status = preview::issue(session, remote, account(), dirty).unwrap();
        assert!(status.plan_id.is_none());
        assert_eq!(status.changes.len(), 5);
        if dirty {
            assert!(status.conflict_copies.is_empty());
        } else {
            let paths = status
                .conflict_copies
                .iter()
                .map(|copy| copy.path.as_str())
                .collect::<Vec<_>>();
            assert_eq!(paths, ["first.md", "next.md"]);
            let size: usize = status
                .conflict_copies
                .iter()
                .map(|copy| {
                    copy.local.as_ref().unwrap().len() + copy.remote.as_ref().unwrap().len()
                })
                .sum();
            assert_eq!(size, super::conflicts::COPY_BUDGET);
        }
    }
}

#[test]
fn push_only_deletes_unchanged_remote_versions_and_never_recreates_a_local_deletion() {
    use super::sync_plan::{directed_plan, Action};
    let baseline = Manifest::from([("doomed.md".to_owned(), content_digest(b"base"))]);
    for mode in [SyncMode::Pull, SyncMode::Push] {
        let (actions, _) = directed_plan(mode, &baseline, &Manifest::new(), &baseline);
        if mode == SyncMode::Push {
            assert_eq!(actions["doomed.md"], Action::Upload);
        } else {
            assert!(actions.is_empty());
        }
        let changed = Manifest::from([("doomed.md".to_owned(), content_digest(b"changed"))]);
        let (actions, _) = directed_plan(mode, &baseline, &Manifest::new(), &changed);
        assert_eq!(actions["doomed.md"], Action::Conflict);
    }
}
