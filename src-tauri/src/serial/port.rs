use std::sync::atomic::Ordering;

use crate::state::SerialPortState;
use crate::types::SerialStatus;

pub fn map_data_bits(bits: u8) -> serialport::DataBits {
    match bits {
        5 => serialport::DataBits::Five,
        6 => serialport::DataBits::Six,
        7 => serialport::DataBits::Seven,
        _ => serialport::DataBits::Eight,
    }
}

pub fn map_stop_bits(bits: u8) -> serialport::StopBits {
    match bits {
        2 => serialport::StopBits::Two,
        _ => serialport::StopBits::One,
    }
}

pub fn map_parity(p: &str) -> serialport::Parity {
    match p.to_lowercase().as_str() {
        "even" => serialport::Parity::Even,
        "odd" => serialport::Parity::Odd,
        _ => serialport::Parity::None,
    }
}

pub fn map_flow_control(fc: &str) -> serialport::FlowControl {
    match fc.to_lowercase().as_str() {
        "software" => serialport::FlowControl::Software,
        "hardware" => serialport::FlowControl::Hardware,
        _ => serialport::FlowControl::None,
    }
}

pub fn make_serial_status(state: &SerialPortState) -> SerialStatus {
    let port_name = state
        .port_name
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let baud_rate = *state.baud_rate.lock().unwrap_or_else(|e| e.into_inner());
    let rx_bytes = *state.rx_bytes.lock().unwrap_or_else(|e| e.into_inner());
    let tx_bytes = *state.tx_bytes.lock().unwrap_or_else(|e| e.into_inner());
    let last_error = state
        .last_error
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let running = state.running.load(Ordering::SeqCst);
    let message = if running {
        format!(
            "Serial port {} open at {} baud",
            port_name.as_deref().unwrap_or("?"),
            baud_rate.unwrap_or(0)
        )
    } else {
        "Serial port closed".to_string()
    };
    SerialStatus {
        open: running,
        port_name,
        baud_rate,
        rx_bytes,
        tx_bytes,
        last_error,
        message,
    }
}
