# OctoLink MCP Server

OctoLink exposes an embedded MCP (Model Context Protocol) server so that AI agents and external tools can query debug state, read memory, and control the target via GDB.

## Transport

**Current:** localhost newline-delimited JSON-RPC 2.0 over raw TCP.

- Binds to `127.0.0.1:<port>` (default **48731**).
- Each message is a single line of JSON terminated by `\n`.
- This is **not** HTTP / streamable-http yet. See [Future Plans](#future-plans) for the roadmap.

## Starting the Server

1. Open the **Agent Bridge** modal from the OctoLink UI sidebar.
2. Set the port (default 48731) in the port input field.
3. Click **Start MCP Server**.
4. The status dot turns green when the listener is ready.

The server runs as a background thread inside the Tauri process. Click **Stop MCP Server** to shut it down gracefully.

## Protocol Flow

A typical session follows the standard MCP handshake:

```
Client  ->  {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"my-agent","version":"1.0"}}}
Server  <-  {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"octolink-mcp","version":"1.0.0"}}}

Client  ->  {"jsonrpc":"2.0","method":"notifications/initialized"}
Server  <-  (no response - this is a JSON-RPC notification)

Client  ->  {"jsonrpc":"2.0","id":2,"method":"tools/list"}
Server  <-  {"jsonrpc":"2.0","id":2,"result":{"tools":[...]}}

Client  ->  {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_gdb_status"}}
Server  <-  {"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"..."}]}}
```

### JSON-RPC Notifications

Messages without an `id` field (or with `"id":null`) are **notifications**. Per JSON-RPC 2.0, the server does **not** send a response for notifications. The `notifications/initialized` method is the primary example.

## Tool List

### Read-only status tools (no safety gates)

| Tool | Description | Required params |
|------|-------------|-----------------|
| `get_backend_status` | App name, version, readiness | - |
| `get_openocd_status` | OpenOCD process: running, PID, port, target detection | - |
| `get_gdb_status` | GDB process: running, PID, ELF path, connection state | - |
| `get_serial_status` | Serial port: open/closed, baud, RX/TX counters | - |
| `list_serial_ports` | All system serial ports with VID/PID | - |
| `get_offline_symbol_status` | Symbol indexer: running, ready, source/variable counts | - |
| `get_debug_context` | Single snapshot of all debug subsystems (backend, OpenOCD, GDB, serial, offline symbols) with timestamp | - |
| `gdb_health_check` | Quick GDB/MI responsiveness probe after timeouts | - |

The JSON-RPC method `ping` is also supported directly and returns `{}`. It is not a `tools/call` tool.

### GDB debug tools

| Tool | Description | Required params |
|------|-------------|-----------------|
| `gdb_evaluate_expression` | Evaluate a single GDB expression on halted target | `expression` |
| `gdb_evaluate_expressions` | Batch-evaluate 1..256 GDB expressions. The server auto-chunks internally at 32 expressions per chunk. | `expressions` |
| `gdb_read_expressions_safe` | Agent-friendly batch read. Can halt a running target before reading and optionally resume afterward. | `expressions` |
| `gdb_send_mi_command` | Send a raw GDB/MI command (see safety blocklist below) | `command` |
| `gdb_list_breakpoints` | List all current breakpoints (read-only, sends `-break-list`) | - |
| `read_memory_u32` | Read a single 32-bit word from target memory | `address` |
| `read_memory_bytes` | Read a block of raw bytes (1-1024) | `address`, `length` |

### Serial control tools (require `confirm:true`)

| Tool | Description | Required params |
|------|-------------|-----------------|
| `serial_open` | Open a serial port (closes any previous port first) | `portName`, `baudRate`, `confirm` |
| `serial_close` | Close the currently-open serial port | `confirm` |
| `serial_write` | Write data to the open serial port (text or hex encoding, optional CR/LF append) | `data`, `confirm` |
| `serial_clear_counters` | Reset RX/TX byte counters and clear last serial error | `confirm` |

### Target control tools

| Tool | Description | Required params |
|------|-------------|-----------------|
| `target_continue` | Resume target execution | `confirm` |
| `target_interrupt` | Halt the running target. Returns structured status/warning JSON even if GDB does not report a fresh stopped event. | - |
| `target_reset_halt` | Reset and halt immediately | `confirm` |
| `target_reset_run` | Reset and let target run | `confirm` |
| `target_step` | Step one line into function calls (`-exec-step`) | `confirm` |
| `target_next` | Step one line over function calls (`-exec-next`) | `confirm` |
| `target_finish` | Step out of the current function (`-exec-finish`) | `confirm` |
| `gdb_recover_session` | Restart GDB with the last OctoLink GDB/ELF config and optionally reconnect to OpenOCD | `confirm` |
| `gdb_set_breakpoint` | Set a breakpoint at a location (`-break-insert`, optional `-t`/`-h` flags) | `location`, `confirm` |
| `gdb_delete_breakpoint` | Delete a breakpoint by numeric ID (`-break-delete`) | `breakpointId`, `confirm` |
| `write_gdb_variable` | Write a value to a GDB variable and verify | `expression`, `value`, `confirm` |

Tools with a `confirm` required param require `"confirm": true`. `target_interrupt` is intentionally ungated because it halts execution instead of starting or modifying target state.

### Debug Inspector tools

These high-level tools interact with the Agent Debug Inspector window. All are read-only (no `confirm` required) and do not affect target execution.

| Tool | Description | Required params |
|------|-------------|-----------------|
| `debug_get_session_state` | Returns Inspector session snapshot: target status, breakpoints, recent variables, timeline summary (last 20 events), current source location | - |
| `debug_get_source_context` | Returns a source code snippet around a given file:line. If file/line omitted, uses the Inspector's current execution position. Supports `contextLines` (default 20, max 100) and `sourceRoot` for path resolution. | - (optional: `file`, `line`, `sourceRoot`, `contextLines`) |
| `debug_open_source_location` | Sets the Inspector's current source location. The Inspector window will jump to this position on next refresh and record a timeline event. | `file`, `line` |
| `debug_clear_session_timeline` | Clears the Inspector timeline log. Does not affect breakpoints or variable cache. | - |

### Agent Debug Inspector Window

The Inspector is a separate read-only window that shows real-time debug state. It does **not** auto-open when the MCP server starts. To open it:

- **Manual:** Click **Open Inspector** in the Agent Bridge side panel.
- **Auto-open:** Enable **Auto-open Inspector on MCP start** in the Agent Bridge side panel.

The Inspector provides: target status panel, breakpoint list, variable watch, source code viewer with current-line highlight and search, and an agent timeline with event filtering. Closing or crashing the Inspector has no effect on the main OctoLink window or the MCP server.

If source files are not found, set the **source root** in the Inspector's code panel header to the firmware project's root directory for path resolution.

### Safety Gates

**Confirm gate:** Tools that modify state (`target_continue`, `target_reset_halt`, `target_reset_run`, `target_step`, `target_next`, `target_finish`, `gdb_recover_session`, `gdb_set_breakpoint`, `gdb_delete_breakpoint`, `write_gdb_variable`, `serial_open`, `serial_close`, `serial_write`, `serial_clear_counters`) require `"confirm": true` in the arguments. Without it, the server returns an error explaining that confirmation is needed.

**MI command blocklist:** The `gdb_send_mi_command` tool blocks these dangerous commands:

- `-gdb-exit` - would kill the GDB session
- `-exec-run` - use `target_continue` instead
- `-exec-start` - use `target_continue` instead
- `-exec-arguments` - not safe for remote use
- `-gdb-set` - could change debugger configuration

Use the dedicated tools for target control instead.

Several GDB tools also accept optional `timeoutMs` parameters. Defaults are tuned for localhost debug sessions.

### Target-Control Return Semantics

Target-control tools such as `target_interrupt`, `target_step`, `target_next`, `target_finish`, and `target_reset_halt` use both the GDB/MI response and OctoLink's observed `target_state`. Some OpenOCD/GDB combinations execute the command but do not emit a fresh `*stopped` event before the timeout.

For agents, prefer the structured fields over raw GDB text:

- `success`
- `target_state_before` / `target_state_after`
- `seq_before` / `seq_after` when present
- `warning`
- `next_suggestion`

If a command times out and the state is still not coherent, call `gdb_health_check` before trying another GDB command. If the probe reports `responsive:false`, call `gdb_recover_session` with `{ "confirm": true }` to restart GDB using OctoLink's last GDB/ELF config and reconnect to OpenOCD.

Step tools (`target_step`, `target_next`, `target_finish`) return as soon as GDB accepts the motion command. The final source position is updated by the next async `*stopped` record; agents should call `debug_get_session_state` after the stop event.

### Agent-Friendly Variable Reads

For agents, prefer `gdb_read_expressions_safe` when the target may be running:

```json
{
  "expressions": ["imu_data.roll", "imu_data.pitch", "imu_data.yaw"],
  "timeoutMs": 2000,
  "haltIfRunning": true,
  "resumeAfterRead": true,
  "allowReadWhileRunning": false
}
```

The tool returns:

- `target_state_before` / `target_state_after`
- `halted` and `resumed`
- `read_attempted` — `false` if halt failed and `allowReadWhileRunning=false` (no expressions were read)
- `success` — `false` if halt failed early or any expression failed
- `count` and `chunk_count`
- per-expression `results` (empty array when `read_attempted=false`)
- `warnings` for non-fatal halt/resume problems
- `haltSucceeded` — whether the target was already safe to read or was halted by this call
- `recommendedNextTool` — `"target_reset_halt"` when halt failed early, otherwise `null`
- `recommendedNextArgs` — for example `{ "confirm": true }` when reset-halt is recommended

When halt fails and `allowReadWhileRunning=false` (default), the tool returns immediately with `readAttempted=false` instead of attempting reads that will likely timeout. Set `allowReadWhileRunning=true` to degrade gracefully and attempt reads anyway.

Use `resumeAfterRead:false` when the user wants the target to stay halted for follow-up inspection.

### Writing Variables

`write_gdb_variable` now refuses to write while `target_state` is `running`. Halt the target first with `target_interrupt` or `target_reset_halt` before writing. This avoids long GDB timeouts and makes write/verify results more trustworthy.

### GDB Health And Recovery

If several GDB tools time out in a row, the GDB/OpenOCD connection may be wedged rather than merely slow. Recommended recovery flow:

1. Call `get_gdb_status` and `get_openocd_status`.
2. If GDB remains unresponsive, restart the GDB process from OctoLink.
3. If reset/halt commands keep timing out, restart OpenOCD as well.
4. Re-run `target_reset_halt` and then retry the read/write operation.

Avoid issuing many parallel GDB requests from a client; OctoLink serializes GDB access internally.

## Sample Tool Call

```json
// Read 16 bytes from address 0x08000000
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"read_memory_bytes","arguments":{"address":"0x08000000","length":16}}}
```

## Known Limitations

- **Single connection:** The server handles one TCP connection at a time. Subsequent connections block until the current one disconnects.
- **Synchronous:** Requests are processed sequentially; there is no parallel dispatch.
- **No auth:** Any process on localhost can connect. There is no authentication or access control.
- **No streaming:** Results are returned as single JSON responses; there is no SSE or streaming transport.
- **Target must be halted:** Memory read/write tools require the target to be stopped. Calling them while the target is running produces an error.
- **1024-byte limit:** `read_memory_bytes` caps at 1024 bytes per call.

## stdio Proxy

For MCP clients that only support stdio transport (e.g., Claude Desktop, `npx @modelcontextprotocol/inspector`), OctoLink provides a lightweight proxy binary that bridges stdin/stdout JSON-RPC to the TCP server.

### Building

```bash
cd src-tauri
cargo build --bin octolink-mcp-proxy
```

The binary is built alongside the main Tauri app. No extra dependencies are required.

### Usage

```bash
# Default: connect to 127.0.0.1:48731
octolink-mcp-proxy

# Custom host/port
octolink-mcp-proxy --host 127.0.0.1 --port 48731
```

The proxy reads newline-delimited JSON-RPC from stdin, forwards each message to the TCP server, and writes any response to stdout. All diagnostic messages go to stderr.

### MCP Client Configuration

> **Full setup guides** for Claude Desktop, MCP Inspector, and a raw PowerShell smoke test are in **[MCP_CLIENTS.md](MCP_CLIENTS.md)**.

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "octolink": {
      "command": "/path/to/octolink-mcp-proxy",
      "args": ["--port", "48731"]
    }
  }
}
```

### Smoke Test

**Important:** The OctoLink GUI must be running with the MCP server started before running the smoke test. Open the Agent Bridge modal and click **Start MCP Server**.

```powershell
pwsh scripts/mcp-proxy-smoke.ps1            # default port 48731, host 127.0.0.1
pwsh scripts/mcp-proxy-smoke.ps1 -Port 12345
pwsh scripts/mcp-proxy-smoke.ps1 -McpHost 192.168.1.10 -Port 48731

# Build the proxy binary before testing (runs cargo build --bin octolink-mcp-proxy in src-tauri)
pwsh scripts/mcp-proxy-smoke.ps1 -Build
```

### Limitations

- **GUI must be running:** The OctoLink GUI must be open with the MCP server started before the proxy can connect. The proxy exits with code 2 if the connection fails.
- **Single session:** The underlying TCP server handles one connection at a time. Running multiple proxy instances simultaneously will fail.
- **Notifications:** JSON-RPC notifications (messages without an `id` field) are forwarded but have no response. The proxy skips waiting for a response after sending a notification.
- **Read timeout:** The proxy skips response reads for notifications, and waits up to 30 seconds for request responses. Very long-running tool calls may still time out.

## Future Plans

- **True MCP transport:** Implement the official MCP streamable-HTTP transport so standard MCP clients (Claude Desktop, etc.) can connect without a custom bridge.
- **Multi-client:** Support multiple simultaneous connections with per-session state.
- **Authentication:** Add a shared-secret or token-based auth layer for the TCP listener.
