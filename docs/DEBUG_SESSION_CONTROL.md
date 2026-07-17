# Debug Session Control

OctoLink's MCP control plane makes a physical debug session reproducible. It records which workspace values are active, which exact OpenOCD command was launched, who owns state-changing access, which firmware image was written, and which telemetry capture supports a conclusion.

## Required Sequence

1. `workspace_get_active_config`
2. `debug_preflight`
3. `debug_session_takeover` with the minimum authorization level
4. Telemetry-first observation or one authorized operation
5. `debug_recover_stack` only when the stack is unhealthy
6. `firmware_flash` only for firmware changes
7. `telemetry_capture_export` for traceable evidence
8. `release_debug_lease`

## Preflight Contract

`debug_preflight` contains:

- `workspace` and `fieldSources`: runtime values and provenance.
- `selectedOpenocd`: final executable, argv, command line, resolved cfg identities, combined config hash, and expected DPIDR parsed from cfg/commands.
- `runningOpenocd.launchSnapshot`: the cfg hashes captured when OpenOCD actually started.
- `runningOpenocd.configDrift`: active config differs from the launch snapshot.
- `ports`: PID/process ownership for 3333, 4444 and 6666.
- `firmware`: canonical path, SHA-256, ELF build-id, size/mtime, Git commit and dirty state.
- `dpidr`: configured and OpenOCD-detected values. OctoLink does not guess a device DPIDR.
- `issues`, `failureClasses`, `readyToConnect`: stable machine-readable decisions.

Important failure classes include:

| Code | Meaning |
|------|---------|
| `device_profile_mode_mismatch` | Active mode differs from the selected device profile |
| `custom_cfg_ignored_by_split` | Split mode omits the custom cfg from argv |
| `openocd_config_drift` | Active cfg/files differ from the running launch snapshot |
| `debug_port_owned_externally` | An untracked process owns an OpenOCD port |
| `debug_port_inspection_failed` | Listener ownership could not be determined, so state-changing work is blocked |
| `openocd_cfg_missing` | A final `-f` cfg cannot be read |
| `openocd_cfg_unreadable` | A sourced cfg/Tcl file exists but cannot be hashed |
| `elf_missing` | Selected firmware image cannot be identified |
| `target_not_detected` | OpenOCD runs but examination did not succeed |
| `openocd_gdb_server_not_ready` | OpenOCD runs but the GDB server is not ready |
| `dpidr_mismatch` | Expected and detected DPIDR differ |
| `dpidr_not_observed` | A DPIDR is expected but the running session did not report one |

## Debug Lease

Authorization ranks are cumulative:

```text
observe_only < allow_halt < allow_reset < allow_flash
```

The lease is scoped to one MCP connection and has an expiry time. A second client remains read-only unless the user explicitly authorizes `force:true`; forced takeover also requires a non-empty audit reason. Closing the owning MCP connection releases the lease. The lease does not replace per-call `confirm:true`.

## Recovery

`debug_recover_stack` performs one staged recovery:

1. Capture preflight.
2. Stop tracked GDB.
3. Inspect tracked OpenOCD.
4. Restart tracked OpenOCD when absent, unhealthy, configuration-drifted, or explicitly requested.
5. Refuse to proceed if an untracked process owns a required port.
6. Wait for the GDB server and validate the expected/detected DPIDR before starting GDB.
7. Restart GDB with the active/saved ELF config.
8. Reconnect and optionally attempt one halt.

Every stage reports success/detail and the response includes a `failureClass`. It never loops halt/reset attempts.

## Flash Transaction And Jobs

`firmware_flash` validates config/image ownership, stops tracked GDB/OpenOCD, checks external ports, writes, evaluates verification separately, resets, and optionally reconnects. It returns a job ID immediately.

Poll with:

```json
{ "jobId": "job-..." }
```

Terminal states:

- `succeeded`: requested write, verification, and reconnect completed.
- `partial`: write completed but verification, post-write OpenOCD commands, or reconnect were not confirmed.
- `failed`: firmware write was not confirmed.

Do not translate `partial` into a generic flash failure. Read `writeCompleted`, `verificationPassed`, `failureClass`, and `reconnect` separately.

## Diagnostic Evidence And Export

`telemetry_configure_watch_set` resolves named sets (`bmi088`, `can`, `boot`, `rtos`) against variables actually present in DWARF. It reports matched and missing signals, asks the UI to add watches, waits briefly for a typed UI receipt, and returns `appliedToUi`. Because adding watches may start GDB polling, this call requires an `allow_halt` lease. When the receipt is delayed, query `telemetry_watch_set_status` with the returned request ID. Never equate `dispatchedToUi`, `appliedToUi`, `polling`, and actual sample availability. Project/device signal declarations live under `docs/skills/octolink-mcp/profiles` rather than in the generic skill workflow.

`telemetry_capture_export` defaults to long CSV with unique columns:

```text
timestamp_ms,relative_time_s,source,key,label,value,text,raw
```

The capture freezes its workspace, firmware identity, OpenOCD hash, and last flash job when `telemetry_start_capture` creates the session. A flash job is linked only when its firmware SHA-256 matches the selected ELF. The adjacent manifest uses that frozen context rather than whatever happens to be active at export time. JSON export uses the same long-sample semantics.
