use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::gdb::eval::batch_evaluate_expressions_inner;
use crate::gdb::target::{
    continue_target_inner, emit_watch_step, interrupt_target_inner,
    target_state_has_async_confirmation,
};
use crate::state::GdbProcessState;
use crate::types::{GdbLogEvent, WatchPollRequest, WatchPollResult};
use crate::utils::process::check_child_alive;
use crate::utils::time::timestamp_ms;

#[tauri::command]
pub fn watch_poll(
    request: WatchPollRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<WatchPollResult, String> {
    let _watch_guard = match state.watch_poll_lock.try_lock() {
        Ok(guard) => guard,
        Err(_) => return Err("Watch poll is already running".to_string()),
    };

    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;

    {
        let mut guard = state.child.lock().map_err(|e| e.to_string())?;
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return Err("GDB is not running".to_string());
            }
        } else {
            return Err("GDB is not running".to_string());
        }
    }

    if request.expressions.is_empty() {
        return Err("Expression list is empty".to_string());
    }
    if request.expressions.len() > 32 {
        return Err("Too many expressions (max 32)".to_string());
    }

    let timeout = request.timeout_ms.unwrap_or(500);
    let target_state_before = state
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let mut resumed = false;
    let mut warning: Option<String> = None;
    let run_delay = request.run_before_halt_ms.unwrap_or(100);

    {
        let _ = app.emit(
            "gdb-log-batch",
            &[GdbLogEvent {
                stream: "octolink".to_string(),
                line: format!(
                    "[watch] poll mode={} exprs={} run_delay={}ms",
                    request.mode,
                    request.expressions.len(),
                    run_delay
                ),
                timestamp_ms: timestamp_ms(),
            }],
        );
    }

    let poll_start = timestamp_ms();
    let running_seq_before = *state
        .target_running_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let stopped_seq_before = *state
        .target_stopped_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut steps: Vec<String> = vec!["poll_start".to_string()];

    emit_watch_step(
        &app,
        &format!(
            "poll_start running_seq={} stopped_seq={} state='{}'",
            running_seq_before, stopped_seq_before, target_state_before
        ),
    );

    macro_rules! build_result {
        ($mode:expr, $before:expr, $resumed:expr, $batch:expr, $warn:expr, $err:expr, $steps:expr) => {{
            WatchPollResult {
                mode: $mode.to_string(),
                target_state_before: $before,
                target_state_after: state
                    .target_state
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone(),
                resumed: $resumed,
                batch: $batch,
                warning: $warn,
                error: $err,
                elapsed_ms: timestamp_ms() - poll_start,
                steps: $steps,
                running_seq_before,
                running_seq_after: *state
                    .target_running_seq
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()),
                stopped_seq_before,
                stopped_seq_after: *state
                    .target_stopped_seq
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()),
            }
        }};
    }

    let result = match request.mode.as_str() {
        "halted_snapshot" => {
            if !target_state_has_async_confirmation(&state, "stopped", "gdb_async_stopped") {
                return Ok(build_result!(
                    &request.mode,
                    target_state_before,
                    false,
                    None,
                    None,
                    Some(
                        "Target is not confirmed stopped; refusing stopped-only snapshot."
                            .to_string()
                    ),
                    steps
                ));
            }
            steps.push("batch_read".to_string());
            let batch =
                batch_evaluate_expressions_inner(&request.expressions, timeout, &state, Some(&app));
            steps.push("poll_done".to_string());
            build_result!(
                &request.mode,
                target_state_before,
                false,
                Some(batch),
                warning,
                None,
                steps
            )
        }
        "sample_running" => {
            if target_state_before != "running" {
                steps.push("resume_before_sample_start".to_string());
                emit_watch_step(&app, "continue_start (pre-sample)");
                if let Err(e) = continue_target_inner(&app, &state, false) {
                    steps.push("resume_before_sample_failed".to_string());
                    return Ok(build_result!(
                        &request.mode,
                        target_state_before,
                        false,
                        None,
                        None,
                        Some(format!("Resume before sample failed: {}", e)),
                        steps
                    ));
                }
                steps.push("running_confirmed_before_sample".to_string());
            } else {
                steps.push("already_running_before_sample".to_string());
            }

            steps.push(format!("ran_for_{}ms", run_delay));
            emit_watch_step(&app, &format!("ran_for_{}ms", run_delay));
            std::thread::sleep(Duration::from_millis(run_delay));

            steps.push("halt_start".to_string());
            emit_watch_step(&app, "halt_start");
            match interrupt_target_inner(&app, &state, false) {
                Ok(()) => {
                    let seq = *state
                        .target_stopped_seq
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    steps.push("halt_confirmed_by_gdb_stopped_event".to_string());
                    emit_watch_step(&app, &format!("halt_confirmed stopped_seq={}", seq));
                }
                Err(e) => {
                    steps.push("halt_failed_no_fresh_stopped".to_string());
                    emit_watch_step(&app, &format!("halt_failed: {}", e));
                    return Ok(build_result!(
                        &request.mode,
                        target_state_before,
                        false,
                        None,
                        None,
                        Some(format!("Halt failed — {}", e)),
                        steps
                    ));
                }
            }

            steps.push("batch_read_start".to_string());
            emit_watch_step(&app, "batch_read_start");
            let batch =
                batch_evaluate_expressions_inner(&request.expressions, timeout, &state, Some(&app));
            steps.push("batch_read_done".to_string());

            for r in &batch.results {
                emit_watch_step(
                    &app,
                    &format!(
                        "expr {} {}",
                        r.expression,
                        if r.success {
                            format!("value={:?}", r.value)
                        } else {
                            format!("error={:?}", r.error)
                        }
                    ),
                );
            }

            if batch.error_count > 0 {
                warning = Some(format!(
                    "{} of {} expressions failed; see per-variable errors.",
                    batch.error_count,
                    batch.results.len()
                ));
            }

            steps.push("resume_after_read_start".to_string());
            emit_watch_step(&app, "resume_after_read_start");
            match continue_target_inner(&app, &state, false) {
                Ok(()) => {
                    let seq = *state
                        .target_running_seq
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    steps.push("resume_after_read_confirmed".to_string());
                    emit_watch_step(&app, &format!("resume_confirmed running_seq={}", seq));
                    resumed = true;
                }
                Err(e) => {
                    steps.push("resume_after_read_failed".to_string());
                    emit_watch_step(&app, &format!("resume_failed: {}", e));
                    warning = Some(format!("Resume after read failed: {}", e));
                }
            }

            steps.push("poll_done".to_string());
            build_result!(
                &request.mode,
                target_state_before,
                resumed,
                Some(batch),
                warning,
                None,
                steps
            )
        }
        "halt_read_resume" => {
            let was_running = target_state_before == "running";
            if !target_state_has_async_confirmation(&state, "stopped", "gdb_async_stopped") {
                if let Err(error) = interrupt_target_inner(&app, &state, false) {
                    return Ok(build_result!(
                        &request.mode,
                        target_state_before,
                        false,
                        None,
                        None,
                        Some(format!("Halt failed: {error}")),
                        steps
                    ));
                }
                steps.push("interrupted".to_string());
            }
            steps.push("batch_read".to_string());
            let batch =
                batch_evaluate_expressions_inner(&request.expressions, timeout, &state, Some(&app));
            steps.push("batch_read_done".to_string());
            if was_running {
                match continue_target_inner(&app, &state, false) {
                    Ok(()) => {
                        resumed = true;
                        steps.push("resumed".to_string());
                    }
                    Err(error) => warning = Some(format!("Resume failed: {error}")),
                }
            }
            steps.push("poll_done".to_string());
            build_result!(
                &request.mode,
                target_state_before,
                resumed,
                Some(batch),
                warning,
                None,
                steps
            )
        }
        "running_read" => {
            warning = Some(
                "Running read is experimental and may not work with GDB expression evaluation."
                    .to_string(),
            );
            steps.push("batch_read".to_string());
            let batch =
                batch_evaluate_expressions_inner(&request.expressions, timeout, &state, Some(&app));
            steps.push("poll_done".to_string());
            build_result!(
                &request.mode,
                target_state_before,
                false,
                Some(batch),
                warning,
                None,
                steps
            )
        }
        "openocd_memory_sample" => {
            return Err(
                "openocd_memory_sample mode should use openocd_sample_memory command directly"
                    .to_string(),
            );
        }
        _ => {
            return Err(format!("Unknown watch mode: {}", request.mode));
        }
    };

    Ok(result)
}
