# OctoLink MCP Skill

Practical operating guide for Claude / AI agents using OctoLink MCP tools to debug embedded targets via GDB, OpenOCD, and serial.

---

## When to Use

Use OctoLink MCP when you need to:

- Inspect target memory, variables, registers, or RTOS state
- Read sensor data or peripheral registers from an embedded target
- Set/delete breakpoints and control execution (step, continue, reset)
- Monitor multiple variables in a single safe batch read
- Communicate with the target via serial port (text or binary)
- Decode OctoLite / legacy binary telemetry frames over serial

**Do not use** when the target is not connected or GDB is not running. Always check status first.

---

## Startup Checklist

Before issuing any MCP tool call, verify the environment:

- [ ] **OctoLink GUI is running**
- [ ] **Agent Bridge MCP server is green** (open Agent Bridge modal -> Start MCP Server -> status dot green)
- [ ] **Project `.mcp.json` is configured** (or `--mcp-config` passed to Claude Code)
- [ ] **Target is connected** - call `get_openocd_status` (running, target detected)
- [ ] **GDB is running** - call `get_gdb_status` (running, ELF loaded, connected)
- [ ] **Serial port status** - call `get_serial_status` if serial work is planned

### Quick health snapshot

```
Tool: get_debug_context
```

Returns a single snapshot of all subsystems: backend, OpenOCD, GDB, serial, offline symbols, with timestamp. Use this as your first call to assess readiness.

### Recommended first calls

| Call | What it tells you |
|------|-------------------|
| `get_debug_context` | Full subsystem snapshot - fastest way to see what's ready |
| `get_gdb_status` | GDB running, PID, ELF path, connection state |
| `get_openocd_status` | OpenOCD running, PID, port, target detection |
| `get_serial_status` | Serial open/closed, baud, RX/TX counters |

---

## Confirmation Convention

State-changing operations require `"confirm": true` in the arguments. Without it the tool returns an error.

| Tool | Requires `confirm` |
|------|:------------------:|
| `get_debug_context`, `get_gdb_status`, `get_openocd_status`, `get_serial_status`, `list_serial_ports`, `get_offline_symbol_status` | No |
| `gdb_evaluate_expression`, `gdb_evaluate_expressions`, `gdb_read_expressions_safe` | No |
| `read_memory_u32`, `read_memory_bytes` | No |
| `gdb_list_breakpoints` | No |
| `target_interrupt` | No (halting is safe) |
| `write_gdb_variable` | **Yes** |
| `gdb_set_breakpoint`, `gdb_delete_breakpoint` | **Yes** |
| `target_continue` | **Yes** |
| `target_step`, `target_next` | **Yes** |
| `target_reset_halt`, `target_reset_run` | **Yes** |
| `serial_open`, `serial_close`, `serial_write`, `serial_clear_counters` | **Yes** |

Always inform the user what will happen before calling a confirm-required tool.

---

## Safe GDB Variable Read/Write Workflow

### Reading variables (safe, read-only)

**Single expression:**

```
Tool: gdb_evaluate_expression
Args: { "expression": "myVariable" }
```

**Batch read (up to 256 expressions, server auto-chunks at 32):**

```
Tool: gdb_evaluate_expressions
Args: { "expressions": ["var1", "var2", "sensor.temp"], "timeoutMs": 2000 }
```

**Safe batch read with auto halt/resume (preferred for agents):**

```
Tool: gdb_read_expressions_safe
Args: {
  "expressions": ["uwTick", "sensorValue", "motorPWM"],
  "haltIfRunning": true,
  "resumeAfterRead": true,
  "allowReadWhileRunning": false
}
```

Response fields to check:

| Field | Meaning |
|-------|---------|
| `readAttempted` | `false` if halt failed and `allowReadWhileRunning=false` - no data read |
| `haltSucceeded` | Whether target was halted for the read |
| `target_state_before` / `target_state_after` | State transitions |
| `recommendedNextTool` | `"target_reset_halt"` when halt failed early |
| `warnings` | Non-fatal halt/resume problems |

**If `readAttempted: false`:** Do NOT retry single-expression reads. The target could not be halted cleanly. Ask the user before attempting `target_reset_halt`.

### Writing variables (destructive - requires confirm)

```
Tool: write_gdb_variable
Args: {
  "expression": "motorSpeed",
  "value": "1500",
  "confirm": true
}
```

**Workflow:**

1. **Halt the target first** - `write_gdb_variable` refuses to write while target is running. Use `target_interrupt` or `target_reset_halt`.
2. **Write with `confirm: true`** - the tool writes the value then reads it back.
3. **Verify** - check `verified: true/false` and `readBackValue` in the response.
4. **Resume only when appropriate** - call `target_continue` (with `confirm: true`) only after the user confirms it's safe.

### Read memory

```
Tool: read_memory_u32
Args: { "address": "0x40021000" }

Tool: read_memory_bytes
Args: { "address": "0x20000000", "length": 64 }
```

Returns hex string, raw bytes array, and u32 little-endian interpretation. Max 1024 bytes per call.

---

## Target Control Safety

All target control tools require `confirm: true`. **Never call reset/continue without explicit user intent.**

| Tool | Effect | Confirm |
|------|--------|:-------:|
| `target_continue` | Resume execution | **Yes** |
| `target_interrupt` | Halt running target | No |
| `target_reset_halt` | Reset MCU, halt immediately | **Yes** |
| `target_reset_run` | Reset MCU, let it run | **Yes** |
| `target_step` | Step into (one source line) | **Yes** |
| `target_next` | Step over (one source line) | **Yes** |

**Before calling any confirm-required target control tool, tell the user:**
- What the tool will do
- What the expected side effect is (e.g., "this will reset the MCU and halt at the reset vector")

### Target control return semantics

Target-control tools use both GDB/MI response and OctoLink's observed `target_state`. If GDB doesn't emit a fresh `*stopped` event before timeout, OctoLink may return `success: true` with a `warning` when the state already reached the expected value.

Prefer structured fields over raw GDB text:

- `success`
- `target_state_before` / `target_state_after`
- `warning`
- `next_suggestion`

If a command times out and the state is still not coherent, call `get_gdb_status` before trying another GDB command.

---

## Breakpoint Workflow

```
# 1. List existing breakpoints
Tool: gdb_list_breakpoints

# 2. Set a breakpoint (confirm required)
Tool: gdb_set_breakpoint
Args: { "location": "main.c:42", "confirm": true }

# Optional: temporary breakpoint (auto-deletes on hit)
Args: { "location": "main.c:42", "temporary": true, "confirm": true }

# 3. Continue to breakpoint
Tool: target_continue
Args: { "confirm": true }

# 4. Read variables after hit
Tool: gdb_evaluate_expressions
Args: { "expressions": ["localVar", "ptr->field"] }

# 5. Clean up when done
Tool: gdb_delete_breakpoint
Args: { "breakpointId": 1, "confirm": true }
```

Use `temporary: true` for one-shot breakpoints. Always clean up breakpoints when no longer needed.

---

## Memory Workflow

```
# Read a peripheral register
Tool: read_memory_u32
Args: { "address": "0x40021000" }

# Dump a memory block (max 1024 bytes)
Tool: read_memory_bytes
Args: { "address": "0x20000000", "length": 128 }
```

Returns hex string, raw bytes array, and u32 little-endian interpretation. For larger dumps, make multiple calls with incremented addresses.

---

## Serial Workflow

### Lifecycle

1. **Check status** - `get_serial_status`
2. **Open port** - `serial_open` (requires `confirm: true`, closes any previous port first)
3. **Write data** - `serial_write` (requires `confirm: true`, supports text/hex encoding, optional CR/LF append)
4. **Close port** - `serial_close` (requires `confirm: true`)

```
# Check what's open
Tool: get_serial_status

# Open a port
Tool: serial_open
Args: { "portName": "COM3", "baudRate": 115200, "confirm": true }

# Send data
Tool: serial_write
Args: { "data": "help\r\n", "confirm": true }

# Close when done
Tool: serial_close
Args: { "confirm": true }
```

### Safety rules

- Always check `get_serial_status` before opening - avoid opening a port that's already in use.
- Do NOT spam the serial console with rapid writes. Batch data when possible.
- Close the port when the serial task is complete.
- Use `serial_clear_counters` (requires `confirm: true`) to reset RX/TX counters and clear the last serial error.

### OctoLite telemetry protocol

OctoLink supports two serial frame protocols, both decoded by the `octolink_binary` stream decoder:

| Protocol | Frame format |
|----------|-------------|
| Legacy | `A5 5A | version | var_id:u16le | value_type | shape_len | shape... | payload_len:u16le | payload | crc` |
| OctoLite V1 | `AA | var_id:u8 | type_shape:u8 | seq:u8 | payload_len:u8 | payload | crc` |

Set the serial stream decoder to `octolink_binary` in the OctoLink GUI to receive both protocols. OctoLite V1 is lighter and suited for high-rate scalar, array, matrix, and bit-matrix telemetry.

---

## Complete Example: Inspect RTOS Task State

```
# 1. Verify everything is ready
Tool: get_debug_context

# 2. Safe-read task control block fields
Tool: gdb_read_expressions_safe
Args: {
  "expressions": [
    "pxCurrentTCB->pcTaskName",
    "pxCurrentTCB->uxPriority",
    "pxCurrentTCB->pxTopOfStack",
    "uxTopReadyPriority"
  ],
  "haltIfRunning": true,
  "resumeAfterRead": true
}
```

## Complete Example: Set Breakpoint, Hit, Inspect, Resume

```
# 1. Set breakpoint
Tool: gdb_set_breakpoint
Args: { "location": "main.c:42", "confirm": true }

# 2. Continue execution
Tool: target_continue
Args: { "confirm": true }

# 3. (After breakpoint hit) Read local variables
Tool: gdb_evaluate_expressions
Args: { "expressions": ["localVar", "ptr->field"] }

# 4. Resume when inspection is done
Tool: target_continue
Args: { "confirm": true }
```

## Complete Example: Read and Modify a Variable

```
# 1. Halt the target
Tool: target_interrupt

# 2. Read current value
Tool: gdb_evaluate_expression
Args: { "expression": "motorSpeed" }

# 3. Write new value (confirm required)
Tool: write_gdb_variable
Args: { "expression": "motorSpeed", "value": "2000", "confirm": true }

# 4. Verify the readback in the response (verified: true, readBackValue)

# 5. Resume only when user confirms it's safe
Tool: target_continue
Args: { "confirm": true }
```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| GDB tools timeout repeatedly | GDB/OpenOCD connection wedged | Call `get_gdb_status` + `get_openocd_status`. Restart GDB from OctoLink. If persists, restart OpenOCD too. Then `target_reset_halt` and retry. |
| `write_gdb_variable` refuses to write | Target is running | Halt first with `target_interrupt` or `target_reset_halt`. |
| `gdb_read_expressions_safe` returns `readAttempted: false` | Halt failed, target may be stuck | Do NOT retry reads. Ask user, then try `target_reset_halt` with `confirm: true`. |
| `recommendedNextTool: "target_reset_halt"` | Halt failed early | Explain to user that this resets the MCU. Only proceed with user consent. |
| Proxy exits with code 2 | MCP server not running | Open Agent Bridge -> Start MCP Server. |
| `tools/call` returns "confirm required" | Missing `confirm` flag | Add `"confirm": true` to arguments. |
| GDB reports "target is running" on read | Target not halted | Use `gdb_read_expressions_safe` with `haltIfRunning: true`, or halt manually first. |
| Function call limitations | GDB `call` on target requires special setup | `gdb_evaluate_expression` evaluates expressions in GDB's context. Calling arbitrary target functions (e.g., HAL_Delay) may not work via MI commands. Use direct memory/variable reads instead. |
| `CLOSE_WAIT` on TCP socket | Client disconnected uncleanly | Restart the MCP server from Agent Bridge. |
| Proxy stale / no response | OctoLink GUI was restarted while proxy was running | Restart the proxy process. The proxy does not auto-reconnect. |
| Serial port already in use | Previous `serial_open` not closed | Call `serial_close` first, or check `get_serial_status`. |

---

## MCP Debug Log

The **MCP Debug Log** panel in the Agent Bridge UI provides a session/action audit trail. Every MCP tool call is logged with:

- Timestamp
- Tool name
- Log level (info / warn / error / ok)
- Action summary and detail

Use this to verify what the agent actually did during a session, diagnose unexpected behavior, and audit confirm-required operations.

---

## Safety Summary

1. **Check before you act.** `get_debug_context` or `get_gdb_status` first.
2. **Prefer safe reads.** `gdb_read_expressions_safe` with `haltIfRunning: true` when unsure.
3. **Do not write without reason.** Only `write_gdb_variable` when explicitly asked. Always explain side effects.
4. **Batch efficiently.** `gdb_evaluate_expressions` (up to 256) instead of looping single calls.
5. **Respect the lock.** All GDB tools serialize internally. Do not parallelize GDB commands from the client.
6. **Serial lifecycle.** Open -> write -> close. Don't leave ports dangling.
7. **Breakpoint hygiene.** Use `temporary: true` for one-shot. Clean up when done.
8. **Confirm gate.** Always pass `confirm: true` for state-changing tools. Always tell the user first.
9. **Resume carefully.** Only `target_continue` after the user confirms the target is ready.

