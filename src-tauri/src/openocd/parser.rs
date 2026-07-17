use std::sync::{Arc, Mutex};

use crate::state::OpenOcdProcessState;

#[derive(Clone)]
pub struct OpenOcdParserState {
    gdb_server_ready: Arc<Mutex<bool>>,
    telnet_server_ready: Arc<Mutex<bool>>,
    tcl_server_ready: Arc<Mutex<bool>>,
    target_ready: Arc<Mutex<bool>>,
    target_info: Arc<Mutex<Option<String>>>,
    dpidr: Arc<Mutex<Option<String>>>,
    last_error: Arc<Mutex<Option<String>>>,
}

impl From<&OpenOcdProcessState> for OpenOcdParserState {
    fn from(state: &OpenOcdProcessState) -> Self {
        Self {
            gdb_server_ready: Arc::clone(&state.gdb_server_ready),
            telnet_server_ready: Arc::clone(&state.telnet_server_ready),
            tcl_server_ready: Arc::clone(&state.tcl_server_ready),
            target_ready: Arc::clone(&state.target_ready),
            target_info: Arc::clone(&state.target_info),
            dpidr: Arc::clone(&state.dpidr),
            last_error: Arc::clone(&state.last_error),
        }
    }
}

/// Parse an OpenOCD log line and update readiness flags.
pub fn parse_openocd_line(line: &str, state: &OpenOcdParserState) {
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
        if let Ok(mut r) = state.gdb_server_ready.lock() {
            *r = true;
        }
    }
    if lower.contains("listening on port 4444") || lower.contains("starting telnet server on 4444")
    {
        if let Ok(mut r) = state.telnet_server_ready.lock() {
            *r = true;
        }
    }
    if lower.contains("listening on port 6666") || lower.contains("starting tcl server on 6666") {
        if let Ok(mut r) = state.tcl_server_ready.lock() {
            *r = true;
        }
    }

    let detected_dpidr = lower
        .contains("swd dpidr")
        .then(|| crate::session_control::first_hex_token(line))
        .flatten();

    // Target ready
    if lower.contains("cortex-m")
        || lower.contains("processor detected")
        || lower.contains("target has")
        || lower.contains("examination succeed")
        || detected_dpidr.is_some()
    {
        if let Ok(mut r) = state.target_ready.lock() {
            *r = true;
        }
        if let Ok(mut i) = state.target_info.lock() {
            *i = Some(line.trim().to_string());
        }
    }

    if let Some(value) = detected_dpidr {
        if let Ok(mut detected) = state.dpidr.lock() {
            *detected = Some(value);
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
        if let Ok(mut r) = state.target_ready.lock() {
            *r = false;
        }
        if let Ok(mut e) = state.last_error.lock() {
            *e = Some(line.trim().to_string());
        }
    }
    if lower.starts_with("error:") {
        if let Ok(mut e) = state.last_error.lock() {
            *e = Some(line.trim().to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captures_detected_swd_dpidr() {
        let gdb = Arc::new(Mutex::new(false));
        let telnet = Arc::new(Mutex::new(false));
        let tcl = Arc::new(Mutex::new(false));
        let target = Arc::new(Mutex::new(false));
        let target_info = Arc::new(Mutex::new(None));
        let dpidr = Arc::new(Mutex::new(None));
        let error = Arc::new(Mutex::new(None));

        let state = OpenOcdParserState {
            gdb_server_ready: gdb,
            telnet_server_ready: telnet,
            tcl_server_ready: tcl,
            target_ready: target,
            target_info,
            dpidr,
            last_error: error,
        };

        parse_openocd_line("Info : SWD DPIDR 0x0bc11477", &state);

        assert!(*state.target_ready.lock().unwrap());
        assert_eq!(state.dpidr.lock().unwrap().as_deref(), Some("0x0BC11477"));
    }

    #[test]
    fn does_not_mark_target_ready_without_a_dpidr_value() {
        let state = OpenOcdParserState {
            gdb_server_ready: Arc::new(Mutex::new(false)),
            telnet_server_ready: Arc::new(Mutex::new(false)),
            tcl_server_ready: Arc::new(Mutex::new(false)),
            target_ready: Arc::new(Mutex::new(false)),
            target_info: Arc::new(Mutex::new(None)),
            dpidr: Arc::new(Mutex::new(None)),
            last_error: Arc::new(Mutex::new(None)),
        };
        parse_openocd_line("Info : SWD DPIDR unavailable", &state);
        assert!(!*state.target_ready.lock().unwrap());
        assert!(state.dpidr.lock().unwrap().is_none());
    }
}
