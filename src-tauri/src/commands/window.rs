use tauri::AppHandle;
use tauri::Manager;

#[tauri::command]
pub fn octolink_window_minimize(app: AppHandle) -> Result<(), String> {
    window_minimize(app, "main".to_string())
}

#[tauri::command]
pub fn octolink_window_toggle_maximize(app: AppHandle) -> Result<(), String> {
    window_toggle_maximize(app, "main".to_string())
}

#[tauri::command]
pub fn octolink_window_close(app: AppHandle) -> Result<(), String> {
    window_close(app, "main".to_string())
}

#[tauri::command]
pub fn window_minimize(app: AppHandle, label: String) -> Result<(), String> {
    let win = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("window '{label}' not found"))?;
    win.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn window_toggle_maximize(app: AppHandle, label: String) -> Result<(), String> {
    let win = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("window '{label}' not found"))?;
    let is_maximized = win.is_maximized().map_err(|e| e.to_string())?;
    if is_maximized {
        win.unmaximize().map_err(|e| e.to_string())
    } else {
        win.maximize().map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn window_close(app: AppHandle, label: String) -> Result<(), String> {
    let win = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("window '{label}' not found"))?;
    win.close().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_agent_debug_inspector(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("inspector") {
        win.show().map_err(|e| e.to_string())?;
        win.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }

    let app_for_window = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::WebviewUrl;
        use tauri::WebviewWindowBuilder;

        WebviewWindowBuilder::new(
            &app_for_window,
            "inspector",
            WebviewUrl::App("index.html".into()),
        )
        .title("OctoLink Agent Debug Inspector")
        .inner_size(1280.0, 820.0)
        .min_inner_size(800.0, 500.0)
        .decorations(false)
        .visible(true)
        .focused(true)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
