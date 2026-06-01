use std::env;
use std::io::{self, BufRead, BufReader, Write};
use std::net::{Shutdown, TcpStream};
use std::process;
use std::time::Duration;

const DEFAULT_HOST: &str = "127.0.0.1";
const DEFAULT_PORT: u16 = 48731;
const READ_TIMEOUT_MS: u64 = 30_000;

fn main() {
    let (host, port) = parse_args();
    let addr = format!("{host}:{port}");
    eprintln!("octolink-mcp-proxy: connecting to {addr}...");

    let stream = TcpStream::connect(&addr).unwrap_or_else(|e| {
        eprintln!("octolink-mcp-proxy: failed to connect to {addr}: {e}");
        eprintln!("Is the OctoLink GUI running with the MCP server started?");
        process::exit(2);
    });
    eprintln!("octolink-mcp-proxy: connected");

    let mut writer = io::BufWriter::new(&stream);
    let read_stream = stream.try_clone().expect("clone stream");
    read_stream
        .set_read_timeout(Some(Duration::from_millis(READ_TIMEOUT_MS)))
        .unwrap_or_else(|e| {
            eprintln!("octolink-mcp-proxy: failed to set TCP read timeout: {e}");
            process::exit(2);
        });
    let mut reader = BufReader::new(read_stream);

    for line in stdin_lines() {
        let line = line.trim_start_matches('\u{feff}');
        if writer.write_all(line.as_bytes()).is_err()
            || writer.write_all(b"\n").is_err()
            || writer.flush().is_err()
        {
            eprintln!("octolink-mcp-proxy: TCP write error");
            break;
        }

        if is_notification(&line) {
            continue;
        }

        let mut resp = String::new();
        match reader.read_line(&mut resp) {
            Ok(0) => {
                eprintln!("octolink-mcp-proxy: server closed connection");
                break;
            }
            Ok(_) => {
                print!("{resp}");
                io::stdout().flush().ok();
            }
            Err(ref e)
                if e.kind() == io::ErrorKind::TimedOut || e.kind() == io::ErrorKind::WouldBlock =>
            {
                eprintln!("octolink-mcp-proxy: timed out waiting for response");
                break;
            }
            Err(e) => {
                eprintln!("octolink-mcp-proxy: TCP read error: {e}");
                break;
            }
        }
    }

    drop(reader);
    drop(writer);
    let _ = stream.shutdown(Shutdown::Both);
    eprintln!("octolink-mcp-proxy: done");
}

fn stdin_lines() -> impl Iterator<Item = String> {
    io::stdin().lock().lines().filter_map(|r| match r {
        Ok(l) if !l.trim().is_empty() => Some(l),
        Ok(_) => None,
        Err(e) => {
            eprintln!("octolink-mcp-proxy: stdin error: {e}");
            None
        }
    })
}

fn is_notification(line: &str) -> bool {
    match serde_json::from_str::<serde_json::Value>(line) {
        Ok(serde_json::Value::Object(obj)) => {
            !obj.contains_key("id") || obj.get("id").is_some_and(|id| id.is_null())
        }
        _ => false,
    }
}

fn parse_args() -> (String, u16) {
    let mut host = DEFAULT_HOST.to_string();
    let mut port = DEFAULT_PORT;
    let args: Vec<String> = env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--help" | "-h" => {
                print_usage();
                process::exit(0);
            }
            "--host" => {
                i += 1;
                host = args
                    .get(i)
                    .unwrap_or_else(|| {
                        eprintln!("Error: --host requires a value");
                        process::exit(1);
                    })
                    .clone();
            }
            "--port" => {
                i += 1;
                port = args
                    .get(i)
                    .unwrap_or_else(|| {
                        eprintln!("Error: --port requires a value");
                        process::exit(1);
                    })
                    .parse::<u16>()
                    .unwrap_or_else(|_| {
                        eprintln!("Error: --port must be a valid port number");
                        process::exit(1);
                    });
            }
            other => {
                eprintln!("Error: unknown argument: {other}");
                print_usage();
                process::exit(1);
            }
        }
        i += 1;
    }
    (host, port)
}

fn print_usage() {
    eprintln!(
        "Usage: octolink-mcp-proxy [--host HOST] [--port PORT]

stdio-to-TCP proxy for the OctoLink MCP server.

Reads newline-delimited JSON-RPC 2.0 from stdin, forwards each line to
the OctoLink TCP MCP server, and prints responses to stdout.
All diagnostic messages go to stderr.

Options:
  --host HOST   Server address (default: {DEFAULT_HOST})
  --port PORT   Server port    (default: {DEFAULT_PORT})
  --help        Show this message

The OctoLink GUI must be running with the MCP server started before
connecting."
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_notification_without_id() {
        assert!(is_notification(r#"{"jsonrpc":"2.0","method":"ping"}"#));
    }

    #[test]
    fn is_notification_with_null_id() {
        assert!(is_notification(
            r#"{"jsonrpc":"2.0","id":null,"method":"notifications/cancelled"}"#
        ));
    }

    #[test]
    fn is_notification_false_for_id_number() {
        assert!(!is_notification(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#
        ));
    }

    #[test]
    fn is_notification_false_for_malformed_json() {
        assert!(!is_notification("not json at all"));
    }

    #[test]
    fn is_notification_accepts_leading_bom_after_trim() {
        let line = "\u{feff}{\"jsonrpc\":\"2.0\",\"method\":\"ping\"}";
        assert!(is_notification(line.trim_start_matches('\u{feff}')));
    }
}
