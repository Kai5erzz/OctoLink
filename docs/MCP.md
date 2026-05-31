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
Server  <-  (no response — this is a JSON-RPC notification)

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
| `get_backend_status` | App name, version, readiness | — |
| `get_openocd_status` | OpenOCD process: running, PID, port, target detection | — |
| `get_gdb_status` | GDB process: running, PID, ELF path, connection state | — |
| `get_serial_status` | Serial port: open/closed, baud, RX/TX counters | — |
| `list_serial_ports` | All system serial ports with VID/PID | — |
| `get_offline_symbol_status` | Symbol indexer: running, ready, source/variable counts | — |
| `ping` | Returns `{}` (keep-alive) | — |

### GDB debug tools

| Tool | Description | Required params |
|------|-------------|-----------------|
| `gdb_evaluate_expression` | Evaluate a GDB expression on halted target | `expression` |
| `gdb_send_mi_command` | Send a raw GDB/MI command (see safety blocklist below) | `command` |
| `read_memory_u32` | Read a single 32-bit word from target memory | `address` |
| `read_memory_bytes` | Read a block of raw bytes (1-1024) | `address`, `length` |

### Target control tools (require `confirm:true`)

| Tool | Description | Required params |
|------|-------------|-----------------|
| `target_continue` | Resume target execution | `confirm` |
| `target_interrupt` | Halt the running target | — |
| `target_reset_halt` | Reset and halt immediately | `confirm` |
| `target_reset_run` | Reset and let target run | `confirm` |
| `write_gdb_variable` | Write a value to a GDB variable and verify | `expression`, `value`, `confirm` |

### Safety Gates

**Confirm gate:** Tools that modify target state (`target_continue`, `target_reset_halt`, `target_reset_run`, `write_gdb_variable`) require `"confirm": true` in the arguments. Without it, the server returns an error explaining that confirmation is needed.

**MI command blocklist:** The `gdb_send_mi_command` tool blocks these dangerous commands:

- `-gdb-exit` — would kill the GDB session
- `-exec-run` — use `target_continue` instead
- `-exec-start` — use `target_continue` instead
- `-exec-arguments` — not safe for remote use
- `-gdb-set` — could change debugger configuration

Use the dedicated tools for target control instead.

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

## Future Plans

- **True MCP transport:** Implement the official MCP streamable-HTTP transport so standard MCP clients (Claude Desktop, etc.) can connect without a custom bridge.
- **stdio proxy:** Add a stdio-based transport mode that wraps the TCP server, enabling use with MCP clients that only support stdio (e.g., `npx @modelcontextprotocol/inspector`).
- **Multi-client:** Support multiple simultaneous connections with per-session state.
- **Authentication:** Add a shared-secret or token-based auth layer for the TCP listener.
