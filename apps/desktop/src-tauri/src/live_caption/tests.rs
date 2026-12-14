#![allow(clippy::unwrap_used)] // Test setup and assertions deliberately fail on invalid fixtures.
use super::*;

fn service() -> CaptionService {
    let db = store::CaptionStore::memory();
    let id = db.create("microphone").unwrap();
    CaptionService {
        database: Mutex::new(Some(db)),
        status: Mutex::new(runtime::Status {
            session_id: Some(id),
            source: "microphone".into(),
            state: "capturing".into(),
            ..Default::default()
        }),
        ..Default::default()
    }
}

fn attach_worker(service: &CaptionService) -> std::sync::mpsc::Sender<Result<(), &'static str>> {
    let (sender, done) = std::sync::mpsc::channel();
    *service.run.lock().unwrap() = Some(runtime::Run {
        cancel: Default::default(),
        done,
    });
    sender
}

#[test]
fn clean_suspension_preserves_text_and_requires_an_explicit_resume_in_the_same_session() {
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    let sender = attach_worker(&service);
    service.accept_final(&id, 1, 0, 1200, "First").unwrap();
    service.accept_partial(&id, 2, "Unfinished").unwrap();
    sender
        .send(runtime::finish_worker(&service, &id, 0, 7, None))
        .unwrap();
    service.accept_final(&id, 2, 1200, 1300, "Late").unwrap();
    let paused = service.live_snapshot().unwrap();
    assert_eq!(paused.status.state, "paused");
    assert_eq!(paused.status.error.as_deref(), Some("systemSuspended"));
    assert_eq!(paused.status.capture_generation, 0);
    assert!(paused.status.partial.is_empty());
    assert_eq!(paused.segments.len(), 1);
    let row = service.with_store(|db| db.list("", 0)).unwrap().remove(0);
    assert!(row.ended_at.is_none());
    assert_eq!(json!(row)["interruptionReason"], "systemSuspended");

    *service.paused_at.lock().unwrap() = Some(Instant::now() - Duration::from_secs(2));
    let (sender, done) = std::sync::mpsc::channel();
    service
        .resume_with(|session, source, offset, generation, record| {
            assert_eq!(session, id);
            assert_eq!(source, "microphone");
            assert!(!record);
            assert!(offset >= 3200);
            assert_eq!(generation, 1);
            Ok(runtime::Run {
                cancel: Default::default(),
                done,
            })
        })
        .unwrap();
    let resumed = service.live_snapshot().unwrap().status;
    assert_eq!(resumed.state, "starting");
    assert!(resumed.error.is_none());
    assert!(service.paused_at.lock().unwrap().is_none());
    runtime::finish_worker(&service, &id, 0, 7, None).unwrap();
    service.accept_final(&id, 3, 1400, 1500, "Stale").unwrap();
    let offset = resumed.elapsed_ms as i64;
    service
        .accept_final(&id, 1_000_001, offset, offset + 100, "Second")
        .unwrap();
    service
        .stop_with(false, Duration::ZERO, || sender.send(Ok(())).unwrap())
        .unwrap();
    let stopped = service.live_snapshot().unwrap();
    assert_eq!(stopped.status.state, "stopped");
    assert_eq!(stopped.segments.len(), 2);
    assert_eq!(stopped.segments[1].english, "Second");
    let row = service.with_store(|db| db.list("", 0)).unwrap().remove(0);
    assert_eq!(row.status, "stopped");
    assert!(row.ended_at.is_some());
    assert_eq!(row.interruption_reason.as_deref(), Some("systemSuspended"));
}

#[test]
fn explicit_stop_wins_a_suspension_during_worker_drain_and_exit_prevents_resume() {
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    let sender = attach_worker(&service);
    service.begin_exit();
    {
        let _control = service.control.lock().unwrap();
        service
            .stop_with(false, Duration::ZERO, || {
                sender
                    .send(runtime::finish_worker(&service, &id, 0, 7, None))
                    .unwrap();
            })
            .unwrap();
    }
    runtime::finish_worker(&service, &id, 0, 7, None).unwrap();
    let status = service.live_snapshot().unwrap().status;
    assert_eq!(status.state, "stopped");
    assert!(status.error.is_none());
    assert!(service.paused_at.lock().unwrap().is_none());
    assert_eq!(
        service
            .resume_with(|_, _, _, _, _| unreachable!())
            .unwrap_err()
            .code,
        "caption.invalidRequest"
    );
}

#[test]
fn drain_failures_override_suspension_and_only_safe_reasons_reach_history() {
    for (code, failure, reason) in [
        (7, Some("finalizationTimeout"), "finalizationTimeout"),
        (7, Some("engineProtocol"), "engineProtocol"),
        (7, Some("storageFailed"), "storageFailed"),
        (4, None, "deviceLost"),
        (3, None, "microphoneDenied"),
    ] {
        let service = service();
        let id = service.live_snapshot().unwrap().status.session_id.unwrap();
        assert_eq!(
            runtime::finish_worker(&service, &id, 0, code, failure),
            Err(reason)
        );
        assert_eq!(service.live_snapshot().unwrap().status.state, "failed");
        let row = service.with_store(|db| db.list("", 0)).unwrap().remove(0);
        assert_eq!(row.interruption_reason.as_deref(), Some(reason));
        assert!(row.ended_at.is_some());
    }
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    service.fail_session(&id, "private native detail").unwrap();
    let row = service.with_store(|db| db.list("", 0)).unwrap().remove(0);
    assert_eq!(row.interruption_reason.as_deref(), Some("engineFailed"));
}

#[test]
fn update_preparation_preserves_active_and_paused_sessions_until_explicit_stop() {
    let service = service();
    let sender = attach_worker(&service);
    for state in ["starting", "capturing"] {
        service.status.lock().unwrap().state = state.into();
        assert_eq!(
            service.prepare_for_update().unwrap_err().code,
            "caption.sessionActive"
        );
        assert!(!service
            .run
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .cancel
            .load(Ordering::Acquire));
    }
    service
        .stop_with(true, Duration::ZERO, || sender.send(Ok(())).unwrap())
        .unwrap();
    assert_eq!(
        service.prepare_for_update().unwrap_err().code,
        "caption.sessionActive"
    );
    assert_eq!(service.live_snapshot().unwrap().status.state, "paused");
    service.stop_serialized().unwrap();
    service.prepare_for_update().unwrap();
}

#[test]
fn export_requires_a_nonempty_transcript_before_choosing_a_destination() {
    for format in ["txt", "md", "srt"] {
        for text in ["", " \t\n"] {
            assert_eq!(
                validate_export(text, format).unwrap_err().code,
                "caption.empty"
            );
        }
        assert!(validate_export("Hello", format).is_ok());
    }
    assert!(validate_export("Hello", "unknown").is_err());
}

#[test]
fn translation_prioritizes_the_live_session_and_falls_back_to_history_without_stealing_leases() {
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    service
        .with_store(|db| {
            let previous = db.create("system")?;
            db.append(&previous, 1, 0, 50, "History")?;
            db.state(&previous, "stopped", 50, true)
        })
        .unwrap();
    service.accept_final(&id, 1, 0, 50, "One").unwrap();
    service.accept_final(&id, 2, 50, 100, "Two").unwrap();
    for expected in ["One", "Two", "History"] {
        assert_eq!(
            service.claim_translation().unwrap().unwrap().english,
            expected
        );
    }
    assert!(service.claim_translation().unwrap().is_none());
}

#[test]
fn deleting_the_last_stopped_session_retires_only_the_committed_history() {
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    let other = service.with_store(|db| db.create("system")).unwrap();
    service.delete_session(&other).unwrap();
    assert_eq!(
        service.delete_session(&id).unwrap_err().code,
        "caption.sessionActive"
    );
    service.accept_final(&id, 1, 0, 200, "Test").unwrap();
    service.stop_serialized().unwrap();
    let database = service.database.lock().unwrap().take();
    assert_eq!(
        service.delete_session(&id).unwrap_err().code,
        "caption.storageFailed"
    );
    *service.database.lock().unwrap() = database;
    assert_eq!(service.live_snapshot().unwrap().segments.len(), 1);
    service.delete_session(&id).unwrap();
    let snapshot = service.live_snapshot().unwrap();
    assert!(snapshot.status.session_id.is_none());
    assert!(snapshot.segments.is_empty());
    assert!(service.with_store(|db| db.list("", 0)).unwrap().is_empty());
    // Installer preparation and the next Start both drain the previous run.
    service.stop_serialized().unwrap();
    service.stop(false).unwrap();
    assert_ne!(service.with_store(|db| db.create("system")).unwrap(), id);
}

#[test]
fn repeated_pause_or_stop_neither_duplicates_intervals_nor_revives_ended_sessions() {
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    let sender = attach_worker(&service);
    service
        .stop_with(true, Duration::ZERO, || sender.send(Ok(())).unwrap())
        .unwrap();
    let paused_at = *service.paused_at.lock().unwrap();
    service.stop(true).unwrap();
    assert_eq!(*service.paused_at.lock().unwrap(), paused_at);
    assert_eq!(service.with_store(|db| db.interval_count(&id)).unwrap(), 1);
    assert_eq!(
        service.delete_session(&id).unwrap_err().code,
        "caption.sessionActive"
    );
    service.stop_serialized().unwrap();
    service.stop_serialized().unwrap();
    service.stop(true).unwrap();
    assert_eq!(service.live_snapshot().unwrap().status.state, "stopped");
    assert_eq!(service.with_store(|db| db.interval_count(&id)).unwrap(), 2);
    assert!(service.paused_at.lock().unwrap().is_none());
}

#[test]
fn worker_failure_during_drain_cannot_be_acknowledged_as_stopped_or_paused() {
    for pause in [true, false] {
        let service = service();
        let id = service.live_snapshot().unwrap().status.session_id.unwrap();
        let sender = attach_worker(&service);
        let error = service
            .stop_with(pause, Duration::ZERO, || {
                service.fail_session(&id, "finalizationTimeout").unwrap();
                sender.send(Err("finalizationTimeout")).unwrap();
            })
            .unwrap_err();
        assert_eq!(error.code, "caption.finalizationTimeout");
        service.stop_serialized().unwrap();
        let snapshot = service.live_snapshot().unwrap();
        assert_eq!(snapshot.status.state, "failed");
        assert_eq!(
            snapshot.status.error.as_deref(),
            Some("finalizationTimeout")
        );
        assert!(service.paused_at.lock().unwrap().is_none());
        let row = service.with_store(|db| db.list("", 0)).unwrap().remove(0);
        assert_eq!(row.status, "failed");
        assert!(row.ended_at.is_some());
        assert_eq!(service.with_store(|db| db.interval_count(&id)).unwrap(), 1);
    }
}

#[test]
fn spontaneous_failure_can_be_reaped_without_blocking_the_next_session() {
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    let sender = attach_worker(&service);
    service.fail_session(&id, "deviceLost").unwrap();
    sender.send(Err("deviceLost")).unwrap();
    service.stop_with(false, Duration::ZERO, || {}).unwrap();
    assert!(service.run.lock().unwrap().is_none());
    assert_eq!(service.live_snapshot().unwrap().status.state, "failed");
    service.delete_session(&id).unwrap();
    service.stop_serialized().unwrap();
}

#[test]
fn timeout_retains_the_worker_and_a_late_suspension_cannot_revive_the_session() {
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    let sender = attach_worker(&service);
    let error = service.stop_with(false, Duration::ZERO, || {}).unwrap_err();
    assert_eq!(error.code, "caption.finalizationTimeout");
    runtime::finish_worker(&service, &id, 0, 7, None).unwrap();
    let status = service.live_snapshot().unwrap().status;
    assert_eq!(status.state, "failed");
    assert_eq!(status.error.as_deref(), Some("finalizationTimeout"));
    assert_eq!(
        service.with_store(|db| db.list("", 0)).unwrap()[0]
            .interruption_reason
            .as_deref(),
        Some("finalizationTimeout")
    );
    assert!(service
        .run
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .cancel
        .load(Ordering::Acquire));
    let error = service
        .stop_with(false, Duration::ZERO, || drop(sender))
        .unwrap_err();
    assert_eq!(error.code, "caption.engineFailed");
    assert_eq!(service.live_snapshot().unwrap().status.state, "failed");
    assert_eq!(
        service.with_store(|db| db.list("", 0)).unwrap()[0].status,
        "failed"
    );
}

#[test]
fn final_commit_and_partial_are_one_projection_without_text_deduplication() {
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    service
        .accept_partial(&id, 1, "Permanently. Permanently.")
        .unwrap();
    service
        .accept_final(&id, 1, 0, 1000, "Permanently. Permanently.")
        .unwrap();
    service.accept_partial(&id, 1, "stale partial").unwrap();
    service
        .accept_final(&id, 1, 0, 1000, "duplicate event must not replace text")
        .unwrap();
    let snapshot = service.live_snapshot().unwrap();
    assert!(snapshot.status.partial.is_empty());
    assert_eq!(snapshot.segments.len(), 1);
    assert_eq!(snapshot.segments[0].english, "Permanently. Permanently.");
    service.accept_partial(&id, 3, "next utterance").unwrap();
    service.accept_partial(&id, 2, "older revision").unwrap();
    service
        .accept_final(&id, 2, 1000, 2000, "Another final.")
        .unwrap();
    assert_eq!(
        service.live_snapshot().unwrap().status.partial,
        "next utterance"
    );
}

#[test]
fn simulated_two_hour_history_without_a_panel_or_translator_remains_bounded() {
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    // Logical audio time, not a two-hour wall-clock microphone qualification.
    for sequence in 1..=7200 {
        service
            .accept_partial(&id, sequence, "English speech")
            .unwrap();
        service
            .accept_final(
                &id,
                sequence,
                (sequence - 1) * 1000,
                sequence * 1000,
                "English speech.",
            )
            .unwrap();
    }
    let snapshot = service.live_snapshot().unwrap();
    assert_eq!(snapshot.status.state, "capturing");
    assert!(snapshot.status.partial.is_empty());
    assert_eq!(snapshot.segments.len(), 200);
    assert_eq!(snapshot.segments.last().unwrap().end_ms, 7_200_000);
    assert_eq!(service.with_store(|db| db.pending()).unwrap(), 7200);
    assert_eq!(
        service.with_store(|db| db.list("", 0)).unwrap()[0].count,
        7200
    );
}

#[test]
fn failed_persistence_does_not_publish_a_final_or_discard_its_partial() {
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    service.accept_partial(&id, 1, "Uncommitted text").unwrap();
    assert!(service
        .accept_final(&id, 1, 1000, 0, "Uncommitted text")
        .is_err());
    let snapshot = service.live_snapshot().unwrap();
    assert_eq!(snapshot.status.partial, "Uncommitted text");
    assert!(snapshot.segments.is_empty());
}

#[test]
fn events_from_a_previous_session_or_capture_epoch_cannot_pollute_current_text() {
    let service = service();
    let id = service.live_snapshot().unwrap().status.session_id.unwrap();
    service
        .accept_partial("previous-session", 1, "old speech")
        .unwrap();
    service
        .accept_final("previous-session", 1, 0, 1000, "old speech")
        .unwrap();
    service.status.lock().unwrap().capture_generation = 1;
    service.accept_partial(&id, 1, "old epoch").unwrap();
    service.accept_final(&id, 1, 0, 1000, "old epoch").unwrap();
    assert!(service.live_snapshot().unwrap().segments.is_empty());
    assert!(service.live_snapshot().unwrap().status.partial.is_empty());
    service
        .accept_final(&id, 1_000_001, 2000, 3000, "new epoch")
        .unwrap();
    assert_eq!(
        service.live_snapshot().unwrap().segments[0].english,
        "new epoch"
    );
}

#[test]
fn recording_requires_an_explicit_start_request_flag() {
    let request: Request =
        serde_json::from_str(r#"{"action":"start","source":"microphone"}"#).unwrap();
    assert!(matches!(
        request,
        Request::Start {
            record_audio: false,
            ..
        }
    ));
    let request: Request =
        serde_json::from_str(r#"{"action":"start","source":"microphone","recordAudio":true}"#)
            .unwrap();
    assert!(matches!(
        request,
        Request::Start {
            record_audio: true,
            ..
        }
    ));
}
