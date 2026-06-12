use std::sync::{Arc, Mutex};

/// Parse an OpenOCD log line and update readiness flags.
pub fn parse_openocd_line(
    line: &str,
    gdb: &Arc<Mutex<bool>>,
    tel: &Arc<Mutex<bool>>,
    tcl: &Arc<Mutex<bool>>,
    tgt: &Arc<Mutex<bool>>,
    ti: &Arc<Mutex<Option<String>>>,
    le: &Arc<Mutex<Option<String>>>,
) {
    let lower = line.to_lowercase();

    // Skip noise from port probing or existing GDB connections
    if lower.contains("bad file descriptor")
        || lower.contains("attempted 'gdb' connection rejected")
        || lower.contains("rejected 'gdb' connection")
        || lower.contains("dropped 'telnet' connection")
        || lower.contains("dropped 'tcl' connection")
    {
        return;
    }

    // Server ready
    if lower.contains("listening on port 3333") || lower.contains("starting gdb server on 3333") {
        if let Ok(mut r) = gdb.lock() {
            *r = true;
        }
    }
    if lower.contains("listening on port 4444") || lower.contains("starting telnet server on 4444")
    {
        if let Ok(mut r) = tel.lock() {
            *r = true;
        }
    }
    if lower.contains("listening on port 6666") || lower.contains("starting tcl server on 6666") {
        if let Ok(mut r) = tcl.lock() {
            *r = true;
        }
    }

    // Target ready
    if lower.contains("cortex-m")
        || lower.contains("processor detected")
        || lower.contains("target has")
        || lower.contains("examination succeed")
        || lower.contains("swd dpidr")
    {
        if let Ok(mut r) = tgt.lock() {
            *r = true;
        }
        if let Ok(mut i) = ti.lock() {
            *i = Some(line.trim().to_string());
        }
    }

    // Target errors
    if lower.contains("cmd_connect failed")
        || lower.contains("cmd_info failed")
        || lower.contains("cannot read idr")
        || lower.contains("error submitting usb write")
        || lower.contains("target examination failed")
        || lower.contains("protocol error with rcmd")
    {
        if let Ok(mut r) = tgt.lock() {
            *r = false;
        }
        if let Ok(mut e) = le.lock() {
            *e = Some(line.trim().to_string());
        }
    }
    if lower.starts_with("error:") {
        if let Ok(mut e) = le.lock() {
            *e = Some(line.trim().to_string());
        }
    }
}
