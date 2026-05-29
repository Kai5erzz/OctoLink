use std::net::{SocketAddr, TcpStream};
use std::process::Child;
use std::time::Duration;

pub fn check_tcp_port(port: u16, timeout_ms: u64) -> bool {
    let addr: SocketAddr = match format!("127.0.0.1:{}", port).parse() {
        Ok(a) => a,
        Err(_) => return false,
    };
    TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms)).is_ok()
}

pub fn check_openocd_ports() -> (bool, bool, bool) {
    (
        check_tcp_port(3333, 200),
        check_tcp_port(4444, 200),
        check_tcp_port(6666, 200),
    )
}

pub fn check_child_alive(child: &mut Child) -> bool {
    matches!(child.try_wait(), Ok(None))
}
