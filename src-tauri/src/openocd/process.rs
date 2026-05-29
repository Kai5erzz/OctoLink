use crate::types::OpenOcdStatus;

pub fn make_stopped_status(exit_code: Option<i32>) -> OpenOcdStatus {
    OpenOcdStatus {
        running: false,
        pid: None,
        gdb_port_occupied: false,
        telnet_port_occupied: false,
        tcl_port_occupied: false,
        gdb_server_ready: false,
        telnet_server_ready: false,
        tcl_server_ready: false,
        target_ready: false,
        target_info: None,
        last_error: None,
        last_exit_code: exit_code,
        message: "OpenOCD is not running".to_string(),
    }
}
