use std::collections::HashMap;
use std::process::{Child, ChildStdin};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use crate::types::OfflineSymbolIndexerStatus;

pub struct OpenOcdProcessState {
    pub child: Mutex<Option<Child>>,
    pub last_exit_code: Mutex<Option<i32>>,
    pub gdb_server_ready: Arc<Mutex<bool>>,
    pub telnet_server_ready: Arc<Mutex<bool>>,
    pub tcl_server_ready: Arc<Mutex<bool>>,
    pub target_ready: Arc<Mutex<bool>>,
    pub target_info: Arc<Mutex<Option<String>>>,
    pub last_error: Arc<Mutex<Option<String>>>,
}

pub type PendingResponses = Arc<Mutex<HashMap<u64, String>>>;
pub type PendingAccumulators = Arc<Mutex<HashMap<u64, Vec<String>>>>;

pub struct GdbProcessState {
    pub child: Mutex<Option<Child>>,
    pub stdin: Mutex<Option<ChildStdin>>,
    pub elf_path: Mutex<Option<String>>,
    pub connected_to_target: Arc<Mutex<bool>>,
    pub target_state: Arc<Mutex<String>>,
    pub last_stop_reason: Arc<Mutex<Option<String>>>,
    pub last_exit_code: Mutex<Option<i32>>,
    pub next_token: Mutex<u64>,
    pub pending_responses: PendingResponses,
    pub pending_accumulators: PendingAccumulators,
    pub command_lock: Mutex<()>,
    pub watch_poll_lock: Mutex<()>,
    pub target_running_seq: Arc<Mutex<u64>>,
    pub target_stopped_seq: Arc<Mutex<u64>>,
    pub display_watch_map: Mutex<HashMap<u32, String>>,
}

pub struct OfflineSymbolIndexerState {
    pub child: Mutex<Option<Child>>,
    pub stdin: Mutex<Option<ChildStdin>>,
    pub elf_path: Mutex<Option<String>>,
    pub status: Mutex<OfflineSymbolIndexerStatus>,
    pub pending: Mutex<HashMap<u64, String>>,
    pub next_token: Mutex<u64>,
    pub command_lock: Mutex<()>,
    pub source_count: Mutex<usize>,
    pub variable_count: Mutex<usize>,
}

pub struct SerialPortState {
    pub writer: Mutex<Option<Box<dyn serialport::SerialPort>>>,
    pub running: Arc<AtomicBool>,
    pub port_name: Mutex<Option<String>>,
    pub baud_rate: Mutex<Option<u32>>,
    pub rx_bytes: Arc<Mutex<u64>>,
    pub tx_bytes: Arc<Mutex<u64>>,
    pub last_error: Arc<Mutex<Option<String>>>,
}

pub fn init_openocd_state() -> OpenOcdProcessState {
    OpenOcdProcessState {
        child: Mutex::new(None),
        last_exit_code: Mutex::new(None),
        gdb_server_ready: Arc::new(Mutex::new(false)),
        telnet_server_ready: Arc::new(Mutex::new(false)),
        tcl_server_ready: Arc::new(Mutex::new(false)),
        target_ready: Arc::new(Mutex::new(false)),
        target_info: Arc::new(Mutex::new(None)),
        last_error: Arc::new(Mutex::new(None)),
    }
}

pub fn init_gdb_state() -> GdbProcessState {
    GdbProcessState {
        child: Mutex::new(None),
        stdin: Mutex::new(None),
        elf_path: Mutex::new(None),
        connected_to_target: Arc::new(Mutex::new(false)),
        target_state: Arc::new(Mutex::new("unknown".to_string())),
        last_stop_reason: Arc::new(Mutex::new(None)),
        last_exit_code: Mutex::new(None),
        next_token: Mutex::new(1001),
        pending_responses: Arc::new(Mutex::new(HashMap::new())),
        pending_accumulators: Arc::new(Mutex::new(HashMap::new())),
        command_lock: Mutex::new(()),
        watch_poll_lock: Mutex::new(()),
        target_running_seq: Arc::new(Mutex::new(0)),
        target_stopped_seq: Arc::new(Mutex::new(0)),
        display_watch_map: Mutex::new(HashMap::new()),
    }
}

pub fn init_offline_symbol_indexer_state() -> OfflineSymbolIndexerState {
    OfflineSymbolIndexerState {
        child: Mutex::new(None),
        stdin: Mutex::new(None),
        elf_path: Mutex::new(None),
        status: Mutex::new(OfflineSymbolIndexerStatus {
            running: false,
            ready: false,
            elf_path: None,
            source_count: 0,
            variable_count: 0,
            last_error: None,
            message: "Not started".to_string(),
        }),
        pending: Mutex::new(HashMap::new()),
        next_token: Mutex::new(1),
        command_lock: Mutex::new(()),
        source_count: Mutex::new(0),
        variable_count: Mutex::new(0),
    }
}

pub fn init_serial_port_state() -> SerialPortState {
    SerialPortState {
        writer: Mutex::new(None),
        running: Arc::new(AtomicBool::new(false)),
        port_name: Mutex::new(None),
        baud_rate: Mutex::new(None),
        rx_bytes: Arc::new(Mutex::new(0)),
        tx_bytes: Arc::new(Mutex::new(0)),
        last_error: Arc::new(Mutex::new(None)),
    }
}
