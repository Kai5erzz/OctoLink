use crate::octolab;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OctoLabDemoRequest {
    pub workspace_path: Option<String>,
    pub seed: Option<u64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OctoLabListRunsRequest {
    pub workspace_path: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OctoLabSerialImportRequest {
    pub workspace_path: Option<String>,
    pub training_bundle_dir: String,
    pub validation_bundle_dir: String,
    pub seed: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OctoLabEngineStatus {
    pub available: bool,
    pub engine_path: Option<String>,
    pub python_command: Option<String>,
    pub python_version: Option<String>,
    pub diagnostics: Vec<String>,
}

#[tauri::command]
pub async fn octolab_engine_status(app: AppHandle) -> Result<OctoLabEngineStatus, String> {
    let current_dir = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let mut diagnostics = Vec::new();
    let resource_dir = match app.path().resource_dir() {
        Ok(path) => {
            if !path.is_dir() {
                diagnostics.push(format!(
                    "OctoLab application resource directory is missing: {}",
                    path.display()
                ));
            }
            Some(path)
        }
        Err(error) => {
            diagnostics.push(format!(
                "Failed to resolve OctoLab application resource directory: {error}"
            ));
            None
        }
    };
    let engine = locate_engine_from_environment(&current_dir, resource_dir.as_deref());

    if engine.is_none() {
        diagnostics.push(
            "octolab-engine was not found in OCTOLAB_ENGINE_DIR, the repository, or application resources"
                .to_owned(),
        );
    }

    let probe = match octolab::probe_python(engine.as_deref()).await {
        Ok(probe) => Some(probe),
        Err(probe_diagnostics) => {
            diagnostics.extend(probe_diagnostics);
            None
        }
    };
    let available = engine.is_some() && probe.is_some();

    Ok(OctoLabEngineStatus {
        available,
        engine_path: engine.map(|path| path.to_string_lossy().into_owned()),
        python_command: probe
            .as_ref()
            .map(|probe| launcher_display_name(&probe.launcher)),
        python_version: probe.map(|probe| probe.version),
        diagnostics,
    })
}

#[tauri::command]
pub async fn octolab_run_demo(
    app: AppHandle,
    request: OctoLabDemoRequest,
) -> Result<Value, String> {
    let current_dir = std::env::current_dir()
        .map_err(|error| format!("Failed to resolve current directory: {error}"))?;
    let workspace = octolab::canonical_workspace(request.workspace_path.as_deref(), &current_dir)?;
    let resource_dir = app.path().resource_dir().ok();
    let engine = locate_engine_from_environment(&current_dir, resource_dir.as_deref()).ok_or_else(|| {
        "octolab-engine was not found in OCTOLAB_ENGINE_DIR, the repository, or application resources"
            .to_owned()
    })?;
    let python = octolab::probe_python(Some(&engine))
        .await
        .map_err(|diagnostics| diagnostics.join("; "))?;
    let runs_dir = octolab::prepare_runs_directory(&workspace)?;

    octolab::run_demo_process(
        &python.launcher,
        &engine,
        &runs_dir,
        request.seed.unwrap_or(42),
    )
    .await
}

#[tauri::command]
pub async fn octolab_run_serial_import(
    app: AppHandle,
    request: OctoLabSerialImportRequest,
) -> Result<Value, String> {
    let current_dir = std::env::current_dir()
        .map_err(|error| format!("Failed to resolve current directory: {error}"))?;
    let workspace = octolab::canonical_workspace(request.workspace_path.as_deref(), &current_dir)?;
    let resource_dir = app.path().resource_dir().ok();
    let engine = locate_engine_from_environment(&current_dir, resource_dir.as_deref()).ok_or_else(|| {
        "octolab-engine was not found in OCTOLAB_ENGINE_DIR, the repository, or application resources"
            .to_owned()
    })?;
    let python = octolab::probe_python(Some(&engine))
        .await
        .map_err(|diagnostics| diagnostics.join("; "))?;
    let runs_dir = octolab::prepare_runs_directory(&workspace)?;
    let training_bundle = canonical_bundle_directory(&request.training_bundle_dir, "training")?;
    let validation_bundle =
        canonical_bundle_directory(&request.validation_bundle_dir, "validation")?;

    octolab::run_serial_import_process(
        &python.launcher,
        &engine,
        &runs_dir,
        &training_bundle,
        &validation_bundle,
        request.seed.unwrap_or(42),
    )
    .await
}

#[tauri::command]
pub fn octolab_list_runs(request: OctoLabListRunsRequest) -> Result<Vec<Value>, String> {
    let current_dir = std::env::current_dir()
        .map_err(|error| format!("Failed to resolve current directory: {error}"))?;
    let workspace =
        octolab::resolve_workspace_path(request.workspace_path.as_deref(), &current_dir);
    if !workspace.exists() {
        return Ok(Vec::new());
    }
    let workspace = octolab::canonical_workspace(request.workspace_path.as_deref(), &current_dir)?;
    let Some(runs_dir) = octolab::existing_runs_directory(&workspace)? else {
        return Ok(Vec::new());
    };
    Ok(octolab::list_run_reports(&runs_dir))
}

fn locate_engine_from_environment(
    current_dir: &Path,
    resource_dir: Option<&Path>,
) -> Option<PathBuf> {
    let explicit = std::env::var_os("OCTOLAB_ENGINE_DIR").map(PathBuf::from);
    octolab::locate_engine(
        explicit.as_deref(),
        current_dir,
        Path::new(env!("CARGO_MANIFEST_DIR")),
        resource_dir,
    )
}

fn launcher_display_name(launcher: &octolab::PythonLauncher) -> String {
    std::iter::once(launcher.program.to_string_lossy().into_owned())
        .chain(
            launcher
                .prefix_args
                .iter()
                .map(|arg| arg.to_string_lossy().into_owned()),
        )
        .collect::<Vec<_>>()
        .join(" ")
}

fn canonical_bundle_directory(input: &str, label: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(input.trim());
    if input.trim().is_empty() {
        return Err(format!("OctoLab {label} bundle path is empty"));
    }
    let canonical = path.canonicalize().map_err(|error| {
        format!(
            "OctoLab {label} bundle does not exist or cannot be opened ({}): {error}",
            path.display()
        )
    })?;
    if !canonical.is_dir() {
        return Err(format!(
            "OctoLab {label} bundle is not a directory: {}",
            canonical.display()
        ));
    }
    Ok(canonical)
}
