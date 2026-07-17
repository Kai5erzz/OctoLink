# OctoLink MCP Server

OctoLink exposes an embedded MCP (Model Context Protocol) server so that AI agents and external tools can query debug state, read memory, and control the target via GDB.

## Transport

**Current:** localhost newline-delimited JSON-RPC 2.0 over raw TCP.

- Binds to `127.0.0.1:<port>` (default **48731**).
- Each message is a single line of JSON terminated by `\n`.
- The TCP server accepts multiple concurrent localhost clients, capped at 8 active connections.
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

## Reproducible Debug Session Control

Board debugging uses a connection-bound control plane. The minimum flow is:

```text
debug_preflight
debug_session_takeover(authorization, confirm=true)
telemetry-first inspection or an authorized target action
debug_recover_stack when the OpenOCD/GDB chain is unhealthy
firmware_flash for transactional flashing
release_debug_lease
```

`debug_preflight` reports the active workspace and field provenance, final OpenOCD executable/argv, resolved cfg files and hashes, launch-time cfg snapshot, config drift, port owners, ELF SHA-256/build-id/Git identity, expected and detected DPIDR, target/GDB state, and machine-readable failure classes. Split mode never consumes custom cfg files; `custom_cfg_ignored_by_split` makes that mismatch explicit.

MCP clients can read status and cached telemetry without a lease. Calls that halt, continue, step, write, reset, recover, or flash require the lease level appropriate to the action. Leases expire, belong to one TCP connection, and are automatically released when that connection closes. OctoLink reports external VS Code/OpenOCD port ownership and never kills an untracked owner.

`firmware_flash` returns an asynchronous job immediately. Poll `debug_job_get`. A terminal job is `succeeded`, `partial`, or `failed`; `writeCompleted`, `verificationPassed`, and reconnect status are independent fields. This distinction is intentional for targets where a write succeeds but a selected verification strategy times out or is unsupported.

See [Debug Session Control](DEBUG_SESSION_CONTROL.md) for response contracts and failure classes.

## Tool List

### Read-only status tools (no safety gates)

| Tool | Description | Required params |
|------|-------------|-----------------|
| `workspace_get_active_config` | Runtime workspace/device values, provenance, lease and last flash | - |
| `debug_preflight` | Effective argv/cfg/ELF/DPIDR/port ownership and readiness | - |
| `firmware_image_identity` | ELF SHA-256, build-id, mtime, Git commit and dirty state | - |
| `debug_job_get` / `debug_job_list` | Query asynchronous flash/debug job progress and result | `jobId` for get |
| `get_backend_status` | App name, version, readiness | - |
| `get_openocd_status` | OpenOCD process: running, PID, port, target detection | - |
| `get_gdb_status` | GDB process: running, PID, ELF path, connection state | - |
| `get_serial_status` | Serial port: open/closed, baud, RX/TX counters | - |
| `list_serial_ports` | All system serial ports with VID/PID | - |
| `get_offline_symbol_status` | Symbol indexer: running, ready, source/variable counts | - |
| `get_debug_context` | Single snapshot of all debug subsystems (backend, OpenOCD, GDB, serial, offline symbols) with timestamp | - |
| `gdb_health_check` | Quick GDB/MI responsiveness probe after timeouts | - |
| `get_mcp_session_health` | Compact Agent readiness summary: GDB/OpenOCD/MCP state, recent timeouts/errors, safe read/write flags, recommended next tool. **Automatically probes target state** when it appears running to catch stale state (see `stateProbe` response field). | - |
| `get_mcp_permission_policy` | Permission map for all MCP tools (`readonly`, `may_halt`, `write_variable`, `reset_target`, `lease_control`, `flash`, `serial_tx`) and confirm requirements | - |

### Debug session control tools

These tools control ownership or change the physical OpenOCD/GDB chain. Use the minimum lease level and honor every `confirm:true` gate.

| Tool | Description | Required params |
|------|-------------|-----------------|
| `debug_session_takeover` | Acquire or renew a connection-bound authorization lease | `authorization`, `confirm` |
| `release_debug_lease` | Release this connection's lease | - |
| `debug_recover_stack` | Inspect and recover tracked OpenOCD and GDB as one staged operation | `confirm`, `allow_reset` lease |
| `firmware_flash` | Start a transactional asynchronous write/verify/reconnect job | `confirm`, `allow_flash` lease |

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
| `gdb_recover_session` | Compatibility alias for full `debug_recover_stack` recovery | `confirm`, `allow_reset` lease |
| `gdb_set_breakpoint` | Set a breakpoint at a location (`-break-insert`, optional `-t`/`-h` flags) | `location`, `confirm` |
| `gdb_delete_breakpoint` | Delete a breakpoint by numeric ID (`-break-delete`) | `breakpointId`, `confirm` |
| `write_gdb_variable` | Write a value to a GDB variable and verify | `expression`, `value`, `confirm` |

Tools with a `confirm` required param require `"confirm": true`. `target_interrupt` is intentionally ungated because it halts execution instead of starting or modifying target state.

### Debug Inspector tools

These high-level tools interact with the Agent Debug Inspector window. All are read-only (no `confirm` required) and do not affect target execution.

| Tool | Description | Required params |
|------|-------------|-----------------|
| `debug_get_session_state` | Returns Inspector session snapshot: target status, breakpoints, recent variables, timeline summary (last 20 events), current source location | - |
| `debug_list_variables` | Searches global/static candidates directly from the current ELF DWARF index. Supports name/type/source filtering and does not access target memory. | - (optional: `query`, `maxResults`, `includeStatic`, `includeSystemFiles`) |
| `debug_inspect_variable` | Reads one expression through GDB/MI variable objects and returns its current value plus structured fields/array items. Handles typedefs, pointers, anonymous aggregates, C++ access groups, and pretty-printers. The target must already be stopped. | `expression` (optional: `maxChildren`, `includeRaw`) |
| `debug_get_source_context` | Returns a source code snippet around a given file:line. If file/line omitted, uses the Inspector's current execution position. Supports `contextLines` (default 20, max 100) and `sourceRoot` for path resolution. | - (optional: `file`, `line`, `sourceRoot`, `contextLines`) |
| `debug_open_source_location` | Sets the Inspector's current source location. The Inspector window will jump to this position on next refresh and record a timeline event. | `file`, `line` |
| `debug_clear_session_timeline` | Clears the Inspector timeline log. Does not affect breakpoints or variable cache. | - |
| `debug_export_session_report` | Exports the current Inspector session as Markdown: target state, breakpoints, watched variables, current source, and recent timeline. | - |
| `debug_get_session_timeline` | Returns timeline events with optional filters (`limit`, `eventType`, `toolName`, `success`) for MCP calls, target actions, failures, and breakpoint hits. | - |
| `debug_get_breakpoint_hits` | Returns breakpoint-hit timeline events plus current breakpoint hit counts. | - |
| `debug_get_variable_history` | Returns recent Inspector variable samples for trend review. Supports optional `expression` filter and `limit`. | - |
| `debug_diagnose_session` | Agent-oriented diagnostic bundle: target summary, recommendations, recent errors, timeline, breakpoint hits, and variable-change summary. Recommended as the first MCP call in an active debug session. | - |

#### ELF variable discovery and inspection

Use the high-level Inspector tools instead of parsing `info variables` or `ptype` text in the client:

1. Call `debug_get_session_state` to check the ELF, GDB connection, and target state.
2. Call `debug_list_variables({ "query": "motor" })` to select an exact expression from DWARF data.
3. If the target is running, use telemetry for uninterrupted live data, or call `target_interrupt` once.
4. Call `debug_inspect_variable({ "expression": "controller::state" })` after the target is stopped.
5. Reuse an expandable child's returned `expression` to inspect the next level.

`debug_list_variables` never reads target memory. `debug_inspect_variable` never halts, resumes, or writes the target; it returns a structured next action when the target is running or the GDB command lane is busy. Set `includeRaw:true` only when diagnosing GDB/MI compatibility.

Example:

```json
{ "query": "controller state", "maxResults": 50 }
```

```json
{ "expression": "controller::state", "maxChildren": 64 }
```

### Advanced debug workflow tools

These tools provide higher-level agent-friendly debug workflows. All except `debug_capture_fault_context` require `confirm:true`.

| Tool | Description | Required params |
|------|-------------|-----------------|
| `debug_write_and_verify` | Write a value with auto halt-if-running, then read back to verify. Returns structured JSON with `haltedByTool`, `verified`, target state before/after, raw responses, and recovery suggestions on timeout. | `expression`, `value`, `confirm` |
| `debug_capture_fault_context` | Read-only fault snapshot: GDB status, key registers (`$pc`, `$sp`, `$lr`, `$xpsr`, `$ipsr`), Cortex-M fault registers (`CFSR`, `HFSR`, `MMFAR`, `BFAR`, `DFSR`) via memory, current frame, and backtrace. Best-effort - individual read failures do not abort. | - |
| `debug_run_to_breakpoint` | Set a breakpoint, continue, wait for stop. Returns `breakpointHit`, `stoppedReason`, `breakpointId`, and `nextSuggestion` on timeout. | `location`, `confirm` |
| `debug_step_until` | Repeatedly step (into/over) evaluating an expression each step. Stops when expression changes (no condition) or condition evaluates truthy. Returns steps, per-step samples, `stoppedReason`. | `expression`, `confirm` |
| `debug_watch_expression_until_changed` | Poll an expression until value changes or timeout. Optionally halt first. Returns initial/final values and poll samples. | `expression`, `confirm` |
| `debug_collect_variable_dataset` | Halt if needed, sample multiple GDB expressions for a fixed duration, and return a compact time-series dataset. Useful when an agent needs a short tuning dataset from stopped/debuggable state. | `expressions`, `confirm` |
| `debug_recover_session` | Compatibility alias for full `debug_recover_stack` recovery. | `confirm`, `allow_reset` lease |

### Telemetry History And Trigger Capture

These tools read OctoLink's cached telemetry stream instead of repeatedly touching GDB. They are useful for tuning, trend analysis, and "record data when X happens" workflows. The cache is fed by:

- GDB watch variables refreshed by the OctoLink UI.
- Stream variables decoded from the serial data stream.

| Tool | Description | Required params |
|------|-------------|-----------------|
| `telemetry_list_series` | Lists currently available telemetry series with `source`, `key`, `label`, latest value, age, and sample-rate summary. Use this before capture when the agent does not know the exact stream key or GDB watch expression. | - |
| `telemetry_configure_watch_set` | Resolves `bmi088`, `can`, `boot`, or `rtos` evidence against real DWARF variables, reports exact/suffix/contains match quality and low-confidence signals, asks the UI to add matched watches, and returns `mappingCoverageSufficient`, `appliedToUi`, and the UI receipt. | `sets`, `allow_halt` lease |
| `telemetry_watch_set_status` | Looks up the UI receipt for a watch-set request. Use it when `appliedToUi:false`; do not treat dispatch as successful application. | `requestId` |
| `telemetry_suggest_series` | Agent-friendly discovery: ranks active series by relevance to a query with human-readable reasons (recency, sample density, rate, key/label/semantic match). Preferred over `telemetry_list_series` when the exact key is unknown. | - |
| `telemetry_find_series` | Compatibility alias for `telemetry_suggest_series`. Use natural language queries such as `yaw`, `pitch error`, `imu`, or `mini gimbal pitch error`. | - |
| `telemetry_get_history` | Returns recent cached datasets by `source`, `key`, `sinceMs`, or `timeWindowMs`. Each series includes `summary` stats (`lastValue`, `min`, `max`, `mean`, `delta`, `sampleRateHz`, `ageMs`). Use this to fetch many samples in one MCP call. | - |
| `telemetry_start_capture` | Creates a capture session that starts/stops when incoming samples satisfy trigger expressions and freezes the current workspace, ELF identity, OpenOCD hash, and flash task as its trace context. By default rejects when source/key has no recent samples (`captureUsable:false`) - call `telemetry_suggest_series` or `telemetry_list_series` first. Pass `allowEmptyCapture:true` to force. Supports `maxDurationMs` as a safety stop after recording starts. At most 100 sessions are retained; stopped sessions are pruned before active ones are ever displaced. | - |
| `telemetry_get_capture` | Returns one capture session, recorded samples, and summary stats. Pass `includeSamples:false` for compact stats-only output. | `id` |
| `telemetry_list_captures` | Lists capture sessions and their status (`waiting`, `recording`, `stopped`). | - |
| `telemetry_stop_capture` | Manually stops a capture and returns the final dataset. | `id` |
| `telemetry_capture_export` | Exports long CSV/JSON plus a traceability manifest containing mappings, config hash, ELF identity and flash job. | `captureId` |

`source` is normally `gdb` or `stream`. `key` is the exact GDB expression or stream variable key/name recorded by OctoLink. If the key is unknown, call `telemetry_suggest_series` first, or `telemetry_list_series` when you want a flat list:

```json
{
  "query": "yaw",
  "source": "stream",
  "timeWindowMs": 10000,
  "maxSeries": 16
}
```

Use the returned `source` + `key` directly in `telemetry_get_history` or `telemetry_start_capture`.

Telemetry tools accept either the raw key or a semantic key/name. For example, if the workspace binds `stream:214` to `mini_gimbal_imu_yaw`, all of these are valid discovery/history inputs:

```json
{ "source": "stream", "key": "stream:214" }
{ "source": "stream", "key": "mini_gimbal_imu_yaw" }
{ "source": "stream", "query": "yaw" }
```

Default semantic bindings are provided for the mini gimbal OctoLite demo. Raw keys remain valid everywhere; semantic keys are only a friendlier alias for agents and users:

| Raw key | Semantic key | Unit |
|---------|--------------|------|
| `stream:210` | `mini_gimbal_clock_ms` | `ms` |
| `stream:211` | `mini_gimbal_state` | - |
| `stream:212` | `mini_gimbal_imu_roll` | `deg` |
| `stream:213` | `mini_gimbal_imu_pitch` | `deg` |
| `stream:214` | `mini_gimbal_imu_yaw` | `deg` |
| `stream:215` | `mini_gimbal_pitch_error_deg` | `deg` |
| `stream:216` | `mini_gimbal_yaw_error_deg` | `deg` |
| `stream:217` | `mini_gimbal_pitch_cmd_rad_s` | `rad/s` |
| `stream:218` | `mini_gimbal_yaw_cmd_rad_s` | `rad/s` |
| `stream:219` | `mini_gimbal_pitch_cmd_rpm` | `rpm` |
| `stream:220` | `mini_gimbal_yaw_cmd_rpm` | `rpm` |
| `stream:221` | `mini_gimbal_imu_rx_count` | - |
| `stream:222` | `mini_gimbal_last_status` | - |

Discovery examples:

- `telemetry_find_series({ "query": "yaw rpm", "source": "stream" })` should select `stream:220` / `mini_gimbal_yaw_cmd_rpm`.
- `telemetry_find_series({ "query": "pitch rpm", "source": "stream" })` should select `stream:219` / `mini_gimbal_pitch_cmd_rpm`.
- `telemetry_get_history({ "source": "stream", "key": "mini_gimbal_yaw_cmd_rpm" })` resolves to the same data as `stream:220`.

#### test_jc_driver profile

Default semantic bindings for the JC driver test firmware. Active when the target firmware sends streams 230..248:

| Raw key | Semantic key | Unit |
|---------|--------------|------|
| `stream:230` | `test_jc_driver_state` | - |
| `stream:231` | `test_jc_driver_active_motor_id` | - |
| `stream:232` | `test_jc_driver_active_model` | - |
| `stream:233` | `test_jc_driver_active_role` | - |
| `stream:234` | `test_jc_driver_step_index` | - |
| `stream:235` | `test_jc_driver_commanded_torque_nm` | `Nm` |
| `stream:236` | `test_jc_driver_commanded_speed_rpm` | `rpm` |
| `stream:237` | `test_jc_driver_commanded_position_deg` | `deg` |
| `stream:238` | `test_jc_driver_voltage_v` | `V` |
| `stream:239` | `test_jc_driver_bus_current_a` | `A` |
| `stream:240` | `test_jc_driver_speed_feedback_rpm` | `rpm` |
| `stream:241` | `test_jc_driver_position_feedback_deg` | `deg` |
| `stream:242` | `test_jc_driver_drv_temp_c` | `C` |
| `stream:243` | `test_jc_driver_mot_temp_c` | `C` |
| `stream:244` | `test_jc_driver_error_code` | - |
| `stream:245` | `test_jc_driver_tx_count` | - |
| `stream:246` | `test_jc_driver_rx_count` | - |
| `stream:247` | `test_jc_driver_timeout_count` | - |
| `stream:248` | `test_jc_driver_last_status` | - |

Discovery examples for test_jc_driver:

- `telemetry_find_series({ "query": "commanded speed rpm", "source": "stream" })` → `stream:236` / `test_jc_driver_commanded_speed_rpm`
- `telemetry_find_series({ "query": "speed feedback rpm", "source": "stream" })` → `stream:240` / `test_jc_driver_speed_feedback_rpm`
- `telemetry_find_series({ "query": "motor id", "source": "stream" })` → `stream:231` / `test_jc_driver_active_motor_id`
- `telemetry_find_series({ "query": "drv temp", "source": "stream" })` → `stream:242` / `test_jc_driver_drv_temp_c`
- `telemetry_get_history({ "source": "stream", "key": "test_jc_driver_speed_feedback_rpm" })` resolves to `stream:240`.

Candidate and series responses include a `profile` field (`"mini_gimbal"`, `"test_jc_driver"`, or `null`) when the stream key matches a known default binding. Exact semantic selectors (e.g. `mini_gimbal_yaw_cmd_rpm`) only resolve to streams within their own profile — they will not fall back to unrelated active streams.

Use `debug_collect_variable_dataset` when the agent needs an on-demand GDB sample window and can safely halt the MCU. Use `telemetry_get_history` / `telemetry_start_capture` for live stream data while the target keeps running.

Condition syntax is intentionally small and agent-safe. Use numeric comparisons over `value` or `v`:

```json
{ "startCondition": "value > 10", "stopCondition": "value <= 0.5" }
```

Supported operators: `>`, `<`, `>=`, `<=`, `==`, `!=`.

Example: get the last 5 seconds of stream data:

```json
{
  "source": "stream",
  "timeWindowMs": 5000,
  "limitPerSeries": 1000,
  "maxSeries": 32,
  "includeSamples": false
}
```

Use `includeSamples:false` for quick agent decisions. Use raw samples only for plots, fitting, or exporting a dataset.

### Tuning workflow tools

These tools are designed for Agent tuning. They prefer cached stream telemetry and avoid repeated synchronous GDB reads while the target is running.

| Tool | Description | Required params |
|------|-------------|-----------------|
| `tuning_write_and_observe` | Write a GDB variable with `confirm:true`, wait 3-5 seconds, fetch related telemetry, and return before/after samples, metrics, trend tags, a natural-language summary, and the recommended next action. If `telemetryKey` is omitted, OctoLink infers yaw/pitch/error/cmd series from the expression name. | `expression`, `value`, `confirm` |
| `tuning_step_response` | Optional setpoint/gain write, then observe telemetry and compute response metrics. If the selector is omitted, OctoLink reuses the same internal telemetry suggestion logic instead of failing immediately. | `confirm` when writing |
| `tuning_compare_before_after` | Compare two telemetry windows or captures and report mean/peak/delta/oscillation improvements, natural summary, and recommended next action. Accepts raw or semantic keys. | - |

Returned metrics are intentionally simple and explainable:

- `overshoot`
- `steadyStateError`
- `responseTimeMs`
- `settlingTimeMs`
- `oscillationTrend`
- `zeroCrossings`
- `tailVariance`

Recommended Agent flow:

```json
{ "name": "telemetry_find_series", "arguments": { "query": "yaw", "source": "stream" } }
{ "name": "tuning_write_and_observe", "arguments": { "expression": "mini_gimbal_yaw_kp", "value": "12.0", "confirm": true } }
{ "name": "debug_export_session_report", "arguments": {} }
```

If no usable telemetry is found, tuning tools return candidate suggestions, `nextTool`, and `nextArgs`; they do not pretend an empty capture is successful.

Example: capture GDB watch samples for `uwTick` after a threshold:

```json
{
  "name": "uwTick threshold run",
  "source": "gdb",
  "key": "uwTick",
  "startCondition": "value > 1000",
  "stopCondition": "value > 5000",
  "maxDurationMs": 10000
}
```

If the threshold, variable, or stop rule is unclear, agents should ask the user before calling `telemetry_start_capture`. Capture sessions observe incoming telemetry; they do not automatically add UI watches, start serial ports, or poll GDB by themselves. If `telemetry_start_capture` returns `captureUsable:false`, the capture was **not** created - this is a rejection, not a success. Use `suggestedSeries` from the response or call `telemetry_suggest_series` / `telemetry_list_series` to discover an active series. Pass `allowEmptyCapture:true` only when explicitly waiting for future data. For live tuning while the target is running, prefer telemetry tools over repeated synchronous GDB reads to avoid GDB timeout cascades.

### Agent Debug Inspector Window

The Inspector is a separate read-only window that shows real-time debug state. It does **not** auto-open when the MCP server starts. To open it:

- **Manual:** Click **Open Inspector** in the Agent Bridge side panel.
- **Auto-open:** Enable **Auto-open Inspector on MCP start** in the Agent Bridge side panel.

The Inspector provides: target status panel, breakpoint list, variable watch, source code viewer with current-line highlight and search, call stack, register dump, **locals** (stack variables via `-stack-list-variables --simple-values`), **disassembly** (mixed source+asm around the current location via `-data-disassemble`), debug console, Markdown session report, and an agent timeline with event filtering. Closing or crashing the Inspector has no effect on the main OctoLink window or the MCP server.

If source files are not found, set the **source root** in the Inspector's code panel header to the firmware project's root directory for path resolution.

The Inspector **Debug Console** is meant for lightweight inspection. It accepts GDB/MI commands that start with `-` and plain expressions for evaluation. It blocks session-destructive commands such as `-gdb-exit`, `-exec-run`, `-exec-start`, `-exec-arguments`, and `-gdb-set`; use the dedicated OctoLink buttons/tools for target control and configuration.

`debug_get_source_context` returns the source snippet plus metadata fields that help agents keep path mapping stable:

| Field | Description |
|-------|-------------|
| `requestedFile` | The `file` argument supplied by the client, or `null` if omitted |
| `requestedLine` | The `line` argument supplied by the client, or `null` if omitted |
| `resolvedPath` | The normalized source path OctoLink actually loaded |
| `lineCount` | Number of lines returned in the snippet |

### Safety Gates

**Confirm and lease gates:** Tools that modify SWD or target state require a connection-bound authorization lease. Destructive tools (`target_continue`, reset/step tools, recovery, writes, flash, and serial TX) also require `"confirm": true`. Missing either gate returns an error before target access.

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

OctoLink follows a cortex-debug-style rule for stability: ordinary synchronous GDB/MI reads are refused while `target_state` is `running`, but breakpoint commands (`break-insert`, `break-delete`, `break-list`) are allowed so users and agents can manage breakpoints during execution. Pause the target, wait for a breakpoint, or use telemetry history for live data reads. `target_interrupt` sends GDB/MI `exec-interrupt` first and waits for a fresh stop event; if that cannot be confirmed, recover the GDB session instead of repeatedly retrying reads.

For agents, prefer the structured fields over raw GDB text:

- `success`
- `target_state_before` / `target_state_after`
- `seq_before` / `seq_after` when present
- `warning`
- `next_suggestion`

If a command times out and the state is still not coherent, call `gdb_health_check` before trying another GDB command. If the probe reports `responsive:false`, acquire `allow_reset` authorization and call `debug_recover_stack` once. It validates/restarts OpenOCD and GDB as one chain.

Step tools (`target_step`, `target_next`, `target_finish`) return as soon as GDB accepts the motion command. The final source position is updated by the next async `*stopped` record; agents should call `debug_get_session_state` after the stop event.

### Automatic State Probing

Sometimes the target is already halted but OctoLink's `target_state` still reports `"running"` (known OpenOCD/GDB async event desync). To catch this, `get_mcp_session_health`, `debug_get_session_state`, and `debug_diagnose_session` automatically perform a cheap non-blocking probe when `target_state` is `"running"`.

The probe sends `-stack-info-frame` to GDB with a short timeout. If GDB responds, the target is confirmed halted and the state is corrected. The response includes a `stateProbe` field:

| Field | Description |
|-------|-------------|
| `probed` | Whether the probe was attempted (false if state was not "running" or GDB was busy) |
| `probeSuccess` | Whether GDB responded to the probe |
| `stateChanged` | Whether `target_state` was corrected from `"running"` to `"stopped"` |
| `stateBefore` | Target state before the probe |
| `stateAfter` | Target state after the probe |
| `reason` | Why the probe was triggered (e.g. `"health_check"`, `"session_state"`) |
| `confidence` | `"verified_halted"`, `"verified_running"`, `"unchanged"`, or `"probe_failed"` |

**Agent guidance:** If `stateProbe.stateChanged` is `true`, the target is actually halted and synchronous GDB reads are safe. Do not call `target_interrupt` — proceed directly with variable reads or inspection.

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
- `read_attempted` - `false` if halt failed and `allowReadWhileRunning=false` (no expressions were read)
- `success` - `false` if halt failed early or any expression failed
- `count` and `chunk_count`
- per-expression `results` (empty array when `read_attempted=false`)
- `warnings` for non-fatal halt/resume problems
- `haltSucceeded` - whether the target was already safe to read or was halted by this call
- `recommendedNextTool` / `nextTool` - usually `telemetry_find_series` when halt failed early, otherwise `null`
- `recommendedNextArgs` / `nextArgs` - ready-to-call arguments for the recommended tool
- `workflowHint` - human-readable guidance such as `telemetry_first`

When halt fails and `allowReadWhileRunning=false` (default), the tool returns immediately with `readAttempted=false` instead of attempting reads that will likely timeout. Do not retry synchronous reads or `target_interrupt` in a loop. First use `telemetry_find_series` / `telemetry_get_history`; if exact GDB reads are mandatory, ask for `allow_reset` permission before one `debug_recover_stack` call. Set `allowReadWhileRunning=true` only when the user explicitly accepts best-effort reads.

Use `resumeAfterRead:false` when the user wants the target to stay halted for follow-up inspection.

### Writing Variables

`write_gdb_variable` supports two modes. When the target is stopped, OctoLink writes, reads back for verification, then resumes execution automatically. When `target_state` is `running`, OctoLink sends `set var` asynchronously and returns `verified:false`; verify the effect through `telemetry_get_history` or a related stream/GDB watch instead of forcing an immediate halt.

### GDB Health And Recovery

If a GDB operation times out, the GDB/OpenOCD connection may be wedged rather than merely slow. Required recovery flow:

1. Call `debug_preflight` and `gdb_health_check` once.
2. If the chain is unhealthy, obtain an `allow_reset` lease.
3. Call `debug_recover_stack` once with `confirm:true`; it inspects and recovers OpenOCD and GDB as one chain.
4. If recovery fails, report its `failureClass` and return to cached telemetry. Do not loop halt, reset, GDB restart, or OpenOCD restart calls.

Avoid issuing many parallel GDB requests from a client; OctoLink serializes GDB access internally.

## Sample Tool Call

```json
// Read 16 bytes from address 0x08000000
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"read_memory_bytes","arguments":{"address":"0x08000000","length":16}}}
```

## Known Limitations

- **Per-connection request order:** Each TCP connection processes requests sequentially. Different clients may connect concurrently, up to the active connection cap.
- **Connection cap:** The TCP server caps active client connections at 8 and closes idle connections after roughly 30 minutes.
- **No transport authentication:** Any local process can connect. The debug lease prevents conflicting state-changing access but is not a security credential.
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
- **Concurrent clients:** The underlying TCP server accepts multiple proxy/client connections, capped at 8 active connections. Tool calls still share the same OctoLink debug backend, so avoid issuing conflicting target-control requests from several clients at once.
- **Notifications:** JSON-RPC notifications (messages without an `id` field) are forwarded but have no response. The proxy skips waiting for a response after sending a notification.
- **Read timeout:** The proxy skips response reads for notifications, and waits up to 30 seconds for request responses. Very long-running tool calls may still time out.

## Future Plans

- **True MCP transport:** Implement the official MCP streamable-HTTP transport so standard MCP clients (Claude Desktop, etc.) can connect without a custom bridge.
- **Durable session ledger:** Persist debug leases/jobs and launch manifests across application restarts.
- **Authentication:** Add a shared-secret or token-based auth layer for the TCP listener.
