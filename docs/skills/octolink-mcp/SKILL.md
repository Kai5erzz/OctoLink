---
name: octolink-mcp
description: Use OctoLink through its local MCP server for embedded MCU debugging, OpenOCD/GDB inspection, serial telemetry, deterministic Debug Flow automation, breakpoint and fault diagnosis, or controlled target operations. Trigger when the user asks Codex to inspect a board, read MCU variables, monitor a threshold, automate a timestamped debug sequence, stop an MCU on a condition, use OctoLink/OctoPet Agent Bridge, or diagnose an OctoLink MCP connection.
---

# OctoLink MCP

Operate OctoLink as a controlled hardware-debug bridge. Prefer structured OctoLink tools over shell commands or raw GDB.

## Establish the session

1. Confirm the `octolink` MCP tools are available. If not, tell the user to open OctoLink, select **代理**, start the MCP service on `127.0.0.1:48731`, then open a new Codex task so its tool inventory refreshes.
2. Call `debug_preflight` before the first GDB, target-control, reset, recovery, or flash action of a hardware session.
3. Read `failureClasses`, effective OpenOCD command/config hashes, port owners, ELF identity, expected/detected DPIDR, target state, and active job.
4. Stop if another process owns a required debug port. Do not kill or take over an external debugger automatically.
5. Use `workspace_get_active_config` when paths, firmware identity, or workspace provenance matter.

## Respect authorization

Acquire a connection lease with `debug_session_takeover` only after the user has authorized the required level:

- `observe_only`: status, cached telemetry, identities, read-only inspection that cannot halt the MCU.
- `allow_halt`: halt/continue, breakpoints, bounded GDB sampling, variable writes, and Debug Flow actions that can halt.
- `allow_reset`: reset and full OpenOCD/GDB recovery.
- `allow_flash`: transactional firmware flashing.

Use the weakest sufficient level. Pass `confirm:true` wherever the tool schema requires it. Explain the exact target-state effect immediately before a state-changing call. A lease is not blanket consent for unrelated actions.

Release the lease after the requested workflow finishes when no follow-up target action is pending.

## Choose the correct data path

- For a running MCU and trend/history questions, discover cached data with `telemetry_find_series`, then use `telemetry_get_history` or triggered capture. Do not repeatedly halt for live trends.
- For one exact stopped-state snapshot, use the dedicated read tools. Use `gdb_read_expressions_safe` once if a temporary halt is explicitly acceptable.
- If one halt/read attempt fails, stop synchronous retries. Inspect health and telemetry; request `allow_reset` before one `debug_recover_stack` attempt if recovery is necessary.
- Use `debug_capture_fault_context` before recovery when preserving fault evidence matters.
- Never parallelize GDB or target-control calls. OctoLink serializes them, and Debug Flow owns the whole GDB channel while running.

## Use Debug Flow for time-sensitive sequences

Use Debug Flow when correctness depends on local timing or a condition must be acted on without waiting for another Codex response. Codex authors the complete immutable plan; OctoLink validates and executes it locally.

Supported `octolink.debug-flow/v1` actions:

- `read`: read one or more safe scalar expressions.
- `waitUntil`: poll a scalar expression and compare using `eq`, `ne`, `gt`, `gte`, `lt`, or `lte`.
- `halt`, `continue`, `delay`, `log`.

V1 expressions are deliberately narrow: allow scalar symbols, direct field chains, and registers such as `motor.temperature`, `control.feedback.speed`, or `$pc`. Do not use arrays, pointers, arithmetic, casts, assignments, or function calls.

Every plan must be finite and declare `maxDurationMs`, `maxReads`, and `maxAuditEvents`. Keep `atMs` values monotonic. Give any step that may halt or continue at least 5000 ms of `timeoutMs`.

Follow this sequence exactly:

1. Build the complete flow document.
2. Call `debug_flow_validate`; do not touch the MCU during validation.
3. Inspect `valid`, `errors`, `warnings`, `requiredAuthorization`, and `estimatedMaxReads`.
4. Present the immutable action summary and required authorization when the user has not already authorized that exact execution.
5. Acquire or renew the matching lease with `debug_session_takeover` and `confirm:true`.
6. Call `debug_flow_start` with the exact validated flow and `confirm:true`; do not mutate it between validation and start.
7. Poll `debug_flow_get` using the returned `jobId`. Do not issue other GDB/target operations while it runs.
8. Report terminal status, final target state, reads used, audit truncation, matched condition, and the relevant audit evidence.
9. On a user cancellation request, call `debug_flow_cancel` with `confirm:true`. If the original connection was lost, acquire a newly authorized `allow_halt` lease before taking over cancellation.

Example skeleton:

```json
{
  "schemaVersion": "octolink.debug-flow/v1",
  "name": "stop on temperature threshold",
  "limits": {
    "maxDurationMs": 30000,
    "maxReads": 350,
    "maxAuditEvents": 500
  },
  "steps": [
    {
      "id": "baseline",
      "atMs": 100,
      "timeoutMs": 6000,
      "kind": "read",
      "expressions": ["motor.temperature", "motor.current"],
      "haltIfRunning": true,
      "resumeAfter": true
    },
    {
      "id": "guard",
      "atMs": 200,
      "timeoutMs": 20000,
      "kind": "waitUntil",
      "expression": "motor.temperature",
      "comparison": "gte",
      "value": 80,
      "pollIntervalMs": 100,
      "haltIfRunning": true,
      "resumeBetweenPolls": true,
      "stopOnMatch": true,
      "failOnTimeout": false
    },
    {
      "id": "capture",
      "timeoutMs": 2000,
      "kind": "read",
      "expressions": ["motor.temperature", "motor.current", "$pc"],
      "haltIfRunning": false,
      "resumeAfter": false
    }
  ]
}
```

## Handle common operations

- Diagnose: `debug_diagnose_session` and `debug_get_session_state`.
- Read source around a stop: `debug_get_source_context`.
- Set/clear breakpoints: dedicated breakpoint tools, with required confirmation.
- Write a variable: prefer `debug_write_and_verify`; report requested value and read-back verification separately.
- Recover: use `debug_recover_stack` once under `allow_reset`; do not manually restart only one layer and claim recovery.
- Flash: use `firmware_flash` under `allow_flash`; poll `debug_job_get` and report write, verification, reset, and reconnect independently.
- Serial: check `get_serial_status`, open/write/close deliberately, and do not assume a capture opens a port or creates a watch.

If the task concerns BMI088, CAN, boot, RTOS, or MSPM0G3507 diagnostics, inspect only the relevant JSON file under `profiles/` before selecting signals. Do not load all profiles by default.

## Preserve evidence and safety

Keep observation separate from interpretation. Include firmware identity/config hashes and capture identifiers in conclusions when available. Never claim a control or tuning result without samples covering the requested interval.

Treat session health and session-state tools as cache-only observations of the latest GDB `*running` / `*stopped` async record. They must never use stack, frame, expression, or memory queries to reconcile state. Before any stopped-only read or write, require an async `gdb_async_stopped` receipt; if state is running or unconfirmed, use telemetry or obtain `allow_halt` authorization and perform one confirmed interrupt.

Debug Flow is millisecond-to-second debug automation, not a hard-real-time safety interlock. MCU firmware or independent safety hardware must own emergency stop, limits, watchdogs, and loss-of-communication behavior.
