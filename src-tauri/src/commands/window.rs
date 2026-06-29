use tauri::AppHandle;
use tauri::Manager;
use tauri::PhysicalPosition;
use tauri::Position;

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
    close_octo_pet_if_open(&app);
    window_close(app, "main".to_string())
}

pub fn close_octo_pet_if_open(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("octopet") {
        let _ = win.close();
    }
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
pub fn move_octo_pet_by_delta(app: AppHandle, dx: i32, dy: i32) -> Result<(), String> {
    let win = app
        .get_webview_window("octopet")
        .ok_or_else(|| "window 'octopet' not found".to_string())?;
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let next = PhysicalPosition::new(pos.x + dx, pos.y + dy);
    win.set_position(Position::Physical(next))
        .map_err(|e| e.to_string())
}

/// Get the octopet window position in logical (CSS-pixel) coordinates.
/// Used as the anchor for the JS fallback drag handler.
#[tauri::command]
pub fn octopet_get_position(app: AppHandle) -> Result<(f64, f64), String> {
    let win = app
        .get_webview_window("octopet")
        .ok_or_else(|| "window 'octopet' not found".to_string())?;
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let scale = win.scale_factor().map_err(|e| e.to_string())?;
    Ok((pos.x as f64 / scale, pos.y as f64 / scale))
}

/// Move the octopet window to an absolute logical (CSS-pixel) position.
/// Called by the JS fallback drag handler on each pointer-move.
#[tauri::command]
pub fn octopet_set_position(app: AppHandle, x: f64, y: f64) -> Result<(), String> {
    let win = app
        .get_webview_window("octopet")
        .ok_or_else(|| "window 'octopet' not found".to_string())?;
    use tauri::LogicalPosition;
    win.set_position(Position::Logical(LogicalPosition::new(x, y)))
        .map_err(|e| e.to_string())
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

#[tauri::command]
pub async fn open_pid_tuner_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("pid-tuner") {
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
            "pid-tuner",
            WebviewUrl::App("index.html?window=pid-tuner".into()),
        )
        .title("OctoLink PID Agent Tuner")
        .inner_size(1180.0, 760.0)
        .min_inner_size(900.0, 560.0)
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

#[tauri::command]
pub async fn open_octo_pet(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("octopet") {
        win.show().map_err(|e| e.to_string())?;
        return Ok(());
    }

    let app_for_window = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::LogicalPosition;
        use tauri::WebviewUrl;
        use tauri::WebviewWindowBuilder;

        let maybe_monitor = app_for_window.primary_monitor().ok().flatten();
        let position = maybe_monitor.map(|monitor| {
            let size = monitor.size();
            let scale = monitor.scale_factor();
            let width = size.width as f64 / scale;
            let height = size.height as f64 / scale;
            LogicalPosition::new((width - 250.0).max(20.0), (height - 270.0).max(20.0))
        });

        let mut builder = WebviewWindowBuilder::new(
            &app_for_window,
            "octopet",
            WebviewUrl::App("index.html?window=pet".into()),
        )
        .title("OctoPet")
        .inner_size(220.0, 220.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(true)
        .focused(false);

        if let Some(pos) = position {
            builder = builder.position(pos.x, pos.y);
        }

        builder.build().map(|_| ()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
