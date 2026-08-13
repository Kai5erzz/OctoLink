//! Deterministic, local execution of Agent-authored debug flows.
//!
//! The Agent submits a small declarative document.  OctoLink validates the
//! complete document before starting a worker, then executes it locally while
//! the MCP client is free to do other work (or is temporarily unavailable).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::sync::{MutexGuard, TryLockError};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::gdb::eval::evaluate_expression_inner;
use crate::gdb::target::{
    continue_target_inner, interrupt_target_inner, target_state_has_async_confirmation,
};
use crate::session_control::{DebugJob, DebugSessionControlState};
use crate::state::GdbProcessState;
use crate::utils::time::timestamp_ms;

pub const SCHEMA_VERSION: &str = "octolink.debug-flow/v1";
const MAX_STEPS: usize = 128;
const MAX_EXPRESSIONS_PER_READ: usize = 32;
const MAX_EXPRESSION_BYTES: usize = 256;
const HARD_MAX_DURATION_MS: u64 = 10 * 60 * 1000;
const HARD_MAX_READS: u32 = 10_000;
const HARD_MAX_AUDIT_EVENTS: usize = 2_048;
const MIN_POLL_INTERVAL_MS: u64 = 20;
const MAX_RUN_HISTORY: usize = 64;
const FLOW_LOCK_ACQUIRE_TIMEOUT_MS: u64 = 5_000;
const MIN_TARGET_CONTROL_TIMEOUT_MS: u64 = 5_000;

fn default_flow_duration_ms() -> u64 {
    60_000
}
fn default_max_reads() -> u32 {
    2_048
}
fn default_max_audit_events() -> usize {
    1_024
}
fn default_step_timeout_ms() -> u64 {
    5_000
}
fn default_poll_interval_ms() -> u64 {
    100
}
fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DebugFlowDocument {
    pub schema_version: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub limits: DebugFlowLimits,
    pub steps: Vec<DebugFlowStep>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DebugFlowLimits {
    #[serde(default = "default_flow_duration_ms")]
    pub max_duration_ms: u64,
    #[serde(default = "default_max_reads")]
    pub max_reads: u32,
    #[serde(default = "default_max_audit_events")]
    pub max_audit_events: usize,
}

impl Default for DebugFlowLimits {
    fn default() -> Self {
        Self {
            max_duration_ms: default_flow_duration_ms(),
            max_reads: default_max_reads(),
            max_audit_events: default_max_audit_events(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugFlowStep {
    pub id: String,
    /// Time since flow start. Scheduled timestamps must be monotonic.
    #[serde(default)]
    pub at_ms: Option<u64>,
    #[serde(default = "default_step_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(flatten)]
    pub action: DebugFlowAction,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DebugFlowAction {
    Read {
        expressions: Vec<String>,
        #[serde(default)]
        halt_if_running: bool,
        #[serde(default = "default_true")]
        resume_after: bool,
    },
    WaitUntil {
        expression: String,
        comparison: Comparison,
        value: f64,
        #[serde(default = "default_poll_interval_ms")]
        poll_interval_ms: u64,
        #[serde(default = "default_true")]
        halt_if_running: bool,
        /// When true, each non-matching intrusive sample resumes the MCU.
        #[serde(default = "default_true")]
        resume_between_polls: bool,
        /// When true, a matching intrusive sample leaves the MCU halted.
        #[serde(default = "default_true")]
        stop_on_match: bool,
        #[serde(default = "default_true")]
        fail_on_timeout: bool,
    },
    Halt,
    Continue,
    Delay {
        duration_ms: u64,
    },
    Log {
        message: String,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Comparison {
    Eq,
    Ne,
    Gt,
    Gte,
    Lt,
    Lte,
}

impl Comparison {
    fn matches(self, actual: f64, expected: f64) -> bool {
        let epsilon = 1e-9_f64.max(expected.abs() * 1e-9);
        match self {
            Self::Eq => (actual - expected).abs() <= epsilon,
            Self::Ne => (actual - expected).abs() > epsilon,
            Self::Gt => actual > expected,
            Self::Gte => actual >= expected,
            Self::Lt => actual < expected,
            Self::Lte => actual <= expected,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompiledDebugFlow {
    pub document: DebugFlowDocument,
    pub required_authorization: String,
    pub estimated_max_reads: u32,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugFlowAuditEvent {
    pub sequence: u64,
    pub timestamp_ms: u128,
    pub elapsed_ms: u64,
    pub step_id: Option<String>,
    pub event: String,
    pub success: bool,
    pub detail: Value,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugFlowRunSnapshot {
    pub job_id: String,
    pub flow_name: String,
    pub status: String,
    pub current_step_id: Option<String>,
    pub started_at_ms: u128,
    pub finished_at_ms: Option<u128>,
    pub reads_used: u32,
    pub audit_truncated: bool,
    pub audit: Vec<DebugFlowAuditEvent>,
}

struct ActiveRun {
    snapshot: DebugFlowRunSnapshot,
    cancel: Arc<AtomicBool>,
    max_audit_events: usize,
}

#[derive(Default)]
pub struct DebugFlowState {
    runs: Mutex<HashMap<String, ActiveRun>>,
}

impl DebugFlowState {
    fn insert(&self, job_id: &str, flow: &CompiledDebugFlow, cancel: Arc<AtomicBool>) {
        let snapshot = DebugFlowRunSnapshot {
            job_id: job_id.to_string(),
            flow_name: flow.document.name.clone(),
            status: "queued".to_string(),
            current_step_id: None,
            started_at_ms: timestamp_ms(),
            finished_at_ms: None,
            reads_used: 0,
            audit_truncated: false,
            audit: Vec::new(),
        };
        let mut runs = self.runs.lock().unwrap_or_else(|e| e.into_inner());
        if runs.len() >= MAX_RUN_HISTORY {
            let mut finished = runs
                .iter()
                .filter_map(|(id, run)| run.snapshot.finished_at_ms.map(|at| (at, id.clone())))
                .collect::<Vec<_>>();
            finished.sort_by_key(|(at, _)| *at);
            let remove_count = runs.len().saturating_sub(MAX_RUN_HISTORY - 1);
            for (_, id) in finished.into_iter().take(remove_count) {
                runs.remove(&id);
            }
        }
        runs.insert(
            job_id.to_string(),
            ActiveRun {
                snapshot,
                cancel,
                max_audit_events: flow.document.limits.max_audit_events,
            },
        );
    }

    pub fn snapshot(&self, job_id: &str) -> Option<DebugFlowRunSnapshot> {
        self.runs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(job_id)
            .map(|run| run.snapshot.clone())
    }

    pub fn cancel(
        &self,
        job_id: &str,
        connection_id: &str,
        jobs: &DebugSessionControlState,
    ) -> Result<(), String> {
        let job = jobs
            .get_job(job_id)
            .ok_or_else(|| format!("Debug flow job '{job_id}' was not found."))?;
        if job.kind != "debug_flow" {
            return Err(format!("Job '{job_id}' is not a debug flow."));
        }
        if job.owner_connection_id.as_deref() != Some(connection_id) {
            jobs.require_lease(connection_id, "allow_halt").map_err(|_| {
                "Only the starting MCP connection or a newly authorized allow_halt lease holder may cancel this flow."
                    .to_string()
            })?;
        }
        let runs = self
            .runs
            .lock()
            .map_err(|e| format!("Debug flow state lock failed: {e}"))?;
        let run = runs
            .get(job_id)
            .ok_or_else(|| format!("Debug flow run '{job_id}' was not found."))?;
        run.cancel.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn mutate(&self, job_id: &str, f: impl FnOnce(&mut ActiveRun)) {
        if let Some(run) = self
            .runs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_mut(job_id)
        {
            f(run);
        }
    }

    fn audit(
        &self,
        job_id: &str,
        start: Instant,
        step_id: Option<&str>,
        event: &str,
        success: bool,
        detail: Value,
    ) {
        self.mutate(job_id, |run| {
            let sequence = run
                .snapshot
                .audit
                .last()
                .map(|item| item.sequence + 1)
                .unwrap_or(1);
            if run.snapshot.audit.len() >= run.max_audit_events {
                run.snapshot.audit_truncated = true;
                return;
            }
            run.snapshot.audit.push(DebugFlowAuditEvent {
                sequence,
                timestamp_ms: timestamp_ms(),
                elapsed_ms: start.elapsed().as_millis() as u64,
                step_id: step_id.map(str::to_string),
                event: event.to_string(),
                success,
                detail,
            });
        });
    }
}

pub fn validate_flow_value(value: &Value) -> Result<CompiledDebugFlow, Vec<String>> {
    validate_raw_shape(value)?;
    let document: DebugFlowDocument =
        serde_json::from_value(value.clone()).map_err(|error| vec![format!("schema: {error}")])?;
    compile_flow(document)
}

fn validate_raw_shape(value: &Value) -> Result<(), Vec<String>> {
    let Some(object) = value.as_object() else {
        return Err(vec!["schema: flow must be an object".to_string()]);
    };
    let root_allowed = ["schemaVersion", "name", "description", "limits", "steps"];
    let mut errors = Vec::new();
    for key in object
        .keys()
        .filter(|key| !root_allowed.contains(&key.as_str()))
    {
        errors.push(format!("schema: unknown field `{key}`"));
    }
    if let Some(steps) = object.get("steps").and_then(Value::as_array) {
        for (index, step) in steps.iter().enumerate() {
            let Some(step) = step.as_object() else {
                continue;
            };
            let common = ["id", "atMs", "timeoutMs", "kind"];
            let action_fields: &[&str] = match step.get("kind").and_then(Value::as_str) {
                Some("read") => &["expressions", "haltIfRunning", "resumeAfter"],
                Some("waitUntil") => &[
                    "expression",
                    "comparison",
                    "value",
                    "pollIntervalMs",
                    "haltIfRunning",
                    "resumeBetweenPolls",
                    "stopOnMatch",
                    "failOnTimeout",
                ],
                Some("delay") => &["durationMs"],
                Some("log") => &["message"],
                Some("halt" | "continue") => &[],
                _ => &[],
            };
            for key in step.keys().filter(|key| {
                !common.contains(&key.as_str()) && !action_fields.contains(&key.as_str())
            }) {
                errors.push(format!("schema: steps[{index}] has unknown field `{key}`"));
            }
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

pub fn flow_requires_halt(value: &Value) -> bool {
    validate_flow_value(value)
        .map(|flow| flow.required_authorization == "allow_halt")
        .unwrap_or(true)
}

pub fn compile_flow(document: DebugFlowDocument) -> Result<CompiledDebugFlow, Vec<String>> {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    if document.schema_version != SCHEMA_VERSION {
        errors.push(format!("schemaVersion must be '{SCHEMA_VERSION}'"));
    }
    if document.name.trim().is_empty() || document.name.len() > 120 {
        errors.push("name must contain 1-120 characters".to_string());
    }
    if document.steps.is_empty() || document.steps.len() > MAX_STEPS {
        errors.push(format!("steps must contain 1-{MAX_STEPS} entries"));
    }
    if document.limits.max_duration_ms == 0
        || document.limits.max_duration_ms > HARD_MAX_DURATION_MS
    {
        errors.push(format!(
            "limits.maxDurationMs must be 1-{HARD_MAX_DURATION_MS}"
        ));
    }
    if document.limits.max_reads == 0 || document.limits.max_reads > HARD_MAX_READS {
        errors.push(format!("limits.maxReads must be 1-{HARD_MAX_READS}"));
    }
    if document.limits.max_audit_events == 0
        || document.limits.max_audit_events > HARD_MAX_AUDIT_EVENTS
    {
        errors.push(format!(
            "limits.maxAuditEvents must be 1-{HARD_MAX_AUDIT_EVENTS}"
        ));
    }

    let mut ids = std::collections::HashSet::new();
    let mut last_at = 0;
    let mut estimated_reads = 0u32;
    let mut requires_halt = false;
    for (index, step) in document.steps.iter().enumerate() {
        let label = format!("steps[{index}]");
        if step.id.trim().is_empty() || step.id.len() > 80 {
            errors.push(format!("{label}.id must contain 1-80 characters"));
        }
        if !ids.insert(step.id.clone()) {
            errors.push(format!("duplicate step id '{}'", step.id));
        }
        if step.timeout_ms == 0 || step.timeout_ms > document.limits.max_duration_ms {
            errors.push(format!("{label}.timeoutMs is outside the flow limit"));
        }
        if let Some(at) = step.at_ms {
            if at < last_at {
                errors.push(format!("{label}.atMs must not move backwards"));
            }
            if at > document.limits.max_duration_ms {
                errors.push(format!("{label}.atMs exceeds maxDurationMs"));
            }
            last_at = at;
        }
        match &step.action {
            DebugFlowAction::Read {
                expressions,
                halt_if_running,
                ..
            } => {
                validate_expressions(expressions, &label, &mut errors);
                if *halt_if_running && step.timeout_ms < MIN_TARGET_CONTROL_TIMEOUT_MS {
                    errors.push(format!(
                        "{label}.timeoutMs must be at least {MIN_TARGET_CONTROL_TIMEOUT_MS} when haltIfRunning is true"
                    ));
                }
                estimated_reads = estimated_reads.saturating_add(expressions.len() as u32);
                requires_halt |= *halt_if_running;
            }
            DebugFlowAction::WaitUntil {
                expression,
                poll_interval_ms,
                halt_if_running,
                ..
            } => {
                validate_expressions(std::slice::from_ref(expression), &label, &mut errors);
                if *poll_interval_ms < MIN_POLL_INTERVAL_MS || *poll_interval_ms > step.timeout_ms {
                    errors.push(format!(
                        "{label}.pollIntervalMs must be {MIN_POLL_INTERVAL_MS}..=timeoutMs"
                    ));
                } else {
                    estimated_reads = estimated_reads
                        .saturating_add((step.timeout_ms / *poll_interval_ms + 1) as u32);
                }
                if *halt_if_running && step.timeout_ms < MIN_TARGET_CONTROL_TIMEOUT_MS {
                    errors.push(format!(
                        "{label}.timeoutMs must be at least {MIN_TARGET_CONTROL_TIMEOUT_MS} when haltIfRunning is true"
                    ));
                }
                requires_halt |= *halt_if_running;
            }
            DebugFlowAction::Halt | DebugFlowAction::Continue => {
                if step.timeout_ms < MIN_TARGET_CONTROL_TIMEOUT_MS {
                    errors.push(format!(
                        "{label}.timeoutMs must be at least {MIN_TARGET_CONTROL_TIMEOUT_MS} for target control"
                    ));
                }
                requires_halt = true;
            }
            DebugFlowAction::Delay { duration_ms } if *duration_ms > step.timeout_ms => {
                errors.push(format!("{label}.durationMs exceeds timeoutMs"))
            }
            DebugFlowAction::Log { message }
                if message.trim().is_empty() || message.len() > 500 =>
            {
                errors.push(format!("{label}.message must contain 1-500 characters"))
            }
            _ => {}
        }
    }
    if estimated_reads > document.limits.max_reads {
        errors.push(format!(
            "worst-case reads ({estimated_reads}) exceed limits.maxReads ({})",
            document.limits.max_reads
        ));
    }
    if !requires_halt {
        warnings.push(
            "This flow never halts a running MCU; reads require the target to already be stopped."
                .to_string(),
        );
    }
    if errors.is_empty() {
        Ok(CompiledDebugFlow {
            document,
            required_authorization: if requires_halt {
                "allow_halt"
            } else {
                "observe_only"
            }
            .to_string(),
            estimated_max_reads: estimated_reads,
            warnings,
        })
    } else {
        Err(errors)
    }
}

fn validate_expressions(expressions: &[String], label: &str, errors: &mut Vec<String>) {
    if expressions.is_empty() || expressions.len() > MAX_EXPRESSIONS_PER_READ {
        errors.push(format!(
            "{label}.expressions must contain 1-{MAX_EXPRESSIONS_PER_READ} entries"
        ));
    }
    for expression in expressions {
        if expression.trim().is_empty()
            || expression.len() > MAX_EXPRESSION_BYTES
            || expression.contains(['\n', '\r'])
        {
            errors.push(format!(
                "{label} contains an empty, multiline, or oversized expression"
            ));
        } else if let Err(reason) = validate_read_only_expression(expression) {
            errors.push(format!(
                "{label} expression '{expression}' is not read-only: {reason}"
            ));
        }
    }
}

fn validate_read_only_expression(expression: &str) -> Result<(), &'static str> {
    let expression = expression.trim();
    if expression.chars().any(char::is_whitespace) {
        return Err("whitespace and compound expressions are forbidden");
    }
    let chars = expression.chars().collect::<Vec<_>>();
    let mut index = 0usize;
    if chars.get(index) == Some(&'$') {
        index += 1;
    }
    parse_identifier(&chars, &mut index)?;
    while index < chars.len() {
        match chars[index] {
            '.' => {
                index += 1;
                parse_identifier(&chars, &mut index)?;
            }
            _ => {
                return Err(
                    "only scalar symbols, registers, and direct field access are allowed in v1",
                )
            }
        }
    }
    Ok(())
}

fn parse_identifier(chars: &[char], index: &mut usize) -> Result<(), &'static str> {
    let Some(first) = chars.get(*index) else {
        return Err("a symbol or register name is required");
    };
    if !(*first == '_' || first.is_alphabetic()) {
        return Err("identifiers must begin with a letter or underscore");
    }
    *index += 1;
    while chars
        .get(*index)
        .is_some_and(|ch| *ch == '_' || ch.is_alphanumeric())
    {
        *index += 1;
    }
    Ok(())
}

pub fn start_flow_job(
    app: &AppHandle,
    owner_connection_id: String,
    flow: CompiledDebugFlow,
) -> Result<DebugJob, String> {
    let jobs = app.state::<DebugSessionControlState>();
    let job = jobs.create_job("debug_flow", Some(owner_connection_id))?;
    let cancel = Arc::new(AtomicBool::new(false));
    app.state::<DebugFlowState>()
        .insert(&job.id, &flow, cancel.clone());
    let app_clone = app.clone();
    let job_id = job.id.clone();
    thread::spawn(move || execute_production_flow(&app_clone, &job_id, flow, cancel));
    Ok(job)
}

fn execute_production_flow(
    app: &AppHandle,
    job_id: &str,
    flow: CompiledDebugFlow,
    cancel: Arc<AtomicBool>,
) {
    let flow_state = app.state::<DebugFlowState>();
    let jobs = app.state::<DebugSessionControlState>();
    flow_state.mutate(job_id, |run| run.snapshot.status = "running".to_string());
    jobs.update_job(
        job_id,
        "running",
        "execute",
        1,
        "Debug flow is running locally.",
        None,
    );
    let mut reads_used = 0u32;
    let mut failure: Option<String> = None;
    let gdb_state = app.state::<GdbProcessState>();
    let lock_started = Instant::now();
    let _flow_command_lock = match acquire_command_lock(
        &gdb_state.command_lock,
        lock_started + Duration::from_millis(FLOW_LOCK_ACQUIRE_TIMEOUT_MS),
        &cancel,
    ) {
        Ok(lock) => Some(lock),
        Err(error) => {
            failure = Some(error);
            None
        }
    };
    let started = Instant::now();
    flow_state.audit(
        job_id,
        started,
        None,
        "flow_started",
        failure.is_none(),
        json!({ "schemaVersion": SCHEMA_VERSION, "gdbChannelAcquired": failure.is_none() }),
    );
    for (index, step) in flow.document.steps.iter().enumerate() {
        if failure.is_some() {
            break;
        }
        if let Err(error) = check_budget(&flow, started, &cancel, reads_used) {
            failure = Some(error);
            break;
        }
        if let Some(at_ms) = step.at_ms {
            if let Err(error) = interruptible_wait(
                Duration::from_millis(at_ms.saturating_sub(started.elapsed().as_millis() as u64)),
                &cancel,
                started,
                flow.document.limits.max_duration_ms,
            ) {
                failure = Some(error);
                break;
            }
        }
        flow_state.mutate(job_id, |run| {
            run.snapshot.current_step_id = Some(step.id.clone())
        });
        let progress = ((index * 95) / flow.document.steps.len()).min(95) as u8 + 2;
        jobs.update_job(
            job_id,
            "running",
            &step.id,
            progress,
            format!("Executing step '{}'.", step.id),
            None,
        );
        flow_state.audit(
            job_id,
            started,
            Some(&step.id),
            "step_started",
            true,
            json!({ "kind": action_name(&step.action) }),
        );
        match execute_step(
            app,
            &flow,
            step,
            started,
            &cancel,
            &mut reads_used,
            |event, success, detail| {
                flow_state.audit(job_id, started, Some(&step.id), event, success, detail);
            },
        ) {
            Ok(()) => {
                if let Err(error) = check_budget(&flow, started, &cancel, reads_used) {
                    flow_state.audit(
                        job_id,
                        started,
                        Some(&step.id),
                        "step_failed",
                        false,
                        json!({ "error": error }),
                    );
                    failure = Some(format!("Step '{}': {error}", step.id));
                    break;
                }
                flow_state.audit(
                    job_id,
                    started,
                    Some(&step.id),
                    "step_completed",
                    true,
                    json!({}),
                )
            }
            Err(error) => {
                flow_state.audit(
                    job_id,
                    started,
                    Some(&step.id),
                    "step_failed",
                    false,
                    json!({ "error": error }),
                );
                failure = Some(format!("Step '{}': {error}", step.id));
                break;
            }
        }
        flow_state.mutate(job_id, |run| run.snapshot.reads_used = reads_used);
    }

    let cancelled = cancel.load(Ordering::Relaxed);
    let (status, message) = if cancelled {
        ("cancelled", "Debug flow cancelled.")
    } else if failure.is_some() {
        ("failed", "Debug flow failed.")
    } else {
        ("succeeded", "Debug flow completed.")
    };
    flow_state.audit(
        job_id,
        started,
        None,
        "flow_finished",
        failure.is_none() && !cancelled,
        json!({ "status": status, "error": failure }),
    );
    flow_state.mutate(job_id, |run| {
        run.snapshot.status = status.to_string();
        run.snapshot.current_step_id = None;
        run.snapshot.finished_at_ms = Some(timestamp_ms());
        run.snapshot.reads_used = reads_used;
    });
    let snapshot = flow_state.snapshot(job_id);
    jobs.finish_job(
        job_id,
        status,
        message,
        snapshot.as_ref().and_then(|s| serde_json::to_value(s).ok()),
        failure,
        Vec::new(),
    );
}

fn execute_step(
    app: &AppHandle,
    flow: &CompiledDebugFlow,
    step: &DebugFlowStep,
    started: Instant,
    cancel: &AtomicBool,
    reads_used: &mut u32,
    mut audit: impl FnMut(&str, bool, Value),
) -> Result<(), String> {
    let step_started = Instant::now();
    let flow_deadline = started + Duration::from_millis(flow.document.limits.max_duration_ms);
    let step_deadline = (step_started + Duration::from_millis(step.timeout_ms)).min(flow_deadline);
    match &step.action {
        DebugFlowAction::Read {
            expressions,
            halt_if_running,
            resume_after,
        } => {
            let values = sample_expressions(
                app,
                expressions,
                *halt_if_running,
                *resume_after,
                step_deadline,
                cancel,
                reads_used,
                flow.document.limits.max_reads,
            )?;
            audit("values_read", true, json!({ "values": values }));
        }
        DebugFlowAction::WaitUntil {
            expression,
            comparison,
            value,
            poll_interval_ms,
            halt_if_running,
            resume_between_polls,
            stop_on_match,
            fail_on_timeout,
        } => {
            let step_initially_running = target_is_running(app);
            let mut matched = false;
            let run_condition = (|| -> Result<(), String> {
                while Instant::now() < step_deadline {
                    check_budget(flow, started, cancel, *reads_used)?;
                    let raw = sample_expressions(
                        app,
                        std::slice::from_ref(expression),
                        *halt_if_running,
                        false,
                        step_deadline,
                        cancel,
                        reads_used,
                        flow.document.limits.max_reads,
                    )?;
                    let text = raw
                        .first()
                        .and_then(|item| item.get("value"))
                        .and_then(Value::as_str)
                        .ok_or_else(|| "condition expression returned no value".to_string())?;
                    let actual = parse_numeric(text)
                        .ok_or_else(|| format!("condition value '{text}' is not numeric"))?;
                    matched = comparison.matches(actual, *value);
                    audit(
                        "condition_sampled",
                        true,
                        json!({ "expression": expression, "actual": actual, "comparison": comparison, "expected": value, "matched": matched }),
                    );
                    if step_initially_running
                        && ((!matched && *resume_between_polls) || (matched && !*stop_on_match))
                    {
                        ensure_target_control_budget(step_deadline, cancel)?;
                        resume_target(app)?;
                    }
                    if matched {
                        break;
                    }
                    let remaining = step_deadline.saturating_duration_since(Instant::now());
                    interruptible_wait(
                        Duration::from_millis(*poll_interval_ms).min(remaining),
                        cancel,
                        started,
                        flow.document.limits.max_duration_ms,
                    )?;
                }
                Ok(())
            })();
            if step_initially_running && (!matched || !*stop_on_match) {
                if let Err(resume_error) = resume_target(app) {
                    let original_error = run_condition
                        .as_ref()
                        .err()
                        .cloned()
                        .unwrap_or_else(|| "condition finished without a match".to_string());
                    return Err(format!(
                        "{}; additionally failed to restore the running target: {resume_error}",
                        original_error
                    ));
                }
            }
            run_condition?;
            if !matched && *fail_on_timeout {
                return Err(format!(
                    "condition did not match within {} ms",
                    step.timeout_ms
                ));
            }
            audit("condition_finished", matched, json!({ "matched": matched }));
        }
        DebugFlowAction::Halt => {
            ensure_target_control_budget(step_deadline, cancel)?;
            halt_target(app)?;
            audit("target_halted", true, json!({}));
        }
        DebugFlowAction::Continue => {
            ensure_target_control_budget(step_deadline, cancel)?;
            resume_target(app)?;
            audit("target_continued", true, json!({}));
        }
        DebugFlowAction::Delay { duration_ms } => interruptible_wait(
            Duration::from_millis(*duration_ms),
            cancel,
            started,
            flow.document.limits.max_duration_ms,
        )?,
        DebugFlowAction::Log { message } => audit("log", true, json!({ "message": message })),
    }
    Ok(())
}

fn sample_expressions(
    app: &AppHandle,
    expressions: &[String],
    halt_if_running: bool,
    resume_after: bool,
    deadline: Instant,
    cancel: &AtomicBool,
    reads_used: &mut u32,
    max_reads: u32,
) -> Result<Vec<Value>, String> {
    let state = app.state::<GdbProcessState>();
    let observed_state = state
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let was_running = observed_state == "running";
    let stopped_confirmed =
        target_state_has_async_confirmation(&state, "stopped", "gdb_async_stopped");
    if sample_requires_confirmed_halt(stopped_confirmed, halt_if_running, &observed_state)? {
        ensure_target_control_budget(deadline, cancel)?;
        interrupt_target_inner(app, &state, false)?;
    }
    let mut values = Vec::with_capacity(expressions.len());
    for expression in expressions {
        if *reads_used >= max_reads {
            return restore_after_sample_error(
                app,
                &state,
                was_running && resume_after,
                "flow maxReads exceeded".to_string(),
            );
        }
        if cancel.load(Ordering::Relaxed) {
            return restore_after_sample_error(
                app,
                &state,
                was_running && resume_after,
                "cancelled".to_string(),
            );
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return restore_after_sample_error(
                app,
                &state,
                was_running && resume_after,
                "step timeout exceeded".to_string(),
            );
        }
        let per_read_timeout = (remaining.as_millis() as u64).clamp(1, 3_000);
        *reads_used = reads_used.saturating_add(1);
        let result =
            evaluate_expression_inner(expression, per_read_timeout, &state, Some(app), false);
        if !result.success {
            return restore_after_sample_error(
                app,
                &state,
                was_running && resume_after,
                format!(
                    "failed to read '{}': {}",
                    expression,
                    result.error.unwrap_or_else(|| "unknown error".to_string())
                ),
            );
        }
        values.push(json!({ "expression": expression, "value": result.value }));
    }
    if was_running && resume_after {
        continue_target_inner(app, &state, false)?;
    }
    Ok(values)
}

fn sample_requires_confirmed_halt(
    stopped_confirmed: bool,
    halt_if_running: bool,
    observed_state: &str,
) -> Result<bool, String> {
    if stopped_confirmed {
        Ok(false)
    } else if halt_if_running {
        Ok(true)
    } else {
        Err(format!(
            "target is not confirmed stopped (cached state is '{observed_state}') and haltIfRunning is false"
        ))
    }
}

fn acquire_command_lock<'a>(
    lock: &'a Mutex<()>,
    deadline: Instant,
    cancel: &AtomicBool,
) -> Result<MutexGuard<'a, ()>, String> {
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled while waiting for the GDB command lock".to_string());
        }
        if Instant::now() >= deadline {
            return Err("step timeout while waiting for the GDB command lock".to_string());
        }
        match lock.try_lock() {
            Ok(guard) => return Ok(guard),
            Err(TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(5)),
            Err(TryLockError::Poisoned(error)) => {
                return Err(format!("GDB command lock failed: {error}"))
            }
        }
    }
}

fn restore_after_sample_error(
    app: &AppHandle,
    state: &GdbProcessState,
    should_resume: bool,
    error: String,
) -> Result<Vec<Value>, String> {
    if should_resume {
        if let Err(resume_error) = continue_target_inner(app, state, false) {
            return Err(format!(
                "{error}; additionally failed to restore the running target: {resume_error}"
            ));
        }
    }
    Err(error)
}

fn ensure_target_control_budget(deadline: Instant, cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) {
        return Err("cancelled".to_string());
    }
    if deadline.saturating_duration_since(Instant::now())
        < Duration::from_millis(MIN_TARGET_CONTROL_TIMEOUT_MS)
    {
        return Err(format!(
            "less than {MIN_TARGET_CONTROL_TIMEOUT_MS} ms remains for bounded target control"
        ));
    }
    Ok(())
}

fn halt_target(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<GdbProcessState>();
    interrupt_target_inner(app, &state, false)
}

fn resume_target(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<GdbProcessState>();
    if target_state_has_async_confirmation(&state, "running", "gdb_async_running") {
        return Ok(());
    }
    continue_target_inner(app, &state, false)
}

fn target_is_running(app: &AppHandle) -> bool {
    app.state::<GdbProcessState>()
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_str()
        == "running"
}

fn check_budget(
    flow: &CompiledDebugFlow,
    started: Instant,
    cancel: &AtomicBool,
    reads_used: u32,
) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) {
        return Err("cancelled".to_string());
    }
    if started.elapsed() >= Duration::from_millis(flow.document.limits.max_duration_ms) {
        return Err("flow maxDurationMs exceeded".to_string());
    }
    if reads_used > flow.document.limits.max_reads {
        return Err("flow maxReads exceeded".to_string());
    }
    Ok(())
}

fn interruptible_wait(
    duration: Duration,
    cancel: &AtomicBool,
    started: Instant,
    max_duration_ms: u64,
) -> Result<(), String> {
    let wait_started = Instant::now();
    while wait_started.elapsed() < duration {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".to_string());
        }
        if started.elapsed() >= Duration::from_millis(max_duration_ms) {
            return Err("flow maxDurationMs exceeded".to_string());
        }
        thread::sleep(
            Duration::from_millis(10).min(duration.saturating_sub(wait_started.elapsed())),
        );
    }
    Ok(())
}

fn action_name(action: &DebugFlowAction) -> &'static str {
    match action {
        DebugFlowAction::Read { .. } => "read",
        DebugFlowAction::WaitUntil { .. } => "waitUntil",
        DebugFlowAction::Halt => "halt",
        DebugFlowAction::Continue => "continue",
        DebugFlowAction::Delay { .. } => "delay",
        DebugFlowAction::Log { .. } => "log",
    }
}

fn parse_numeric(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    let token = trimmed
        .rsplit_once('=')
        .map(|(_, tail)| tail.trim())
        .unwrap_or(trimmed)
        .trim_matches(|ch| ch == '(' || ch == ')');
    if let Some(hex) = token
        .strip_prefix("-0x")
        .or_else(|| token.strip_prefix("-0X"))
    {
        return u64::from_str_radix(hex, 16)
            .ok()
            .map(|number| -(number as f64));
    }
    if let Some(hex) = token
        .strip_prefix("0x")
        .or_else(|| token.strip_prefix("0X"))
    {
        return u64::from_str_radix(hex, 16)
            .ok()
            .map(|number| number as f64);
    }
    token.parse::<f64>().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_flow() -> Value {
        json!({
            "schemaVersion": SCHEMA_VERSION,
            "name": "stop on over-temperature",
            "limits": { "maxDurationMs": 10000, "maxReads": 100, "maxAuditEvents": 100 },
            "steps": [
                { "id": "baseline", "atMs": 100, "timeoutMs": 5000, "kind": "read", "expressions": ["temperature"], "haltIfRunning": true, "resumeAfter": true },
                { "id": "guard", "atMs": 200, "timeoutMs": 5000, "kind": "waitUntil", "expression": "temperature", "comparison": "gte", "value": 80.0, "pollIntervalMs": 100, "haltIfRunning": true, "resumeBetweenPolls": true, "stopOnMatch": true }
            ]
        })
    }

    #[test]
    fn compiles_bounded_intrusive_flow() {
        let compiled = validate_flow_value(&valid_flow()).unwrap();
        assert_eq!(compiled.required_authorization, "allow_halt");
        assert_eq!(compiled.estimated_max_reads, 52);
    }

    #[test]
    fn rejects_unknown_fields_and_backward_timestamps() {
        let mut value = valid_flow();
        value["steps"][1]["atMs"] = json!(50);
        assert!(validate_flow_value(&value)
            .unwrap_err()
            .iter()
            .any(|e| e.contains("backwards")));
        value["steps"][1]["atMs"] = json!(200);
        value["surprise"] = json!(true);
        assert!(validate_flow_value(&value).unwrap_err()[0].contains("unknown field"));
    }

    #[test]
    fn rejects_unbounded_read_estimate() {
        let mut value = valid_flow();
        value["limits"]["maxReads"] = json!(5);
        assert!(validate_flow_value(&value)
            .unwrap_err()
            .iter()
            .any(|e| e.contains("worst-case reads")));
    }

    #[test]
    fn numeric_parser_and_comparisons_are_deterministic() {
        assert_eq!(parse_numeric("0x10"), Some(16.0));
        assert_eq!(parse_numeric("x = -2.5"), Some(-2.5));
        assert!(Comparison::Gte.matches(80.0, 80.0));
        assert!(!Comparison::Lt.matches(2.0, 2.0));
    }

    #[test]
    fn flow_expressions_cannot_hide_writes_or_function_calls() {
        for expression in ["motor.speed = 0", "motor.speed++", "reset()", "x; y"] {
            assert!(
                validate_read_only_expression(expression).is_err(),
                "{expression}"
            );
        }
        for expression in ["motor.temperature", "control.feedback.speed", "$pc"] {
            assert!(
                validate_read_only_expression(expression).is_ok(),
                "{expression}"
            );
        }
        for expression in [
            "samples[12]",
            "samples[index]",
            "state->speed",
            "*feedback",
            "newThing",
            "delete ptr",
            "a + b",
        ] {
            if expression == "newThing" {
                assert!(validate_read_only_expression(expression).is_ok());
            } else {
                assert!(
                    validate_read_only_expression(expression).is_err(),
                    "{expression}"
                );
            }
        }
    }

    #[test]
    fn stale_stopped_cache_cannot_skip_flow_halt() {
        assert_eq!(
            sample_requires_confirmed_halt(false, true, "stopped"),
            Ok(true)
        );
        assert!(sample_requires_confirmed_halt(false, false, "stopped").is_err());
        assert_eq!(
            sample_requires_confirmed_halt(true, true, "stopped"),
            Ok(false)
        );
    }
}
