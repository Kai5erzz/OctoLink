use tauri::AppHandle;
use tauri::Manager;

#[tauri::command]
pub fn octolink_window_minimize(app: AppHandle) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    win.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn octolink_window_toggle_maximize(app: AppHandle) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    let is_maximized = win.is_maximized().map_err(|e| e.to_string())?;
    if is_maximized {
        win.unmaximize().map_err(|e| e.to_string())
    } else {
        win.maximize().map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn octolink_window_close(app: AppHandle) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    win.close().map_err(|e| e.to_string())
}
