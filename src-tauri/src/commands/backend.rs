use crate::types::BackendStatus;

#[tauri::command]
pub fn get_backend_status() -> BackendStatus {
    BackendStatus {
        app_name: "OctoLink".to_string(),
        backend: "Rust/Tauri".to_string(),
        status: "ready".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        message: "OctoLink backend is running".to_string(),
    }
}
