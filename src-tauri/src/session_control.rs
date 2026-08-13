use object::Object;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use crate::openocd::args::{build_openocd_args, resolve_openocd_exe};
use crate::process::no_window_command;
use crate::types::OpenOcdConfig;
use crate::utils::time::timestamp_ms;

const DEFAULT_LEASE_TTL_MS: u64 = 5 * 60 * 1000;
const MAX_LEASE_TTL_MS: u64 = 60 * 60 * 1000;
const MAX_JOB_LOG_LINES: usize = 500;
const MAX_JOB_HISTORY: usize = 100;
const MAX_WATCH_SET_RECEIPTS: usize = 50;
const MAX_CAPTURE_CONTEXTS: usize = 100;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveWorkspaceConfig {
    pub workspace_name: Option<String>,
    pub workspace_path: Option<String>,
    #[serde(default)]
    pub workspace_dirty: bool,
    pub device_profile: Option<String>,
    pub expected_openocd_mode: Option<String>,
    pub elf_path: Option<String>,
    pub gdb_path: Option<String>,
    pub openocd: OpenOcdConfig,
    /// Retained even in split mode so preflight can report that it is ignored.
    pub custom_cfg_file: Option<String>,
    pub expected_dpidr: Option<String>,
    #[serde(default)]
    pub field_sources: BTreeMap<String, String>,
    #[serde(default)]
    pub updated_at_ms: u128,
}

impl ActiveWorkspaceConfig {
    pub fn normalize(mut self) -> Self {
        self.workspace_name = clean_optional(self.workspace_name);
        self.workspace_path = clean_optional(self.workspace_path);
        self.device_profile = clean_optional(self.device_profile);
        self.expected_openocd_mode = clean_optional(self.expected_openocd_mode);
        self.elf_path = clean_optional(self.elf_path);
        self.gdb_path = clean_optional(self.gdb_path);
        self.custom_cfg_file = clean_optional(self.custom_cfg_file);
        self.expected_dpidr = self.expected_dpidr.and_then(|value| normalize_hex(&value));
        self.updated_at_ms = timestamp_ms();
        self
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugLease {
    pub lease_id: String,
    pub owner_connection_id: String,
    pub owner_name: String,
    pub authorization: String,
    pub reason: Option<String>,
    pub acquired_at_ms: u128,
    pub expires_at_ms: u128,
}

impl DebugLease {
    pub fn expired(&self, now_ms: u128) -> bool {
        self.expires_at_ms <= now_ms
    }

    pub fn permits(&self, required: &str) -> bool {
        authorization_rank(&self.authorization) >= authorization_rank(required)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugJob {
    pub id: String,
    pub kind: String,
    pub status: String,
    pub stage: String,
    pub progress: u8,
    pub created_at_ms: u128,
    pub updated_at_ms: u128,
    pub finished_at_ms: Option<u128>,
    pub message: String,
    pub logs: Vec<String>,
    pub result: Option<Value>,
    pub error: Option<String>,
    pub artifact_paths: Vec<String>,
    pub owner_connection_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FirmwareIdentity {
    pub path: String,
    pub exists: bool,
    pub size: Option<u64>,
    pub modified_at_ms: Option<u128>,
    pub sha256: Option<String>,
    pub build_id: Option<String>,
    pub git_root: Option<String>,
    pub git_commit: Option<String>,
    pub git_dirty: Option<bool>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigFileIdentity {
    pub argument: String,
    pub resolved_path: String,
    pub exists: bool,
    pub size: Option<u64>,
    pub modified_at_ms: Option<u128>,
    pub sha256: Option<String>,
    pub expected_dpidr: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveOpenOcdConfig {
    pub executable: String,
    pub args: Vec<String>,
    pub command_line: String,
    pub config_files: Vec<ConfigFileIdentity>,
    pub config_hash: String,
    pub expected_dpidr: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortOwner {
    pub port: u16,
    pub occupied: bool,
    pub pid: Option<u32>,
    pub process_name: Option<String>,
    pub tracked_by_octolink: bool,
    pub inspection_error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastFlashRecord {
    pub job_id: String,
    pub firmware: FirmwareIdentity,
    pub verification_mode: String,
    pub write_completed: bool,
    pub verification_passed: Option<bool>,
    pub completed_at_ms: u128,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchSetRejection {
    pub expression: String,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryWatchSetReceipt {
    pub request_id: String,
    #[serde(default)]
    pub sets: Vec<String>,
    #[serde(default)]
    pub added: Vec<String>,
    #[serde(default)]
    pub already_subscribed: Vec<String>,
    #[serde(default)]
    pub rejected: Vec<WatchSetRejection>,
    pub connected: bool,
    pub polling: bool,
    #[serde(default)]
    pub timestamp_ms: u128,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureTraceContext {
    pub capture_id: String,
    pub captured_at_ms: u128,
    pub active_config: Option<ActiveWorkspaceConfig>,
    pub firmware: Option<FirmwareIdentity>,
    pub openocd: Option<EffectiveOpenOcdConfig>,
    pub last_flash: Option<LastFlashRecord>,
}

pub struct DebugSessionControlState {
    active_config: Mutex<Option<ActiveWorkspaceConfig>>,
    lease: Mutex<Option<DebugLease>>,
    jobs: Mutex<HashMap<String, DebugJob>>,
    next_job_id: AtomicU64,
    next_watch_request_id: AtomicU64,
    firmware_cache: Mutex<HashMap<String, FirmwareIdentity>>,
    last_flash: Mutex<Option<LastFlashRecord>>,
    watch_set_receipts: Mutex<HashMap<String, TelemetryWatchSetReceipt>>,
    capture_contexts: Mutex<HashMap<String, CaptureTraceContext>>,
}

impl Default for DebugSessionControlState {
    fn default() -> Self {
        Self {
            active_config: Mutex::new(None),
            lease: Mutex::new(None),
            jobs: Mutex::new(HashMap::new()),
            next_job_id: AtomicU64::new(1),
            next_watch_request_id: AtomicU64::new(1),
            firmware_cache: Mutex::new(HashMap::new()),
            last_flash: Mutex::new(None),
            watch_set_receipts: Mutex::new(HashMap::new()),
            capture_contexts: Mutex::new(HashMap::new()),
        }
    }
}

impl DebugSessionControlState {
    pub fn set_active_config(&self, config: ActiveWorkspaceConfig) -> ActiveWorkspaceConfig {
        let config = config.normalize();
        *self
            .active_config
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Some(config.clone());
        config
    }

    pub fn active_config(&self) -> Option<ActiveWorkspaceConfig> {
        self.active_config
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn current_lease(&self) -> Option<DebugLease> {
        let now = timestamp_ms();
        let mut lease = self.lease.lock().unwrap_or_else(|error| error.into_inner());
        if lease.as_ref().is_some_and(|item| item.expired(now)) {
            *lease = None;
        }
        lease.clone()
    }

    pub fn acquire_lease(
        &self,
        connection_id: &str,
        owner_name: &str,
        authorization: &str,
        ttl_ms: Option<u64>,
        reason: Option<String>,
        force: bool,
    ) -> Result<DebugLease, String> {
        validate_authorization(authorization)?;
        let reason = clean_optional(reason);
        if force && reason.is_none() {
            return Err(
                "A non-empty reason is required for forced debug-lease takeover.".to_string(),
            );
        }
        let now = timestamp_ms();
        let ttl = ttl_ms
            .unwrap_or(DEFAULT_LEASE_TTL_MS)
            .clamp(5_000, MAX_LEASE_TTL_MS) as u128;
        let mut guard = self
            .lease
            .lock()
            .map_err(|error| format!("Debug lease lock failed: {error}"))?;

        if guard.as_ref().is_some_and(|item| item.expired(now)) {
            *guard = None;
        }
        if let Some(existing) = guard.as_mut() {
            if existing.owner_connection_id == connection_id {
                existing.authorization = authorization.to_string();
                existing.owner_name = owner_name.to_string();
                existing.reason = reason.clone();
                existing.expires_at_ms = now + ttl;
                return Ok(existing.clone());
            }
            if !force {
                return Err(format!(
                    "Debug chain is leased by {} until {}. Use force=true only after the user authorizes takeover.",
                    existing.owner_name, existing.expires_at_ms
                ));
            }
        }

        let lease = DebugLease {
            lease_id: format!("lease-{now}-{connection_id}"),
            owner_connection_id: connection_id.to_string(),
            owner_name: owner_name.to_string(),
            authorization: authorization.to_string(),
            reason,
            acquired_at_ms: now,
            expires_at_ms: now + ttl,
        };
        *guard = Some(lease.clone());
        Ok(lease)
    }

    pub fn require_lease(
        &self,
        connection_id: &str,
        required_authorization: &str,
    ) -> Result<DebugLease, String> {
        let lease = self.current_lease().ok_or_else(|| {
            format!(
                "No active debug lease. Call debug_session_takeover with authorization={required_authorization} after receiving user authorization."
            )
        })?;
        if lease.owner_connection_id != connection_id {
            return Err(format!(
                "Debug chain is controlled by {}. This MCP connection is read-only.",
                lease.owner_name
            ));
        }
        if !lease.permits(required_authorization) {
            return Err(format!(
                "Debug lease authorization '{}' does not permit '{}'. Renew the lease only after explicit user authorization.",
                lease.authorization, required_authorization
            ));
        }
        Ok(lease)
    }

    pub fn release_lease(
        &self,
        connection_id: &str,
        lease_id: Option<&str>,
        force: bool,
    ) -> Result<Option<DebugLease>, String> {
        let mut guard = self
            .lease
            .lock()
            .map_err(|error| format!("Debug lease lock failed: {error}"))?;
        let Some(existing) = guard.as_ref() else {
            return Ok(None);
        };
        if !force && existing.owner_connection_id != connection_id {
            return Err(format!(
                "Debug lease belongs to {}; this connection cannot release it.",
                existing.owner_name
            ));
        }
        if let Some(expected_id) = lease_id {
            if expected_id != existing.lease_id {
                return Err("Debug lease ID does not match the active lease.".to_string());
            }
        }
        Ok(guard.take())
    }

    pub fn release_connection(&self, connection_id: &str) {
        let mut guard = self.lease.lock().unwrap_or_else(|error| error.into_inner());
        if guard
            .as_ref()
            .is_some_and(|lease| lease.owner_connection_id == connection_id)
        {
            *guard = None;
        }
    }

    pub fn create_job(
        &self,
        kind: &str,
        owner_connection_id: Option<String>,
    ) -> Result<DebugJob, String> {
        let sequence = self.next_job_id.fetch_add(1, Ordering::Relaxed);
        let now = timestamp_ms();
        let job = DebugJob {
            id: format!("job-{now}-{sequence}"),
            kind: kind.to_string(),
            status: "queued".to_string(),
            stage: "queued".to_string(),
            progress: 0,
            created_at_ms: now,
            updated_at_ms: now,
            finished_at_ms: None,
            message: "Queued".to_string(),
            logs: Vec::new(),
            result: None,
            error: None,
            artifact_paths: Vec::new(),
            owner_connection_id,
        };
        let mut jobs = self.jobs.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(active) = jobs
            .values()
            .find(|item| matches!(item.status.as_str(), "queued" | "running"))
        {
            return Err(format!(
                "Debug job {} ({}) is already {} at stage '{}'. Poll debug_job_get before starting another state-changing job.",
                active.id, active.kind, active.status, active.stage
            ));
        }
        prune_finished_jobs(&mut jobs, MAX_JOB_HISTORY.saturating_sub(1));
        jobs.insert(job.id.clone(), job.clone());
        Ok(job)
    }

    pub fn update_job(
        &self,
        job_id: &str,
        status: &str,
        stage: &str,
        progress: u8,
        message: impl Into<String>,
        log: Option<String>,
    ) -> Option<DebugJob> {
        let mut jobs = self.jobs.lock().unwrap_or_else(|error| error.into_inner());
        let job = jobs.get_mut(job_id)?;
        job.status = status.to_string();
        job.stage = stage.to_string();
        job.progress = progress.min(100);
        job.message = message.into();
        job.updated_at_ms = timestamp_ms();
        if let Some(log) = clean_optional(log) {
            job.logs.push(log);
            if job.logs.len() > MAX_JOB_LOG_LINES {
                let overflow = job.logs.len() - MAX_JOB_LOG_LINES;
                job.logs.drain(0..overflow);
            }
        }
        Some(job.clone())
    }

    pub fn finish_job(
        &self,
        job_id: &str,
        status: &str,
        message: impl Into<String>,
        result: Option<Value>,
        error: Option<String>,
        artifact_paths: Vec<String>,
    ) -> Option<DebugJob> {
        let mut jobs = self.jobs.lock().unwrap_or_else(|error| error.into_inner());
        let job = jobs.get_mut(job_id)?;
        let now = timestamp_ms();
        job.status = status.to_string();
        job.stage = "complete".to_string();
        job.progress = 100;
        job.message = message.into();
        job.updated_at_ms = now;
        job.finished_at_ms = Some(now);
        job.result = result;
        job.error = clean_optional(error);
        job.artifact_paths = artifact_paths;
        Some(job.clone())
    }

    pub fn get_job(&self, job_id: &str) -> Option<DebugJob> {
        self.jobs
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(job_id)
            .cloned()
    }

    pub fn active_job(&self) -> Option<DebugJob> {
        let jobs = self.jobs.lock().unwrap_or_else(|error| error.into_inner());
        jobs.values()
            .filter(|job| matches!(job.status.as_str(), "queued" | "running"))
            .min_by_key(|job| job.created_at_ms)
            .cloned()
    }

    pub fn list_jobs(&self, limit: usize) -> Vec<DebugJob> {
        let mut jobs: Vec<DebugJob> = self
            .jobs
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .values()
            .cloned()
            .collect();
        jobs.sort_by_key(|job| std::cmp::Reverse(job.created_at_ms));
        jobs.truncate(limit.clamp(1, 100));
        jobs
    }

    pub fn firmware_identity(&self, path: &str) -> FirmwareIdentity {
        let normalized = path.trim();
        if normalized.is_empty() {
            return missing_firmware_identity(path, "ELF path is empty");
        }
        let path_buf = PathBuf::from(normalized);
        let canonical = path_buf.canonicalize().unwrap_or(path_buf);
        let key = canonical.to_string_lossy().to_string();
        let metadata = match canonical.metadata() {
            Ok(metadata) if metadata.is_file() => metadata,
            Ok(_) => return missing_firmware_identity(&key, "ELF path is not a file"),
            Err(error) => {
                return missing_firmware_identity(
                    &key,
                    &format!("Cannot read ELF metadata: {error}"),
                )
            }
        };
        let modified_at_ms = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis());
        let size = metadata.len();

        if let Some(cached) = self
            .firmware_cache
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(&key)
            .filter(|identity| {
                identity.size == Some(size) && identity.modified_at_ms == modified_at_ms
            })
            .cloned()
        {
            return cached;
        }

        let identity = build_firmware_identity(&canonical, size, modified_at_ms);
        self.firmware_cache
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .insert(key, identity.clone());
        identity
    }

    pub fn set_last_flash(&self, record: LastFlashRecord) {
        *self
            .last_flash
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Some(record);
    }

    pub fn last_flash(&self) -> Option<LastFlashRecord> {
        self.last_flash
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn set_watch_set_receipt(
        &self,
        mut receipt: TelemetryWatchSetReceipt,
    ) -> Result<TelemetryWatchSetReceipt, String> {
        receipt.request_id = receipt.request_id.trim().to_string();
        if receipt.request_id.is_empty() || receipt.request_id.len() > 160 {
            return Err("Watch-set receipt requestId must contain 1-160 characters.".to_string());
        }
        if receipt.timestamp_ms == 0 {
            receipt.timestamp_ms = timestamp_ms();
        }
        let mut receipts = self
            .watch_set_receipts
            .lock()
            .map_err(|error| format!("Watch-set receipt lock failed: {error}"))?;
        if receipts.len() >= MAX_WATCH_SET_RECEIPTS && !receipts.contains_key(&receipt.request_id) {
            if let Some(oldest) = receipts
                .values()
                .min_by_key(|item| item.timestamp_ms)
                .map(|item| item.request_id.clone())
            {
                receipts.remove(&oldest);
            }
        }
        receipts.insert(receipt.request_id.clone(), receipt.clone());
        Ok(receipt)
    }

    pub fn next_watch_set_request_id(&self) -> String {
        let sequence = self.next_watch_request_id.fetch_add(1, Ordering::Relaxed);
        format!("watch-set-{}-{sequence}", timestamp_ms())
    }

    pub fn watch_set_receipt(&self, request_id: &str) -> Option<TelemetryWatchSetReceipt> {
        self.watch_set_receipts
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(request_id)
            .cloned()
    }

    pub fn set_capture_trace_context(&self, context: CaptureTraceContext) {
        let mut contexts = self
            .capture_contexts
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if contexts.len() >= MAX_CAPTURE_CONTEXTS && !contexts.contains_key(&context.capture_id) {
            if let Some(oldest) = contexts
                .values()
                .min_by_key(|item| item.captured_at_ms)
                .map(|item| item.capture_id.clone())
            {
                contexts.remove(&oldest);
            }
        }
        contexts.insert(context.capture_id.clone(), context);
    }

    pub fn capture_trace_context(&self, capture_id: &str) -> Option<CaptureTraceContext> {
        self.capture_contexts
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(capture_id)
            .cloned()
    }
}

fn prune_finished_jobs(jobs: &mut HashMap<String, DebugJob>, retain: usize) {
    if jobs.len() <= retain {
        return;
    }
    let mut finished: Vec<(u128, String)> = jobs
        .values()
        .filter(|job| !matches!(job.status.as_str(), "queued" | "running"))
        .map(|job| {
            (
                job.finished_at_ms.unwrap_or(job.updated_at_ms),
                job.id.clone(),
            )
        })
        .collect();
    finished.sort_by_key(|(finished_at_ms, _)| *finished_at_ms);
    let remove_count = jobs.len().saturating_sub(retain);
    for (_, id) in finished.into_iter().take(remove_count) {
        jobs.remove(&id);
    }
}

pub fn effective_openocd_config(config: &OpenOcdConfig) -> EffectiveOpenOcdConfig {
    let executable = resolve_openocd_exe(config);
    let args = build_openocd_args(config);
    let config_files = resolve_config_file_identities(config);
    let expected_dpidr = expected_dpidr_from_commands(
        config.commands.as_deref().unwrap_or_default(),
    )
    .or_else(|| {
        config_files
            .iter()
            .rev()
            .find_map(|file| file.expected_dpidr.clone())
    });

    let mut digest = Sha256::new();
    digest.update(executable.as_bytes());
    digest.update([0]);
    for arg in &args {
        digest.update(arg.as_bytes());
        digest.update([0]);
    }
    for file in &config_files {
        digest.update(file.resolved_path.as_bytes());
        digest.update([0]);
        if let Some(hash) = &file.sha256 {
            digest.update(hash.as_bytes());
        } else if let Some(error) = &file.error {
            digest.update(error.as_bytes());
        }
        digest.update([0]);
    }

    EffectiveOpenOcdConfig {
        command_line: display_command(&executable, &args),
        executable,
        args,
        config_files,
        config_hash: format!("{:x}", digest.finalize()),
        expected_dpidr,
    }
}

pub fn resolve_config_file_identities(config: &OpenOcdConfig) -> Vec<ConfigFileIdentity> {
    let arguments: Vec<String> = if config.mode == "custom" {
        config.cfg_files.clone().unwrap_or_default()
    } else {
        [
            config
                .interface_cfg
                .as_ref()
                .map(|value| format!("interface/{}", value.trim())),
            config
                .target_cfg
                .as_ref()
                .map(|value| format!("target/{}", value.trim())),
        ]
        .into_iter()
        .flatten()
        .filter(|value| !value.ends_with('/'))
        .collect()
    };

    let search_dirs = openocd_script_search_dirs(config);
    let mut queue: VecDeque<ConfigIdentityCandidate> = arguments
        .into_iter()
        .filter(|argument| !argument.trim().is_empty())
        .map(|argument| {
            let resolved = resolve_cfg_path(config.scripts_dir.as_deref(), &argument);
            ConfigIdentityCandidate::Resolved(argument, resolved)
        })
        .collect();
    let mut visited = HashSet::new();
    let mut identities = Vec::new();

    while let Some(candidate) = queue.pop_front() {
        if identities.len() >= 256 {
            break;
        }
        let (argument, path) = match candidate {
            ConfigIdentityCandidate::Resolved(argument, path) => (argument, path),
            ConfigIdentityCandidate::UnresolvedFind(argument) => {
                let key = format!("openocd-find:{}", argument.to_ascii_lowercase());
                if visited.insert(key) {
                    identities.push(unresolved_find_identity(&argument, &search_dirs));
                }
                continue;
            }
        };
        let key = path
            .canonicalize()
            .unwrap_or_else(|_| path.clone())
            .to_string_lossy()
            .to_ascii_lowercase();
        if !visited.insert(key) {
            continue;
        }
        let identity = config_file_identity(&argument, &path);
        if identity.exists {
            if let Ok(text) = fs::read_to_string(&path) {
                for include in extract_cfg_include_directives(&text) {
                    let candidate = match include.kind {
                        CfgIncludeKind::Find => search_dirs
                            .iter()
                            .map(|root| root.join(&include.argument))
                            .find(|candidate| candidate.is_file())
                            .map(|resolved| {
                                ConfigIdentityCandidate::Resolved(
                                    include.argument.clone(),
                                    resolved,
                                )
                            })
                            .unwrap_or_else(|| {
                                ConfigIdentityCandidate::UnresolvedFind(include.argument.clone())
                            }),
                        CfgIncludeKind::Relative => ConfigIdentityCandidate::Resolved(
                            include.argument.clone(),
                            resolve_relative_cfg_include_path(path.parent(), &include.argument),
                        ),
                    };
                    queue.push_back(candidate);
                }
            }
        }
        identities.push(identity);
    }
    identities
}

enum ConfigIdentityCandidate {
    Resolved(String, PathBuf),
    UnresolvedFind(String),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CfgIncludeKind {
    Find,
    Relative,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct CfgIncludeDirective {
    argument: String,
    kind: CfgIncludeKind,
}

fn resolve_cfg_path(scripts_dir: Option<&str>, argument: &str) -> PathBuf {
    let path = PathBuf::from(argument.trim());
    if path.is_absolute() || path.exists() {
        return path;
    }
    scripts_dir
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
        .map(|root| root.join(&path))
        .unwrap_or(path)
}

fn resolve_relative_cfg_include_path(parent: Option<&Path>, include: &str) -> PathBuf {
    let include_path = PathBuf::from(include);
    if include_path.is_absolute() {
        return include_path;
    }
    parent
        .map(|root| root.join(&include_path))
        .unwrap_or(include_path)
}

fn openocd_script_search_dirs(config: &OpenOcdConfig) -> Vec<PathBuf> {
    let mut dirs = Vec::new();

    let args = build_openocd_args(config);
    let mut index = 0;
    while index < args.len() {
        if matches!(args[index].as_str(), "-s" | "--search") {
            if let Some(path) = args.get(index + 1) {
                push_unique_search_dir(&mut dirs, PathBuf::from(path));
            }
            index += 2;
        } else {
            index += 1;
        }
    }

    if let Some(paths) = std::env::var_os("OPENOCD_SCRIPTS") {
        for path in std::env::split_paths(&paths) {
            push_unique_search_dir(&mut dirs, path);
        }
    }

    #[cfg(windows)]
    if let Some(app_data) = std::env::var_os("APPDATA") {
        push_unique_search_dir(&mut dirs, PathBuf::from(app_data).join("OpenOCD"));
    }
    #[cfg(not(windows))]
    if let Some(home) = std::env::var_os("HOME") {
        push_unique_search_dir(&mut dirs, PathBuf::from(home).join(".openocd"));
    }

    if let Some(executable) = resolve_executable_path(&resolve_openocd_exe(config)) {
        if let Some(bin_dir) = executable.parent() {
            let data_dir = bin_dir.join("..").join("share").join("openocd");
            push_unique_search_dir(&mut dirs, data_dir.join("site"));
            push_unique_search_dir(&mut dirs, data_dir.join("scripts"));
        }
    }

    dirs
}

fn resolve_executable_path(executable: &str) -> Option<PathBuf> {
    let path = PathBuf::from(executable);
    if path.is_file() {
        return Some(path.canonicalize().unwrap_or(path));
    }
    if path.components().count() > 1 {
        return None;
    }
    let path_env = std::env::var_os("PATH")?;
    let names = if cfg!(windows) && path.extension().is_none() {
        vec![format!("{executable}.exe"), executable.to_string()]
    } else {
        vec![executable.to_string()]
    };
    std::env::split_paths(&path_env)
        .flat_map(|root| names.iter().map(move |name| root.join(name)))
        .find(|candidate| candidate.is_file())
        .map(|candidate| candidate.canonicalize().unwrap_or(candidate))
}

fn push_unique_search_dir(dirs: &mut Vec<PathBuf>, path: PathBuf) {
    let path = path.canonicalize().unwrap_or(path);
    if !dirs.iter().any(|existing| paths_equal(existing, &path)) {
        dirs.push(path);
    }
}

fn paths_equal(left: &Path, right: &Path) -> bool {
    if cfg!(windows) {
        left.to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy())
    } else {
        left == right
    }
}

fn unresolved_find_identity(argument: &str, search_dirs: &[PathBuf]) -> ConfigFileIdentity {
    let searched = if search_dirs.is_empty() {
        "no OpenOCD script search directories were discoverable".to_string()
    } else {
        search_dirs
            .iter()
            .map(|path| path.to_string_lossy())
            .collect::<Vec<_>>()
            .join(", ")
    };
    ConfigFileIdentity {
        argument: argument.to_string(),
        resolved_path: format!("[find {argument}]"),
        exists: false,
        size: None,
        modified_at_ms: None,
        sha256: None,
        expected_dpidr: None,
        error: Some(format!(
            "OpenOCD [find] could not resolve this file in its script search directories: {searched}"
        )),
    }
}

pub fn extract_cfg_includes(text: &str) -> Vec<String> {
    extract_cfg_include_directives(text)
        .into_iter()
        .map(|include| include.argument)
        .collect()
}

fn extract_cfg_include_directives(text: &str) -> Vec<CfgIncludeDirective> {
    let mut includes = Vec::new();
    for raw_line in text.lines() {
        let line = raw_line.split('#').next().unwrap_or_default().trim();
        if line.is_empty() || !line.to_ascii_lowercase().starts_with("source") {
            continue;
        }
        let rest = line["source".len()..].trim();
        let lower = rest.to_ascii_lowercase();
        let (candidate, kind) = if let Some(find_start) = lower.find("[find") {
            let value_start = find_start + "[find".len();
            (
                rest[value_start..]
                    .find(']')
                    .map(|end| &rest[value_start..value_start + end]),
                CfgIncludeKind::Find,
            )
        } else {
            (rest.split_whitespace().next(), CfgIncludeKind::Relative)
        };
        let Some(candidate) = candidate else {
            continue;
        };
        let candidate = candidate
            .trim()
            .trim_matches(|character| matches!(character, '"' | '\'' | '{' | '}' | '[' | ']'));
        if !candidate.is_empty() && !candidate.contains(['$', '[', ']']) {
            includes.push(CfgIncludeDirective {
                argument: candidate.to_string(),
                kind,
            });
        }
    }
    includes
}

fn config_file_identity(argument: &str, path: &Path) -> ConfigFileIdentity {
    let resolved_path = path
        .canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .to_string();
    let metadata = match path.metadata() {
        Ok(metadata) if metadata.is_file() => metadata,
        Ok(_) => {
            return ConfigFileIdentity {
                argument: argument.to_string(),
                resolved_path,
                exists: false,
                size: None,
                modified_at_ms: None,
                sha256: None,
                expected_dpidr: None,
                error: Some("Configuration path is not a file".to_string()),
            }
        }
        Err(error) => {
            return ConfigFileIdentity {
                argument: argument.to_string(),
                resolved_path,
                exists: false,
                size: None,
                modified_at_ms: None,
                sha256: None,
                expected_dpidr: None,
                error: Some(format!("Cannot read configuration file: {error}")),
            }
        }
    };
    let modified_at_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis());
    match read_and_hash(path) {
        Ok((bytes, sha256)) => {
            let text = String::from_utf8_lossy(&bytes);
            ConfigFileIdentity {
                argument: argument.to_string(),
                resolved_path,
                exists: true,
                size: Some(metadata.len()),
                modified_at_ms,
                sha256: Some(sha256),
                expected_dpidr: expected_dpidr_from_text(&text),
                error: None,
            }
        }
        Err(error) => ConfigFileIdentity {
            argument: argument.to_string(),
            resolved_path,
            exists: true,
            size: Some(metadata.len()),
            modified_at_ms,
            sha256: None,
            expected_dpidr: None,
            error: Some(error),
        },
    }
}

pub fn expected_dpidr_from_text(text: &str) -> Option<String> {
    let mut expected = None;
    for raw_line in text.lines() {
        let line = raw_line.split('#').next().unwrap_or_default().trim();
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.contains("dap_swd_id")
            || lower.contains("expected-id")
            || lower.contains("expected_id")
            || lower.contains("expected id")
        {
            if let Some(value) = first_hex_token(line) {
                expected = Some(value);
            }
        }
    }
    expected
}

fn expected_dpidr_from_commands(commands: &[String]) -> Option<String> {
    commands
        .iter()
        .rev()
        .find_map(|command| expected_dpidr_from_text(command))
}

pub fn first_hex_token(text: &str) -> Option<String> {
    text.split(|character: char| {
        character.is_whitespace()
            || matches!(
                character,
                '=' | ',' | ';' | ']' | '[' | ')' | '(' | '"' | '\''
            )
    })
    .find_map(normalize_hex)
}

pub fn normalize_hex(value: &str) -> Option<String> {
    let trimmed = value
        .trim()
        .trim_matches(|character: char| !character.is_ascii_hexdigit() && character != 'x');
    let digits = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))?;
    if digits.is_empty()
        || !digits
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    {
        return None;
    }
    Some(format!("0x{}", digits.to_ascii_uppercase()))
}

pub fn inspect_debug_ports(
    config: Option<&OpenOcdConfig>,
    tracked_openocd_pid: Option<u32>,
) -> Vec<PortOwner> {
    let ports: &[u16] = if config.is_some_and(|item| item.disable_telnet_tcl) {
        &[3333]
    } else {
        &[3333, 4444, 6666]
    };
    match netstat_output() {
        Ok(output) => ports
            .iter()
            .copied()
            .map(|port| port_owner_from_netstat(&output, port, tracked_openocd_pid))
            .collect(),
        Err(error) => ports
            .iter()
            .copied()
            .map(|port| PortOwner {
                port,
                occupied: false,
                pid: None,
                process_name: None,
                tracked_by_octolink: false,
                inspection_error: Some(error.clone()),
            })
            .collect(),
    }
}

pub fn inspect_port_owner(port: u16, tracked_openocd_pid: Option<u32>) -> PortOwner {
    match netstat_output() {
        Ok(output) => port_owner_from_netstat(&output, port, tracked_openocd_pid),
        Err(error) => PortOwner {
            port,
            occupied: false,
            pid: None,
            process_name: None,
            tracked_by_octolink: false,
            inspection_error: Some(error),
        },
    }
}

fn port_owner_from_netstat(output: &str, port: u16, tracked_openocd_pid: Option<u32>) -> PortOwner {
    let listener = parse_netstat_listener(output, port);
    let pid = listener.as_ref().and_then(|item| item.pid);
    PortOwner {
        port,
        occupied: listener.is_some(),
        pid,
        process_name: pid.and_then(process_name_for_pid),
        tracked_by_octolink: pid.is_some() && pid == tracked_openocd_pid,
        inspection_error: None,
    }
}

fn netstat_output() -> Result<String, String> {
    #[cfg(windows)]
    let output = no_window_command("netstat")
        .args(["-ano", "-p", "tcp"])
        .output()
        .map_err(|error| format!("Failed to inspect TCP listeners with netstat: {error}"))?;
    #[cfg(not(windows))]
    let output = no_window_command("sh")
        .args(["-c", "netstat -lntp 2>/dev/null"])
        .output()
        .map_err(|error| format!("Failed to inspect TCP listeners with netstat: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "TCP listener inspection failed with exit code {:?}.",
            output.status.code()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

pub fn parse_netstat_listening_pid(text: &str, port: u16) -> Option<u32> {
    parse_netstat_listener(text, port).and_then(|listener| listener.pid)
}

struct NetstatListener {
    pid: Option<u32>,
}

fn parse_netstat_listener(text: &str, port: u16) -> Option<NetstatListener> {
    let suffix = format!(":{port}");
    text.lines().find_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 4 {
            return None;
        }
        let listen_index = fields
            .iter()
            .position(|field| field.eq_ignore_ascii_case("LISTENING") || *field == "LISTEN")?;
        let local = fields
            .iter()
            .skip(1)
            .take(listen_index.saturating_sub(1))
            .find(|field| field.contains(':'))?;
        if !local.ends_with(&suffix) {
            return None;
        }
        let pid = fields
            .iter()
            .skip(listen_index + 1)
            .find_map(|field| field.split('/').next()?.parse::<u32>().ok());
        Some(NetstatListener { pid })
    })
}

fn process_name_for_pid(pid: u32) -> Option<String> {
    #[cfg(windows)]
    {
        let output = no_window_command("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .output()
            .ok()?;
        let line = String::from_utf8_lossy(&output.stdout)
            .lines()
            .next()?
            .trim()
            .to_string();
        line.split(',')
            .next()
            .map(|value| value.trim_matches('"').to_string())
            .filter(|value| !value.is_empty() && !value.starts_with("INFO:"))
    }
    #[cfg(not(windows))]
    {
        let output = no_window_command("ps")
            .args(["-p", &pid.to_string(), "-o", "comm="])
            .output()
            .ok()?;
        clean_optional(Some(String::from_utf8_lossy(&output.stdout).to_string()))
    }
}

pub fn display_command(executable: &str, args: &[String]) -> String {
    std::iter::once(executable)
        .chain(args.iter().map(String::as_str))
        .map(quote_command_argument)
        .collect::<Vec<_>>()
        .join(" ")
}

fn quote_command_argument(value: &str) -> String {
    if value.contains(char::is_whitespace) || value.contains('"') {
        format!("\"{}\"", value.replace('"', "\\\""))
    } else {
        value.to_string()
    }
}

fn build_firmware_identity(
    path: &Path,
    size: u64,
    modified_at_ms: Option<u128>,
) -> FirmwareIdentity {
    let canonical = path.to_string_lossy().to_string();
    let result = read_and_hash(path);
    let (sha256, bytes, read_error) = match result {
        Ok((bytes, hash)) => (Some(hash), Some(bytes), None),
        Err(error) => (None, None, Some(error)),
    };
    let build_id = bytes.as_deref().and_then(|bytes| {
        object::File::parse(bytes)
            .ok()
            .and_then(|file| file.build_id().ok().flatten().map(bytes_to_hex))
    });
    let (git_root, git_commit, git_dirty) = git_identity(path.parent().unwrap_or(path));
    FirmwareIdentity {
        path: canonical,
        exists: true,
        size: Some(size),
        modified_at_ms,
        sha256,
        build_id,
        git_root,
        git_commit,
        git_dirty,
        error: read_error,
    }
}

fn missing_firmware_identity(path: &str, error: &str) -> FirmwareIdentity {
    FirmwareIdentity {
        path: path.to_string(),
        exists: false,
        size: None,
        modified_at_ms: None,
        sha256: None,
        build_id: None,
        git_root: None,
        git_commit: None,
        git_dirty: None,
        error: Some(error.to_string()),
    }
}

fn read_and_hash(path: &Path) -> Result<(Vec<u8>, String), String> {
    let mut file =
        File::open(path).map_err(|error| format!("Cannot open {}: {error}", path.display()))?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)
        .map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
    let mut digest = Sha256::new();
    digest.update(&bytes);
    Ok((bytes, format!("{:x}", digest.finalize())))
}

fn git_identity(path: &Path) -> (Option<String>, Option<String>, Option<bool>) {
    let workdir = path.to_string_lossy().to_string();
    let root = command_stdout("git", &["-C", &workdir, "rev-parse", "--show-toplevel"]);
    let commit = command_stdout("git", &["-C", &workdir, "rev-parse", "HEAD"]);
    let dirty = root.as_ref().map(|_| {
        no_window_command("git")
            .args(["-C", &workdir, "status", "--porcelain"])
            .output()
            .ok()
            .map(|output| !output.stdout.is_empty())
            .unwrap_or(false)
    });
    (root, commit, dirty)
}

fn command_stdout(command: &str, args: &[&str]) -> Option<String> {
    let output = no_window_command(command).args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    clean_optional(Some(String::from_utf8_lossy(&output.stdout).to_string()))
}

fn bytes_to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn clean_optional(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

pub fn validate_authorization(value: &str) -> Result<(), String> {
    if authorization_rank(value) < 0 {
        Err(format!(
            "Unsupported authorization '{value}'. Expected observe_only, allow_halt, allow_reset, or allow_flash."
        ))
    } else {
        Ok(())
    }
}

pub fn authorization_rank(value: &str) -> i8 {
    match value {
        "observe_only" => 0,
        "allow_halt" => 1,
        "allow_reset" => 2,
        "allow_flash" => 3,
        _ => -1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn openocd_config(mode: &str) -> OpenOcdConfig {
        OpenOcdConfig {
            mode: mode.to_string(),
            executable_path: Some("openocd-custom".to_string()),
            scripts_dir: Some("C:/openocd/scripts".to_string()),
            interface_cfg: Some("cmsis-dap.cfg".to_string()),
            target_cfg: Some("target.cfg".to_string()),
            adapter_speed: Some(4000),
            cfg_files: Some(vec!["C:/board/custom.cfg".to_string()]),
            commands: None,
            disable_telnet_tcl: false,
        }
    }

    #[test]
    fn expected_dpidr_is_parsed_only_from_relevant_directives() {
        assert_eq!(
            expected_dpidr_from_text("set DAP_SWD_ID 0x0BC11477"),
            Some("0x0BC11477".to_string())
        );
        assert_eq!(
            expected_dpidr_from_text("adapter speed 4000 # 0x1234"),
            None
        );
        assert_eq!(
            expected_dpidr_from_text(
                "set DAP_SWD_ID 0x11111111\n# set DAP_SWD_ID 0x22222222\nset DAP_SWD_ID 0x33333333"
            ),
            Some("0x33333333".to_string())
        );
        assert_eq!(
            expected_dpidr_from_commands(&[
                "set DAP_SWD_ID 0x11111111".to_string(),
                "set DAP_SWD_ID 0x44444444".to_string(),
            ]),
            Some("0x44444444".to_string())
        );
    }

    #[test]
    fn split_and_custom_configs_resolve_different_files() {
        let split = resolve_config_file_identities(&openocd_config("split"));
        assert_eq!(split.len(), 2);
        assert!(split[0]
            .resolved_path
            .replace('\\', "/")
            .ends_with("scripts/interface/cmsis-dap.cfg"));

        let custom = resolve_config_file_identities(&openocd_config("custom"));
        assert_eq!(custom.len(), 1);
        assert!(custom[0]
            .resolved_path
            .replace('\\', "/")
            .ends_with("board/custom.cfg"));
    }

    #[test]
    fn recursively_hashes_sourced_openocd_cfg_files() {
        let root = std::env::temp_dir().join(format!(
            "octolink-cfg-test-{}-{}",
            std::process::id(),
            timestamp_ms()
        ));
        let target_dir = root.join("target");
        fs::create_dir_all(&target_dir).unwrap();
        fs::write(
            target_dir.join("root.cfg"),
            "source [find target/device.cfg]\n",
        )
        .unwrap();
        fs::write(target_dir.join("device.cfg"), "set DAP_SWD_ID 0x0BC11477\n").unwrap();
        let mut config = openocd_config("split");
        config.scripts_dir = Some(root.to_string_lossy().to_string());
        config.interface_cfg = None;
        config.target_cfg = Some("root.cfg".to_string());

        let identities = resolve_config_file_identities(&config);
        assert_eq!(identities.len(), 2);
        assert!(identities.iter().all(|identity| identity.sha256.is_some()));
        assert_eq!(
            identities
                .iter()
                .find_map(|identity| identity.expected_dpidr.clone()),
            Some("0x0BC11477".to_string())
        );

        let initial_hash = effective_openocd_config(&config).config_hash;
        fs::write(target_dir.join("device.cfg"), "set DAP_SWD_ID 0x6BA02477\n").unwrap();
        let changed = effective_openocd_config(&config);
        assert_ne!(changed.config_hash, initial_hash);
        assert_eq!(changed.expected_dpidr, Some("0x6BA02477".to_string()));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn recursively_resolves_relative_source_from_found_cfg_parent() {
        let root = temp_test_dir("octolink-find-relative-recursion");
        let project_dir = root.join("project");
        let scripts_dir = root.join("openocd-scripts");
        let target_dir = scripts_dir.join("target").join("vendor");
        fs::create_dir_all(&project_dir).unwrap();
        fs::create_dir_all(&target_dir).unwrap();
        fs::write(
            project_dir.join("board.cfg"),
            "source [find target/vendor/device.cfg]\n",
        )
        .unwrap();
        fs::write(target_dir.join("device.cfg"), "source \"memory.cfg\"\n").unwrap();
        fs::write(target_dir.join("memory.cfg"), "set FLASH_SIZE 0x20000\n").unwrap();
        let mut config = openocd_config("custom");
        config.scripts_dir = Some(scripts_dir.to_string_lossy().to_string());
        config.cfg_files = Some(vec![project_dir
            .join("board.cfg")
            .to_string_lossy()
            .to_string()]);

        let identities = resolve_config_file_identities(&config);

        assert_eq!(identities.len(), 3);
        let memory = identities
            .iter()
            .find(|identity| identity.argument == "memory.cfg")
            .unwrap();
        assert!(memory.exists);
        assert!(Path::new(&memory.resolved_path).starts_with(target_dir.canonicalize().unwrap()));
        assert!(memory.sha256.is_some());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn find_include_uses_openocd_search_dir_not_custom_cfg_parent() {
        let root = temp_test_dir("octolink-find-search");
        let project_dir = root.join("project");
        let scripts_dir = root.join("openocd-scripts");
        fs::create_dir_all(&project_dir).unwrap();
        fs::create_dir_all(scripts_dir.join("interface")).unwrap();
        fs::write(
            project_dir.join("board.cfg"),
            "source [find interface/cmsis-dap.cfg]\n",
        )
        .unwrap();
        fs::write(
            scripts_dir.join("interface").join("cmsis-dap.cfg"),
            "adapter driver cmsis-dap\n",
        )
        .unwrap();
        let mut config = openocd_config("custom");
        config.scripts_dir = Some(scripts_dir.to_string_lossy().to_string());
        config.cfg_files = Some(vec![project_dir
            .join("board.cfg")
            .to_string_lossy()
            .to_string()]);

        let identities = resolve_config_file_identities(&config);

        assert_eq!(identities.len(), 2);
        let included = identities
            .iter()
            .find(|identity| identity.argument == "interface/cmsis-dap.cfg")
            .unwrap();
        assert!(included.exists);
        assert!(Path::new(&included.resolved_path).starts_with(scripts_dir.canonicalize().unwrap()));
        assert!(
            !Path::new(&included.resolved_path).starts_with(project_dir.canonicalize().unwrap())
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn relative_source_stays_relative_to_current_cfg() {
        let root = temp_test_dir("octolink-relative-source");
        let project_dir = root.join("project");
        let scripts_dir = root.join("openocd-scripts");
        fs::create_dir_all(project_dir.join("board")).unwrap();
        fs::create_dir_all(scripts_dir.join("board")).unwrap();
        fs::write(project_dir.join("root.cfg"), "source \"board/local.cfg\"\n").unwrap();
        fs::write(project_dir.join("board").join("local.cfg"), "set LOCAL 1\n").unwrap();
        fs::write(scripts_dir.join("board").join("local.cfg"), "set LOCAL 0\n").unwrap();
        let mut config = openocd_config("custom");
        config.scripts_dir = Some(scripts_dir.to_string_lossy().to_string());
        config.cfg_files = Some(vec![project_dir
            .join("root.cfg")
            .to_string_lossy()
            .to_string()]);

        let identities = resolve_config_file_identities(&config);

        assert_eq!(identities.len(), 2);
        let included = identities
            .iter()
            .find(|identity| identity.argument == "board/local.cfg")
            .unwrap();
        assert!(Path::new(&included.resolved_path).starts_with(project_dir.canonicalize().unwrap()));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn unresolved_find_does_not_claim_custom_cfg_parent() {
        let root = temp_test_dir("octolink-unresolved-find");
        let project_dir = root.join("project");
        let scripts_dir = root.join("openocd-scripts");
        fs::create_dir_all(&project_dir).unwrap();
        fs::create_dir_all(&scripts_dir).unwrap();
        fs::write(
            project_dir.join("root.cfg"),
            "source [find target/missing.cfg]\n",
        )
        .unwrap();
        let mut config = openocd_config("custom");
        config.scripts_dir = Some(scripts_dir.to_string_lossy().to_string());
        config.cfg_files = Some(vec![project_dir
            .join("root.cfg")
            .to_string_lossy()
            .to_string()]);

        let identities = resolve_config_file_identities(&config);

        assert_eq!(identities.len(), 2);
        let missing = identities
            .iter()
            .find(|identity| identity.argument == "target/missing.cfg")
            .unwrap();
        assert!(!missing.exists);
        assert_eq!(missing.resolved_path, "[find target/missing.cfg]");
        assert!(!missing
            .resolved_path
            .contains(&project_dir.to_string_lossy()[..]));
        assert!(missing
            .error
            .as_deref()
            .is_some_and(|error| error.contains("script search directories")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn discovers_scripts_next_to_openocd_installation() {
        let root = temp_test_dir("octolink-install-scripts");
        let bin_dir = root.join("bin");
        let scripts_dir = root.join("share").join("openocd").join("scripts");
        fs::create_dir_all(&bin_dir).unwrap();
        fs::create_dir_all(scripts_dir.join("target")).unwrap();
        fs::write(bin_dir.join("openocd.exe"), b"test executable").unwrap();
        fs::write(scripts_dir.join("target").join("device.cfg"), "set ID 1\n").unwrap();
        let cfg = root.join("board.cfg");
        fs::write(&cfg, "source [find target/device.cfg]\n").unwrap();
        let mut config = openocd_config("custom");
        config.executable_path = Some(bin_dir.join("openocd.exe").to_string_lossy().to_string());
        config.scripts_dir = None;
        config.cfg_files = Some(vec![cfg.to_string_lossy().to_string()]);

        let identities = resolve_config_file_identities(&config);

        assert_eq!(identities.len(), 2);
        let included = identities
            .iter()
            .find(|identity| identity.argument == "target/device.cfg")
            .unwrap();
        assert!(included.exists);
        assert!(Path::new(&included.resolved_path).ends_with("target/device.cfg"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn extracts_find_and_relative_source_directives() {
        let includes = extract_cfg_includes(
            "source [find target/a.cfg]\nsource \"board/b.cfg\"\nsource [find helper/memory.tcl]\nsource $dynamic_path\n# source ignored.cfg\n",
        );
        assert_eq!(
            includes,
            vec!["target/a.cfg", "board/b.cfg", "helper/memory.tcl"]
        );
    }

    fn temp_test_dir(prefix: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            timestamp_ms()
        ))
    }

    #[test]
    fn parses_windows_netstat_listener_pid() {
        let output = "  TCP    127.0.0.1:3333    0.0.0.0:0    LISTENING    4242\r\n";
        assert_eq!(parse_netstat_listening_pid(output, 3333), Some(4242));
        assert_eq!(parse_netstat_listening_pid(output, 4444), None);
    }

    #[test]
    fn parses_linux_netstat_listener_pid() {
        let output = "tcp 0 0 0.0.0.0:3333 0.0.0.0:* LISTEN 4242/openocd\n";
        assert_eq!(parse_netstat_listening_pid(output, 3333), Some(4242));
    }

    #[test]
    fn keeps_listener_occupied_when_pid_is_hidden() {
        let output = "tcp 0 0 0.0.0.0:3333 0.0.0.0:* LISTEN -\n";
        let owner = port_owner_from_netstat(output, 3333, None);
        assert!(owner.occupied);
        assert_eq!(owner.pid, None);
        assert!(!owner.tracked_by_octolink);
    }

    #[test]
    fn lease_enforces_owner_and_authorization() {
        let state = DebugSessionControlState::default();
        let lease = state
            .acquire_lease("client-a", "Agent A", "allow_halt", None, None, false)
            .unwrap();
        assert!(lease.permits("observe_only"));
        assert!(state.require_lease("client-a", "allow_halt").is_ok());
        assert!(state.require_lease("client-a", "allow_reset").is_err());
        assert!(state.require_lease("client-b", "observe_only").is_err());
        assert!(state
            .acquire_lease("client-b", "Agent B", "allow_halt", None, None, true)
            .is_err());
        assert!(state
            .acquire_lease(
                "client-b",
                "Agent B",
                "allow_halt",
                None,
                Some("User requested takeover".to_string()),
                true,
            )
            .is_ok());
    }

    #[test]
    fn jobs_expose_incremental_progress_and_result() {
        let state = DebugSessionControlState::default();
        let job = state
            .create_job("firmware_flash", Some("client-a".to_string()))
            .unwrap();
        assert!(state.create_job("firmware_flash", None).is_err());
        state.update_job(
            &job.id,
            "running",
            "write",
            50,
            "Writing firmware",
            Some("write started".to_string()),
        );
        let updated = state.get_job(&job.id).unwrap();
        assert_eq!(updated.progress, 50);
        assert_eq!(updated.logs, vec!["write started"]);
        assert_eq!(state.active_job().unwrap().id, job.id);

        state.finish_job(
            &job.id,
            "succeeded",
            "Done",
            Some(serde_json::json!({ "ok": true })),
            None,
            Vec::new(),
        );
        assert_eq!(state.get_job(&job.id).unwrap().status, "succeeded");
        assert!(state.active_job().is_none());
    }

    #[test]
    fn job_history_is_bounded() {
        let state = DebugSessionControlState::default();
        for index in 0..=MAX_JOB_HISTORY {
            let job = state.create_job("test", None).unwrap();
            state.finish_job(
                &job.id,
                "succeeded",
                format!("Done {index}"),
                None,
                None,
                Vec::new(),
            );
        }
        assert_eq!(state.list_jobs(MAX_JOB_HISTORY + 10).len(), MAX_JOB_HISTORY);
    }

    #[test]
    fn watch_set_receipt_round_trips() {
        let state = DebugSessionControlState::default();
        let receipt = state
            .set_watch_set_receipt(TelemetryWatchSetReceipt {
                request_id: "watch-set-1".to_string(),
                sets: vec!["can".to_string()],
                added: vec!["can_state".to_string()],
                already_subscribed: Vec::new(),
                rejected: Vec::new(),
                connected: true,
                polling: true,
                timestamp_ms: 0,
            })
            .unwrap();
        assert!(receipt.timestamp_ms > 0);
        assert_eq!(
            state.watch_set_receipt("watch-set-1").unwrap().added,
            vec!["can_state"]
        );
    }

    #[test]
    fn capture_context_is_frozen_by_capture_id() {
        let state = DebugSessionControlState::default();
        state.set_capture_trace_context(CaptureTraceContext {
            capture_id: "cap-1".to_string(),
            captured_at_ms: 123,
            active_config: None,
            firmware: None,
            openocd: None,
            last_flash: None,
        });
        assert_eq!(
            state.capture_trace_context("cap-1").unwrap().captured_at_ms,
            123
        );
    }
}
