use serde_json::Value;
use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Output;
use std::time::{Duration, UNIX_EPOCH};
use tokio::process::Command;
use tokio::time::timeout;

use crate::process::configure_tokio_no_window;

const ENGINE_DIRECTORY_NAME: &str = "octolab-engine";
const ENGINE_PACKAGE_NAME: &str = "octolab_engine";
const DEFAULT_PROCESS_TIMEOUT: Duration = Duration::from_secs(120);
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_LISTED_RUNS: usize = 40;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PythonLauncher {
    pub program: OsString,
    pub prefix_args: Vec<OsString>,
}

impl PythonLauncher {
    fn display_name(&self) -> String {
        std::iter::once(self.program.to_string_lossy().into_owned())
            .chain(
                self.prefix_args
                    .iter()
                    .map(|arg| arg.to_string_lossy().into_owned()),
            )
            .collect::<Vec<_>>()
            .join(" ")
    }
}

#[derive(Debug)]
pub struct PythonProbe {
    pub launcher: PythonLauncher,
    pub version: String,
}

pub fn python_launchers() -> Vec<PythonLauncher> {
    vec![
        PythonLauncher {
            program: OsString::from("python"),
            prefix_args: Vec::new(),
        },
        PythonLauncher {
            program: OsString::from("py"),
            prefix_args: vec![OsString::from("-3.10")],
        },
    ]
}

/// Produces deterministic search locations without consulting the filesystem.
/// An explicit development override wins, followed by repository-local paths.
pub fn engine_candidates(
    explicit: Option<&Path>,
    current_dir: &Path,
    manifest_dir: &Path,
    resource_dir: Option<&Path>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(path) = explicit {
        candidates.push(if path.is_absolute() {
            path.to_path_buf()
        } else {
            current_dir.join(path)
        });
    }
    candidates.push(current_dir.join(ENGINE_DIRECTORY_NAME));
    if let Some(parent) = current_dir.parent() {
        candidates.push(parent.join(ENGINE_DIRECTORY_NAME));
    }
    if let Some(repository_root) = manifest_dir.parent() {
        candidates.push(repository_root.join(ENGINE_DIRECTORY_NAME));
        if let Some(repository_parent) = repository_root.parent() {
            candidates.push(repository_parent.join(ENGINE_DIRECTORY_NAME));
        }
    }
    if let Some(resource_dir) = resource_dir {
        candidates.push(resource_dir.join(ENGINE_DIRECTORY_NAME));
        candidates.push(resource_dir.join("_up_").join(ENGINE_DIRECTORY_NAME));
        candidates.push(resource_dir.join("resources").join(ENGINE_DIRECTORY_NAME));
    }

    let mut seen = HashSet::new();
    candidates
        .into_iter()
        .map(|path| normalize_lexically(&path))
        .filter(|path| seen.insert(path.clone()))
        .collect()
}

fn is_engine_directory(path: &Path) -> bool {
    path.is_dir()
        && (path.join("pyproject.toml").is_file()
            || path.join(ENGINE_PACKAGE_NAME).join("__init__.py").is_file())
}

pub fn locate_engine(
    explicit: Option<&Path>,
    current_dir: &Path,
    manifest_dir: &Path,
    resource_dir: Option<&Path>,
) -> Option<PathBuf> {
    engine_candidates(explicit, current_dir, manifest_dir, resource_dir)
        .into_iter()
        .find(|candidate| is_engine_directory(candidate))
}

pub fn resolve_workspace_path(input: Option<&str>, current_dir: &Path) -> PathBuf {
    let selected = input
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| current_dir.to_path_buf());
    let absolute = if selected.is_absolute() {
        selected
    } else {
        current_dir.join(selected)
    };
    normalize_lexically(&absolute)
}

pub fn runs_directory(workspace: &Path) -> PathBuf {
    workspace.join(".octolab").join("runs")
}

pub fn canonical_workspace(input: Option<&str>, current_dir: &Path) -> Result<PathBuf, String> {
    let workspace = resolve_workspace_path(input, current_dir);
    let canonical = workspace.canonicalize().map_err(|error| {
        format!(
            "OctoLab workspace does not exist or cannot be opened ({}): {error}",
            workspace.display()
        )
    })?;
    if canonical.is_dir() {
        return Ok(canonical);
    }
    if canonical.is_file() {
        return canonical.parent().map(Path::to_path_buf).ok_or_else(|| {
            format!(
                "OctoLab workspace file has no parent directory: {}",
                canonical.display()
            )
        });
    }
    Err(format!(
        "OctoLab workspace is neither a file nor a directory: {}",
        canonical.display()
    ))
}

/// Creates the only directory to which the demo command is allowed to write.
/// Canonicalization also rejects an existing `.octolab` symlink that escapes
/// from the selected workspace.
pub fn prepare_runs_directory(workspace: &Path) -> Result<PathBuf, String> {
    let requested = runs_directory(workspace);
    let octolab_directory = workspace.join(".octolab");
    if octolab_directory.exists() {
        let canonical_octolab = octolab_directory.canonicalize().map_err(|error| {
            format!(
                "Failed to resolve OctoLab data directory ({}): {error}",
                octolab_directory.display()
            )
        })?;
        if !canonical_octolab.starts_with(workspace) {
            return Err(format!(
                "Refusing to write outside the selected OctoLab workspace: {}",
                canonical_octolab.display()
            ));
        }
    }
    fs::create_dir_all(&requested).map_err(|error| {
        format!(
            "Failed to create OctoLab runs directory ({}): {error}",
            requested.display()
        )
    })?;
    let canonical = requested.canonicalize().map_err(|error| {
        format!(
            "Failed to resolve OctoLab runs directory ({}): {error}",
            requested.display()
        )
    })?;
    if !canonical.starts_with(workspace) {
        return Err(format!(
            "Refusing to write outside the selected OctoLab workspace: {}",
            canonical.display()
        ));
    }
    Ok(canonical)
}

pub fn existing_runs_directory(workspace: &Path) -> Result<Option<PathBuf>, String> {
    let requested = runs_directory(workspace);
    if !requested.exists() {
        return Ok(None);
    }
    let canonical = requested.canonicalize().map_err(|error| {
        format!(
            "Failed to resolve OctoLab runs directory ({}): {error}",
            requested.display()
        )
    })?;
    if !canonical.starts_with(workspace) {
        return Err(format!(
            "Refusing to read outside the selected OctoLab workspace: {}",
            canonical.display()
        ));
    }
    Ok(Some(canonical))
}

pub async fn probe_python(engine_dir: Option<&Path>) -> Result<PythonProbe, Vec<String>> {
    let mut diagnostics = Vec::new();
    for launcher in python_launchers() {
        match run_python(&launcher, None, &["--version"], PROBE_TIMEOUT).await {
            Ok(output) if output.status.success() => {
                let version = combined_output(&output);
                if let Some(engine_dir) = engine_dir {
                    match run_python(
                        &launcher,
                        Some(engine_dir),
                        &["-m", ENGINE_PACKAGE_NAME, "--help"],
                        PROBE_TIMEOUT,
                    )
                    .await
                    {
                        Ok(module_output) if module_output.status.success() => {
                            return Ok(PythonProbe { launcher, version });
                        }
                        Ok(module_output) => diagnostics.push(format!(
                            "{} cannot import octolab_engine: {}",
                            launcher.display_name(),
                            error_output(&module_output)
                        )),
                        Err(error) => diagnostics.push(format!(
                            "{} could not probe octolab_engine: {error}",
                            launcher.display_name()
                        )),
                    }
                } else {
                    return Ok(PythonProbe { launcher, version });
                }
            }
            Ok(output) => diagnostics.push(format!(
                "{} is unavailable: {}",
                launcher.display_name(),
                error_output(&output)
            )),
            Err(error) => diagnostics.push(format!(
                "{} is unavailable: {error}",
                launcher.display_name()
            )),
        }
    }
    Err(diagnostics)
}

pub async fn run_demo_process(
    launcher: &PythonLauncher,
    engine_dir: &Path,
    output_dir: &Path,
    seed: u64,
) -> Result<Value, String> {
    let output_dir_arg = output_dir.as_os_str();
    let seed_arg = seed.to_string();
    let mut command = Command::new(&launcher.program);
    configure_tokio_no_window(&mut command);
    command
        .args(&launcher.prefix_args)
        .arg("-m")
        .arg(ENGINE_PACKAGE_NAME)
        .arg("demo")
        .arg("--output-dir")
        .arg(output_dir_arg)
        .arg("--seed")
        .arg(seed_arg)
        .current_dir(engine_dir)
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("PYTHONUTF8", "1")
        .kill_on_drop(true);

    let output = timeout(DEFAULT_PROCESS_TIMEOUT, command.output())
        .await
        .map_err(|_| "OctoLab demo timed out after 120 seconds".to_owned())?
        .map_err(|error| format!("Failed to start OctoLab demo: {error}"))?;

    if !output.status.success() {
        return Err(format!(
            "OctoLab demo failed with exit code {}: {}",
            output
                .status
                .code()
                .map(|code| code.to_string())
                .unwrap_or_else(|| "unknown".to_owned()),
            error_output(&output)
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_last_json_line(&stdout)
}

pub async fn run_serial_import_process(
    launcher: &PythonLauncher,
    engine_dir: &Path,
    output_dir: &Path,
    training_bundle: &Path,
    validation_bundle: &Path,
    seed: u64,
) -> Result<Value, String> {
    let seed_arg = seed.to_string();
    let mut command = Command::new(&launcher.program);
    configure_tokio_no_window(&mut command);
    command
        .args(&launcher.prefix_args)
        .arg("-m")
        .arg(ENGINE_PACKAGE_NAME)
        .arg("serial-import")
        .arg("--output-dir")
        .arg(output_dir)
        .arg("--training-bundle")
        .arg(training_bundle)
        .arg("--validation-bundle")
        .arg(validation_bundle)
        .arg("--seed")
        .arg(seed_arg)
        .current_dir(engine_dir)
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("PYTHONUTF8", "1")
        .kill_on_drop(true);

    let output = timeout(DEFAULT_PROCESS_TIMEOUT, command.output())
        .await
        .map_err(|_| "OctoLab serial import timed out after 120 seconds".to_owned())?
        .map_err(|error| format!("Failed to start OctoLab serial import: {error}"))?;

    if !output.status.success() {
        return Err(format!(
            "OctoLab serial import failed with exit code {}: {}",
            output
                .status
                .code()
                .map(|code| code.to_string())
                .unwrap_or_else(|| "unknown".to_owned()),
            error_output(&output)
        ));
    }

    parse_last_json_line(&String::from_utf8_lossy(&output.stdout))
}

pub fn parse_last_json_line(stdout: &str) -> Result<Value, String> {
    let line = stdout
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .ok_or_else(|| "OctoLab engine produced no JSON result".to_owned())?;
    serde_json::from_str(line.trim())
        .map_err(|error| format!("OctoLab engine returned invalid JSON on its last line: {error}"))
}

pub fn list_run_reports(runs_dir: &Path) -> Vec<Value> {
    let Ok(entries) = fs::read_dir(runs_dir) else {
        return Vec::new();
    };
    let mut reports = Vec::new();
    for entry in entries.flatten() {
        let report_path = entry.path().join("report.json");
        if !report_path.is_file() {
            continue;
        }
        let Ok(contents) = fs::read_to_string(&report_path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&contents) else {
            continue;
        };
        let sort_key = report_sort_key(&value).unwrap_or_else(|| {
            fs::metadata(&report_path)
                .and_then(|metadata| metadata.modified())
                .ok()
                .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
                .map(|duration| format!("{:020}", duration.as_millis()))
                .unwrap_or_default()
        });
        reports.push((sort_key, value));
    }
    reports.sort_by(|left, right| right.0.cmp(&left.0));
    reports.truncate(MAX_LISTED_RUNS);
    reports.into_iter().map(|(_, value)| value).collect()
}

fn report_sort_key(value: &Value) -> Option<String> {
    [
        "createdAt",
        "created_at",
        "timestamp",
        "generatedAt",
        "generated_at",
        "runId",
        "run_id",
    ]
    .iter()
    .find_map(|field| match value.get(field) {
        Some(Value::String(value)) => Some(value.clone()),
        Some(Value::Number(value)) => Some(format!("{:020}", value)),
        _ => None,
    })
}

async fn run_python(
    launcher: &PythonLauncher,
    current_dir: Option<&Path>,
    args: &[&str],
    duration: Duration,
) -> Result<Output, String> {
    let mut command = Command::new(&launcher.program);
    configure_tokio_no_window(&mut command);
    command
        .args(&launcher.prefix_args)
        .args(args)
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("PYTHONUTF8", "1")
        .kill_on_drop(true);
    if let Some(current_dir) = current_dir {
        command.current_dir(current_dir);
    }
    timeout(duration, command.output())
        .await
        .map_err(|_| format!("timed out after {} seconds", duration.as_secs()))?
        .map_err(|error| error.to_string())
}

fn combined_output(output: &Output) -> String {
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if !stdout.is_empty() {
        stdout
    } else {
        String::from_utf8_lossy(&output.stderr).trim().to_owned()
    }
}

fn error_output(output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if stderr.is_empty() && stdout.is_empty() {
        "no diagnostic output".to_owned()
    } else if stderr.is_empty() {
        stdout
    } else if stdout.is_empty() {
        stderr
    } else {
        format!("{stderr}; stdout: {stdout}")
    }
}

fn normalize_lexically(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            component => normalized.push(component.as_os_str()),
        }
    }
    normalized
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn test_directory(label: &str) -> PathBuf {
        let counter = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "octolink-octolab-{label}-{}-{counter}",
            std::process::id()
        ))
    }

    #[test]
    fn explicit_engine_location_has_priority() {
        let root = test_directory("engine-location");
        let explicit = root.join("custom-engine");
        fs::create_dir_all(explicit.join(ENGINE_PACKAGE_NAME)).unwrap();
        fs::write(explicit.join(ENGINE_PACKAGE_NAME).join("__init__.py"), "").unwrap();

        let located = locate_engine(Some(&explicit), &root, &root.join("src-tauri"), None);
        assert_eq!(located, Some(explicit));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn repository_local_engine_is_a_search_candidate() {
        let repository = Path::new("C:/projects/octolink");
        let candidates = engine_candidates(None, repository, &repository.join("src-tauri"), None);
        assert_eq!(candidates.first(), Some(&repository.join("octolab-engine")));
        assert_eq!(
            candidates
                .iter()
                .filter(|path| **path == repository.join("octolab-engine"))
                .count(),
            1
        );
    }

    #[test]
    fn packaged_resource_layouts_are_search_candidates() {
        let repository = Path::new("C:/projects/octolink");
        let resources = Path::new("C:/Program Files/OctoLink/resources");
        let candidates = engine_candidates(
            None,
            repository,
            &repository.join("src-tauri"),
            Some(resources),
        );
        assert!(candidates.contains(&resources.join("octolab-engine")));
        assert!(candidates.contains(&resources.join("_up_").join("octolab-engine")));
        assert!(candidates.contains(&resources.join("resources").join("octolab-engine")));
    }

    #[test]
    fn locates_engine_from_packaged_resources() {
        let root = test_directory("packaged-engine");
        let current = root.join("working-directory");
        let manifest = root.join("source-missing").join("src-tauri");
        let resources = root.join("installed-resources");
        let packaged_engine = resources.join("octolab-engine");
        fs::create_dir_all(packaged_engine.join(ENGINE_PACKAGE_NAME)).unwrap();
        fs::write(
            packaged_engine
                .join(ENGINE_PACKAGE_NAME)
                .join("__init__.py"),
            "",
        )
        .unwrap();

        let located = locate_engine(None, &current, &manifest, Some(&resources));
        assert_eq!(located, Some(packaged_engine));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn parses_only_the_last_non_empty_json_line() {
        let parsed =
            parse_last_json_line("starting demo\n{\"ignored\":true}\n\n{\"passed\":true}\n")
                .unwrap();
        assert_eq!(parsed["passed"], Value::Bool(true));
        assert!(parsed.get("ignored").is_none());
    }

    #[test]
    fn rejects_invalid_last_output_line() {
        let error = parse_last_json_line("{\"valid\":true}\nnot json\n").unwrap_err();
        assert!(error.contains("invalid JSON"));
    }

    #[test]
    fn workspace_defaults_safely_and_resolves_relative_input() {
        let cwd = Path::new("C:/projects/octolink");
        assert_eq!(resolve_workspace_path(None, cwd), cwd);
        assert_eq!(resolve_workspace_path(Some("  "), cwd), cwd);
        assert_eq!(
            resolve_workspace_path(Some("fixtures/../workspace"), cwd),
            cwd.join("workspace")
        );
        assert_eq!(runs_directory(cwd), cwd.join(".octolab").join("runs"));
    }

    #[test]
    fn workspace_file_uses_its_parent_directory() {
        let root = test_directory("workspace-file");
        fs::create_dir_all(&root).unwrap();
        let workspace_file = root.join("project.octolink");
        fs::write(&workspace_file, "{}").unwrap();

        let resolved = canonical_workspace(workspace_file.to_str(), Path::new("C:/unused"))
            .expect("workspace file should resolve to its parent directory");
        assert_eq!(resolved, root.canonicalize().unwrap());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn report_listing_skips_damage_and_sorts_newest_first() {
        let runs = test_directory("reports");
        fs::create_dir_all(runs.join("older")).unwrap();
        fs::create_dir_all(runs.join("newer")).unwrap();
        fs::create_dir_all(runs.join("broken")).unwrap();
        fs::write(
            runs.join("older").join("report.json"),
            r#"{"runId":"older","createdAt":"2026-01-01T00:00:00Z"}"#,
        )
        .unwrap();
        fs::write(
            runs.join("newer").join("report.json"),
            r#"{"runId":"newer","createdAt":"2026-02-01T00:00:00Z"}"#,
        )
        .unwrap();
        fs::write(runs.join("broken").join("report.json"), "not json").unwrap();

        let reports = list_run_reports(&runs);
        assert_eq!(reports.len(), 2);
        assert_eq!(reports[0]["runId"], "newer");
        assert_eq!(reports[1]["runId"], "older");
        let _ = fs::remove_dir_all(runs);
    }

    #[test]
    fn report_listing_is_bounded_to_the_latest_forty_runs() {
        let runs = test_directory("bounded-reports");
        for index in 0..45 {
            let run = runs.join(format!("run-{index:02}"));
            fs::create_dir_all(&run).unwrap();
            fs::write(
                run.join("report.json"),
                format!(
                    r#"{{"runId":"run-{index:02}","createdAt":"2026-08-02T00:{index:02}:00Z"}}"#
                ),
            )
            .unwrap();
        }

        let reports = list_run_reports(&runs);
        assert_eq!(reports.len(), MAX_LISTED_RUNS);
        assert_eq!(reports[0]["runId"], "run-44");
        assert_eq!(reports[39]["runId"], "run-05");
        let _ = fs::remove_dir_all(runs);
    }
}
