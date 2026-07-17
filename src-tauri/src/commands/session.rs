use crate::session_control::{
    ActiveWorkspaceConfig, DebugSessionControlState, TelemetryWatchSetReceipt,
};

#[tauri::command]
pub fn set_active_workspace_config(
    config: ActiveWorkspaceConfig,
    state: tauri::State<'_, DebugSessionControlState>,
) -> ActiveWorkspaceConfig {
    state.set_active_config(config)
}

#[tauri::command]
pub fn get_active_workspace_config(
    state: tauri::State<'_, DebugSessionControlState>,
) -> Option<ActiveWorkspaceConfig> {
    state.active_config()
}

#[tauri::command]
pub fn set_telemetry_watch_set_receipt(
    receipt: TelemetryWatchSetReceipt,
    state: tauri::State<'_, DebugSessionControlState>,
) -> Result<TelemetryWatchSetReceipt, String> {
    state.set_watch_set_receipt(receipt)
}
