use std::io::{Read, Write};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

use crate::serial::port::{
    make_serial_status, map_data_bits, map_flow_control, map_parity, map_stop_bits,
};
use crate::state::SerialPortState;
use crate::types::*;
use crate::utils::time::timestamp_ms;

#[tauri::command]
pub fn list_serial_ports() -> Result<Vec<SerialPortInfoDto>, String> {
    let ports = serialport::available_ports().map_err(|e| e.to_string())?;
    Ok(ports
        .into_iter()
        .map(|p| {
            let port_type = match &p.port_type {
                serialport::SerialPortType::UsbPort(info) => SerialPortInfoDto {
                    port_name: p.port_name.clone(),
                    port_type: "usb".to_string(),
                    manufacturer: info.manufacturer.clone(),
                    product: info.product.clone(),
                    serial_number: info.serial_number.clone(),
                    vid: Some(info.vid),
                    pid: Some(info.pid),
                },
                serialport::SerialPortType::BluetoothPort => SerialPortInfoDto {
                    port_name: p.port_name.clone(),
                    port_type: "bluetooth".to_string(),
                    manufacturer: None,
                    product: None,
                    serial_number: None,
                    vid: None,
                    pid: None,
                },
                serialport::SerialPortType::PciPort => SerialPortInfoDto {
                    port_name: p.port_name.clone(),
                    port_type: "pci".to_string(),
                    manufacturer: None,
                    product: None,
                    serial_number: None,
                    vid: None,
                    pid: None,
                },
                _ => SerialPortInfoDto {
                    port_name: p.port_name.clone(),
                    port_type: "unknown".to_string(),
                    manufacturer: None,
                    product: None,
                    serial_number: None,
                    vid: None,
                    pid: None,
                },
            };
            port_type
        })
        .collect())
}

/// Inner open logic shared by the Tauri command and MCP tool.
/// This function is sync — it blocks to wait for the reader thread to exit.
/// Callers can wrap it in `tauri::async_runtime::spawn_blocking` if needed.
pub fn open_serial_inner(
    request: SerialOpenRequest,
    app: &AppHandle,
    state: &SerialPortState,
) -> Result<SerialStatus, String> {
    {
        let mut w = state.writer.lock().map_err(|e| e.to_string())?;
        *w = None;
    }
    state.running.store(false, Ordering::SeqCst);
    std::thread::sleep(Duration::from_millis(80));

    if let Ok(mut rx) = state.rx_bytes.lock() {
        *rx = 0;
    }
    if let Ok(mut tx) = state.tx_bytes.lock() {
        *tx = 0;
    }
    if let Ok(mut le) = state.last_error.lock() {
        *le = None;
    }

    let data_bits = map_data_bits(request.data_bits.unwrap_or(8));
    let stop_bits = map_stop_bits(request.stop_bits.unwrap_or(1));
    let parity = map_parity(&request.parity.as_deref().unwrap_or("none"));
    let flow_control = map_flow_control(&request.flow_control.as_deref().unwrap_or("none"));
    let timeout = Duration::from_millis(request.timeout_ms.unwrap_or(50));

    let port = serialport::new(&request.port_name, request.baud_rate)
        .data_bits(data_bits)
        .stop_bits(stop_bits)
        .parity(parity)
        .flow_control(flow_control)
        .timeout(timeout)
        .open()
        .map_err(|e| format!("Failed to open {}: {}", request.port_name, e))?;

    let mut reader_port = port
        .try_clone()
        .map_err(|e| format!("Failed to clone port: {}", e))?;

    {
        let mut w = state.writer.lock().map_err(|e| e.to_string())?;
        *w = Some(port);
    }
    {
        let mut pn = state.port_name.lock().map_err(|e| e.to_string())?;
        *pn = Some(request.port_name.clone());
    }
    {
        let mut br = state.baud_rate.lock().map_err(|e| e.to_string())?;
        *br = Some(request.baud_rate);
    }
    state.running.store(true, Ordering::SeqCst);

    let running_flag = Arc::clone(&state.running);
    let rx_bytes_shared = Arc::clone(&state.rx_bytes);
    let last_error_shared = Arc::clone(&state.last_error);
    let app_clone = app.clone();
    let port_name_clone = request.port_name.clone();

    std::thread::spawn(move || {
        let mut read_buf = vec![0u8; 4096];
        let mut coalesce_buf: Vec<u8> = Vec::with_capacity(4096);
        let mut coalesce_start: Option<std::time::Instant> = None;
        let coalesce_window = Duration::from_millis(8);
        let coalesce_max = 2048;

        // Flush accumulated bytes as a single serial-rx event
        let flush =
            |buf: &mut Vec<u8>, app: &AppHandle, port_name: &str, rx_bytes: &Arc<Mutex<u64>>| {
                if buf.is_empty() {
                    return;
                }
                let bytes = buf.clone();
                let text_lossy = String::from_utf8_lossy(&bytes).to_string();
                if let Ok(mut rx) = rx_bytes.lock() {
                    *rx += bytes.len() as u64;
                }
                let received_at_ms = timestamp_ms();
                let experiment = app.state::<crate::state::SerialExperimentState>();
                crate::serial::experiment::record_serial_bytes(
                    &experiment,
                    port_name,
                    &bytes,
                    received_at_ms,
                );
                let _ = app.emit(
                    "serial-rx",
                    SerialRxEvent {
                        port_name: port_name.to_string(),
                        bytes,
                        text_lossy,
                        timestamp_ms: received_at_ms,
                    },
                );
                buf.clear();
            };

        loop {
            if !running_flag.load(Ordering::SeqCst) {
                // Flush remaining bytes before exiting
                flush(
                    &mut coalesce_buf,
                    &app_clone,
                    &port_name_clone,
                    &rx_bytes_shared,
                );
                break;
            }
            match reader_port.read(&mut read_buf) {
                Ok(0) => {
                    // Idle — flush any pending coalesced bytes
                    flush(
                        &mut coalesce_buf,
                        &app_clone,
                        &port_name_clone,
                        &rx_bytes_shared,
                    );
                    coalesce_start = None;
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                }
                Ok(n) => {
                    coalesce_buf.extend_from_slice(&read_buf[..n]);
                    if coalesce_start.is_none() {
                        coalesce_start = Some(std::time::Instant::now());
                    }
                    // Flush if window expired or buffer is large enough
                    let should_flush = coalesce_buf.len() >= coalesce_max
                        || coalesce_start
                            .map(|s| s.elapsed() >= coalesce_window)
                            .unwrap_or(false);
                    if should_flush {
                        flush(
                            &mut coalesce_buf,
                            &app_clone,
                            &port_name_clone,
                            &rx_bytes_shared,
                        );
                        coalesce_start = None;
                    }
                }
                Err(ref e)
                    if e.kind() == std::io::ErrorKind::TimedOut
                        || e.kind() == std::io::ErrorKind::WouldBlock =>
                {
                    // Timeout — flush any pending bytes
                    flush(
                        &mut coalesce_buf,
                        &app_clone,
                        &port_name_clone,
                        &rx_bytes_shared,
                    );
                    coalesce_start = None;
                    continue;
                }
                Err(e) => {
                    flush(
                        &mut coalesce_buf,
                        &app_clone,
                        &port_name_clone,
                        &rx_bytes_shared,
                    );
                    if let Ok(mut le) = last_error_shared.lock() {
                        *le = Some(e.to_string());
                    }
                    let _ = app_clone.emit("serial-status-updated", &());
                    break;
                }
            }
        }
    });

    let _ = app.emit("serial-status-updated", &());
    Ok(make_serial_status(&state))
}

#[tauri::command]
pub fn open_serial(
    request: SerialOpenRequest,
    app: AppHandle,
    state: tauri::State<'_, SerialPortState>,
) -> Result<SerialStatus, String> {
    open_serial_inner(request, &app, &state)
}

/// Inner close logic shared by the Tauri command and MCP tool.
pub fn close_serial_inner(state: &SerialPortState) -> Result<SerialStatus, String> {
    state.running.store(false, Ordering::SeqCst);
    {
        let mut w = state.writer.lock().map_err(|e| e.to_string())?;
        *w = None;
    }
    {
        let mut pn = state.port_name.lock().map_err(|e| e.to_string())?;
        *pn = None;
    }
    {
        let mut br = state.baud_rate.lock().map_err(|e| e.to_string())?;
        *br = None;
    }
    Ok(make_serial_status(&state))
}

#[tauri::command]
pub fn close_serial(state: tauri::State<'_, SerialPortState>) -> Result<SerialStatus, String> {
    close_serial_inner(&state)
}

#[tauri::command]
pub fn get_serial_status(state: tauri::State<'_, SerialPortState>) -> Result<SerialStatus, String> {
    Ok(make_serial_status(&state))
}

#[tauri::command]
pub fn write_serial(
    request: SerialWriteRequest,
    state: tauri::State<'_, SerialPortState>,
) -> Result<SerialStatus, String> {
    let mut w = state.writer.lock().map_err(|e| e.to_string())?;
    let writer = w.as_mut().ok_or("Serial port is not open".to_string())?;
    writer
        .write_all(&request.data)
        .map_err(|e| format!("Write error: {}", e))?;
    writer.flush().map_err(|e| format!("Flush error: {}", e))?;
    if let Ok(mut tx) = state.tx_bytes.lock() {
        *tx += request.data.len() as u64;
    }
    Ok(make_serial_status(&state))
}

/// Inner clear-counters logic shared by the Tauri command and MCP tool.
pub fn clear_serial_counters_inner(state: &SerialPortState) -> Result<SerialStatus, String> {
    if let Ok(mut rx) = state.rx_bytes.lock() {
        *rx = 0;
    }
    if let Ok(mut tx) = state.tx_bytes.lock() {
        *tx = 0;
    }
    if let Ok(mut le) = state.last_error.lock() {
        *le = None;
    }
    Ok(make_serial_status(&state))
}

#[tauri::command]
pub fn clear_serial_counters(
    state: tauri::State<'_, SerialPortState>,
) -> Result<SerialStatus, String> {
    clear_serial_counters_inner(&state)
}
