import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "./App.css";

// ── Types ───────────────────────────────────────────────────────────────────

interface BackendStatus {
  app_name: string;
  backend: string;
  status: string;
  version: string;
  message: string;
}

interface ToolStatus {
  name: string;
  command: string;
  available: boolean;
  version?: string | null;
  error?: string | null;
}

interface OpenOcdConfig {
  interface_cfg: string;
  target_cfg: string;
  adapter_speed: number;
  extra_args?: string[] | null;
}

interface OpenOcdPreset {
  name: string;
  interface_cfg: string;
  target_cfg: string;
  adapter_speed: number;
  description: string;
}

interface OpenOcdStatus {
  running: boolean;
  pid?: number | null;
  gdb_port_occupied: boolean;
  telnet_port_occupied: boolean;
  tcl_port_occupied: boolean;
  gdb_server_ready: boolean;
  telnet_server_ready: boolean;
  tcl_server_ready: boolean;
  target_ready: boolean;
  target_info?: string | null;
  last_error?: string | null;
  last_exit_code?: number | null;
  message: string;
}

interface OpenOcdLogEvent {
  stream: string;
  line: string;
  timestamp_ms: number;
}

interface GdbConfig {
  elf_path?: string | null;
}

interface GdbStatus {
  running: boolean;
  pid?: number | null;
  elf_path?: string | null;
  connected_to_target: boolean;
  last_exit_code?: number | null;
  message: string;
}

interface GdbLogEvent {
  stream: string;
  line: string;
  timestamp_ms: number;
}

interface GdbCommandResult {
  sent: boolean;
  command: string;
  message: string;
}

interface ConnectGdbResult {
  sent: boolean;
  command: string;
  success: boolean;
  status: GdbStatus;
  message: string;
  raw_response?: string | null;
}

interface EvaluateExpressionRequest {
  expression: string;
  timeout_ms?: number | null;
}

interface EvaluateExpressionResult {
  expression: string;
  success: boolean;
  value?: string | null;
  raw_response: string;
  error?: string | null;
}

interface ReadMemoryBytesResult {
  address: string;
  length: number;
  success: boolean;
  raw_response: string;
  contents_hex?: string | null;
  bytes?: number[] | null;
  u32_le?: number | null;
  error?: string | null;
}

interface OpenOcdMonitorResult {
  command: string;
  success: boolean;
  raw_response: string;
  parsed_value?: string | null;
  error?: string | null;
}

// ── App Component ───────────────────────────────────────────────────────────

function App() {
  // Backend status
  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState("");

  // Toolchain
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [toolsLoading, setToolsLoading] = useState(false);
  const [toolsError, setToolsError] = useState("");

  // OpenOCD presets
  const [presets, setPresets] = useState<OpenOcdPreset[]>([]);
  const [selectedPreset, setSelectedPreset] = useState("");

  // OpenOCD config
  const [interfaceCfg, setInterfaceCfg] = useState("cmsis-dap.cfg");
  const [targetCfg, setTargetCfg] = useState("stm32h7x.cfg");
  const [adapterSpeed, setAdapterSpeed] = useState("10000");

  // OpenOCD state
  const [ocdStatus, setOcdStatus] = useState<OpenOcdStatus>({
    running: false,
    pid: null,
    gdb_port_occupied: false,
    telnet_port_occupied: false,
    tcl_port_occupied: false,
    gdb_server_ready: false,
    telnet_server_ready: false,
    tcl_server_ready: false,
    target_ready: false,
    target_info: null,
    last_error: null,
    last_exit_code: null,
    message: "OpenOCD is not running",
  });
  const [ocdLoading, setOcdLoading] = useState(false);
  const [ocdError, setOcdError] = useState("");
  const [ocdLogs, setOcdLogs] = useState<string[]>([]);
  const ocdLogEndRef = useRef<HTMLDivElement>(null);

  // GDB state
  const [elfPath, setElfPath] = useState("");
  const [gdbStatus, setGdbStatus] = useState<GdbStatus>({
    running: false,
    pid: null,
    elf_path: null,
    connected_to_target: false,
    last_exit_code: null,
    message: "GDB is not running",
  });
  const [gdbLoading, setGdbLoading] = useState(false);
  const [gdbError, setGdbError] = useState("");
  const [gdbLogs, setGdbLogs] = useState<string[]>([]);
  const gdbLogEndRef = useRef<HTMLDivElement>(null);
  const [miCommand, setMiCommand] = useState(
    '-interpreter-exec console "info registers"'
  );

  // Evaluate expression state
  const [expression, setExpression] = useState("uwTick");
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalResult, setEvalResult] = useState<EvaluateExpressionResult | null>(null);
  const [memBytesResult, setMemBytesResult] = useState<ReadMemoryBytesResult | null>(null);
  const [monitorResult, setMonitorResult] = useState<OpenOcdMonitorResult | null>(null);
  const [evalError, setEvalError] = useState("");

  // ── Load presets on mount ───────────────────────────────────────────────

  useEffect(() => {
    invoke<OpenOcdPreset[]>("get_openocd_presets")
      .then(setPresets)
      .catch(() => {});
  }, []);

  // ── Listen for OpenOCD log events ───────────────────────────────────────

  useEffect(() => {
    const unlisten = listen<OpenOcdLogEvent>("openocd-log", (event) => {
      const { stream, line } = event.payload;
      setOcdLogs((prev) => [...prev, `[${stream}] ${line}`]);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // ── Auto-refresh OpenOCD status when log parsing detects changes ──────

  const lastOcdRefresh = useRef(0);
  useEffect(() => {
    const unlisten = listen("openocd-status-updated", () => {
      const now = Date.now();
      if (now - lastOcdRefresh.current < 500) return; // throttle 500ms
      lastOcdRefresh.current = now;
      invoke<OpenOcdStatus>("get_openocd_status")
        .then(setOcdStatus)
        .catch(() => {});
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // ── Listen for GDB log events ───────────────────────────────────────────

  useEffect(() => {
    const unlisten = listen<GdbLogEvent>("gdb-log", (event) => {
      const { stream, line } = event.payload;
      setGdbLogs((prev) => [...prev, `[${stream}] ${line}`]);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Auto-scroll logs
  useEffect(() => {
    ocdLogEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [ocdLogs]);

  useEffect(() => {
    gdbLogEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [gdbLogs]);

  // ── Preset selection ────────────────────────────────────────────────────

  function onPresetChange(name: string) {
    setSelectedPreset(name);
    const p = presets.find((p) => p.name === name);
    if (p) {
      setInterfaceCfg(p.interface_cfg);
      setTargetCfg(p.target_cfg);
      setAdapterSpeed(String(p.adapter_speed));
    }
  }

  // ── Backend status handler ──────────────────────────────────────────────

  async function checkStatus() {
    setStatusLoading(true);
    setStatusError("");
    try {
      const result = await invoke<BackendStatus>("get_backend_status");
      setStatus(result);
    } catch (e) {
      setStatusError(String(e));
      setStatus(null);
    } finally {
      setStatusLoading(false);
    }
  }

  // ── Toolchain handler ───────────────────────────────────────────────────

  async function checkToolchain() {
    setToolsLoading(true);
    setToolsError("");
    try {
      const result = await invoke<ToolStatus[]>("check_toolchain");
      setTools(result);
    } catch (e) {
      setToolsError(String(e));
      setTools([]);
    } finally {
      setToolsLoading(false);
    }
  }

  // ── OpenOCD handlers ────────────────────────────────────────────────────

  async function startOpenOcd() {
    setOcdLoading(true);
    setOcdError("");
    try {
      const config: OpenOcdConfig = {
        interface_cfg: interfaceCfg,
        target_cfg: targetCfg,
        adapter_speed: parseInt(adapterSpeed, 10) || 10000,
      };
      const result = await invoke<OpenOcdStatus>("start_openocd", { config });
      setOcdStatus(result);
    } catch (e) {
      setOcdError(String(e));
    } finally {
      setOcdLoading(false);
    }
  }

  async function stopOpenOcd() {
    setOcdLoading(true);
    setOcdError("");
    try {
      const result = await invoke<OpenOcdStatus>("stop_openocd");
      setOcdStatus(result);
    } catch (e) {
      setOcdError(String(e));
    } finally {
      setOcdLoading(false);
    }
  }

  async function refreshOcdStatus() {
    try {
      const result = await invoke<OpenOcdStatus>("get_openocd_status");
      setOcdStatus(result);
    } catch (e) {
      setOcdError(String(e));
    }
  }

  function clearOcdLogs() {
    setOcdLogs([]);
  }

  async function killAllOpenOcd() {
    if (!window.confirm("This will kill ALL openocd.exe processes on this computer. Continue?")) return;
    setOcdLoading(true);
    setOcdError("");
    try {
      const msg = await invoke<string>("kill_all_openocd_processes");
      // Refresh status after kill
      const result = await invoke<OpenOcdStatus>("get_openocd_status");
      setOcdStatus(result);
      alert(msg);
    } catch (e) {
      setOcdError(String(e));
    } finally {
      setOcdLoading(false);
    }
  }

  async function killAllGdb() {
    if (!window.confirm("This will kill ALL arm-none-eabi-gdb.exe processes on this computer. Continue?")) return;
    setGdbLoading(true);
    setGdbError("");
    try {
      const msg = await invoke<string>("kill_all_gdb_processes");
      const result = await invoke<GdbStatus>("get_gdb_status");
      setGdbStatus(result);
      alert(msg);
    } catch (e) {
      setGdbError(String(e));
    } finally {
      setGdbLoading(false);
    }
  }

  // ── GDB handlers ────────────────────────────────────────────────────────

  async function startGdb() {
    setGdbLoading(true);
    setGdbError("");
    try {
      const config: GdbConfig = {
        elf_path: elfPath || null,
      };
      const result = await invoke<GdbStatus>("start_gdb", { config });
      setGdbStatus(result);
    } catch (e) {
      setGdbError(String(e));
    } finally {
      setGdbLoading(false);
    }
  }

  async function stopGdb() {
    setGdbLoading(true);
    setGdbError("");
    try {
      const result = await invoke<GdbStatus>("stop_gdb");
      setGdbStatus(result);
    } catch (e) {
      setGdbError(String(e));
    } finally {
      setGdbLoading(false);
    }
  }

  async function refreshGdbStatus() {
    try {
      const result = await invoke<GdbStatus>("get_gdb_status");
      setGdbStatus(result);
    } catch (e) {
      setGdbError(String(e));
    }
  }

  async function connectToOpenOcd() {
    setGdbError("");
    // Gate: warn if current OpenOCD hasn't reported GDB server ready
    if (!ocdStatus.gdb_server_ready) {
      if (!window.confirm(
        "Current OctoLink OpenOCD has not reported GDB server ready. " +
        "You may connect to a stale OpenOCD process. Continue?"
      )) return;
    }
    if (!ocdStatus.target_ready) {
      if (!window.confirm(
        "OpenOCD GDB server may be ready, but MCU target is not ready. " +
        "Memory reads may be invalid. Continue?"
      )) return;
    }
    try {
      const result = await invoke<ConnectGdbResult>("connect_gdb_to_openocd");
      // Use the full status returned from backend
      setGdbStatus(result.status);
      if (!result.success) {
        setGdbError(result.message);
      }
    } catch (e) {
      setGdbStatus((prev) => ({ ...prev, connected_to_target: false }));
      setGdbError(String(e));
    }
  }

  async function sendMiCommand() {
    setGdbError("");
    try {
      await invoke<GdbCommandResult>("send_gdb_mi_command", {
        command: miCommand,
      });
    } catch (e) {
      setGdbError(String(e));
    }
  }

  async function evaluateExpr() {
    setEvalLoading(true);
    setEvalError("");
    setEvalResult(null);
    try {
      const request: EvaluateExpressionRequest = {
        expression,
        timeout_ms: 2000,
      };
      const result = await invoke<EvaluateExpressionResult>("evaluate_expression", {
        request,
      });
      setEvalResult(result);
    } catch (e) {
      setEvalError(String(e));
    } finally {
      setEvalLoading(false);
    }
  }

  async function readCpuid() {
    setEvalLoading(true);
    setEvalError("");
    setEvalResult(null);
    setMemBytesResult(null);
    setMonitorResult(null);
    try {
      const result = await invoke<EvaluateExpressionResult>("read_memory_u32", {
        address: "0xE000ED00",
      });
      setEvalResult(result);
    } catch (e) {
      setEvalError(String(e));
    } finally {
      setEvalLoading(false);
    }
  }

  async function readCpuidByBytes() {
    setEvalLoading(true);
    setEvalError("");
    setEvalResult(null);
    setMemBytesResult(null);
    setMonitorResult(null);
    try {
      const result = await invoke<ReadMemoryBytesResult>("read_memory_bytes", {
        address: "0xE000ED00",
        length: 4,
      });
      setMemBytesResult(result);
    } catch (e) {
      setEvalError(String(e));
    } finally {
      setEvalLoading(false);
    }
  }

  async function readCpuidByMdw() {
    setEvalLoading(true);
    setEvalError("");
    setEvalResult(null);
    setMemBytesResult(null);
    setMonitorResult(null);
    try {
      const result = await invoke<OpenOcdMonitorResult>("monitor_mdw", {
        address: "0xE000ED00",
        count: 1,
      });
      setMonitorResult(result);
    } catch (e) {
      setEvalError(String(e));
    } finally {
      setEvalLoading(false);
    }
  }

  function clearGdbLogs() {
    setGdbLogs([]);
  }

  function toHex(value: string | null | undefined): string | null {
    if (!value) return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return null;
    return "0x" + Math.floor(n).toString(16).toUpperCase();
  }

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <main className="container">
      <h1>OctoLink</h1>
      <p className="subtitle">Agent-ready Embedded Debugging Bridge</p>

      {/* ── Section 1 & 2: Backend Status + Toolchain ─────────────────────── */}
      <div className="button-row">
        <button onClick={checkStatus} disabled={statusLoading}>
          {statusLoading ? "Checking..." : "Check Backend Status"}
        </button>
        <button onClick={checkToolchain} disabled={toolsLoading}>
          {toolsLoading ? "Checking..." : "Check Toolchain"}
        </button>
      </div>

      {statusError && <p className="error">{statusError}</p>}

      {status && (
        <div className="card">
          <div className="card-row">
            <span className="label">App Name</span>
            <span className="value">{status.app_name}</span>
          </div>
          <div className="card-row">
            <span className="label">Backend</span>
            <span className="value">{status.backend}</span>
          </div>
          <div className="card-row">
            <span className="label">Status</span>
            <span className="value status-ok">{status.status}</span>
          </div>
          <div className="card-row">
            <span className="label">Version</span>
            <span className="value">{status.version}</span>
          </div>
          <div className="card-row">
            <span className="label">Message</span>
            <span className="value">{status.message}</span>
          </div>
        </div>
      )}

      {toolsError && <p className="error">{toolsError}</p>}

      {tools.length > 0 && (
        <div className="tool-table-wrap">
          <table className="tool-table">
            <thead>
              <tr>
                <th>Tool</th>
                <th>Command</th>
                <th>Status</th>
                <th>Version / Error</th>
              </tr>
            </thead>
            <tbody>
              {tools.map((t) => (
                <tr key={t.name}>
                  <td>{t.name}</td>
                  <td className="cmd">{t.command}</td>
                  <td>
                    <span className={t.available ? "badge-ok" : "badge-missing"}>
                      {t.available ? "OK" : "Missing"}
                    </span>
                  </td>
                  <td className="detail">
                    {t.available ? t.version : t.error}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Section 3 & 4: OpenOCD Panel ──────────────────────────────────── */}
      <h2 className="section-title">OpenOCD</h2>

      {presets.length > 0 && (
        <div className="ocd-preset-row">
          <label>
            <span>Preset</span>
            <select
              value={selectedPreset}
              onChange={(e) => onPresetChange(e.target.value)}
            >
              <option value="">-- Custom --</option>
              {presets.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {selectedPreset && (
            <span className="preset-desc">
              {presets.find((p) => p.name === selectedPreset)?.description}
            </span>
          )}
        </div>
      )}

      <div className="ocd-config">
        <label>
          <span>Interface CFG</span>
          <input
            type="text"
            value={interfaceCfg}
            onChange={(e) => {
              setInterfaceCfg(e.target.value);
              setSelectedPreset("");
            }}
            placeholder="cmsis-dap.cfg"
          />
        </label>
        <label>
          <span>Target CFG</span>
          <input
            type="text"
            value={targetCfg}
            onChange={(e) => {
              setTargetCfg(e.target.value);
              setSelectedPreset("");
            }}
            placeholder="stm32h7x.cfg"
          />
        </label>
        <label>
          <span>Adapter Speed</span>
          <input
            type="text"
            value={adapterSpeed}
            onChange={(e) => {
              setAdapterSpeed(e.target.value);
              setSelectedPreset("");
            }}
            placeholder="10000"
          />
        </label>
      </div>

      <div className="button-row">
        <button onClick={startOpenOcd} disabled={ocdLoading || ocdStatus.running}>
          Start OpenOCD
        </button>
        <button onClick={stopOpenOcd} disabled={ocdLoading || !ocdStatus.running}>
          Stop OpenOCD
        </button>
        <button onClick={refreshOcdStatus}>Get Status</button>
        <button onClick={clearOcdLogs} className="btn-secondary">
          Clear Log
        </button>
        <button onClick={killAllOpenOcd} className="btn-danger">
          Kill All OpenOCD
        </button>
        <button onClick={killAllGdb} className="btn-danger">
          Kill All GDB
        </button>
      </div>

      {ocdError && <p className="error">{ocdError}</p>}

      <div className="ocd-status-grid">
        <div className="ocd-status-row">
          <span className="label">Status</span>
          <span className={ocdStatus.running ? "badge-ok" : "badge-missing"}>
            {ocdStatus.running ? "Running" : "Stopped"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">PID</span>
          <span className="value mono">
            {ocdStatus.pid != null ? ocdStatus.pid : "—"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">Port :3333 Occupied</span>
          <span className={ocdStatus.gdb_port_occupied ? "badge-ok" : "badge-missing"}>
            {ocdStatus.gdb_port_occupied ? "Yes" : "No"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">GDB Server Ready</span>
          <span className={ocdStatus.gdb_server_ready ? "badge-ok" : "badge-missing"}>
            {ocdStatus.gdb_server_ready ? "Yes" : "No"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">Port :4444 Occupied</span>
          <span className={ocdStatus.telnet_port_occupied ? "badge-ok" : "badge-missing"}>
            {ocdStatus.telnet_port_occupied ? "Yes" : "No"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">Telnet Server Ready</span>
          <span className={ocdStatus.telnet_server_ready ? "badge-ok" : "badge-missing"}>
            {ocdStatus.telnet_server_ready ? "Yes" : "No"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">Port :6666 Occupied</span>
          <span className={ocdStatus.tcl_port_occupied ? "badge-ok" : "badge-missing"}>
            {ocdStatus.tcl_port_occupied ? "Yes" : "No"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">TCL Server Ready</span>
          <span className={ocdStatus.tcl_server_ready ? "badge-ok" : "badge-missing"}>
            {ocdStatus.tcl_server_ready ? "Yes" : "No"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">Target Ready</span>
          <span className={ocdStatus.target_ready ? "badge-ok" : "badge-missing"}>
            {ocdStatus.target_ready ? "Yes" : "No"}
          </span>
        </div>
        <div className="ocd-status-row full-width">
          <span className="label">Target Info</span>
          <span className="ocd-msg">{ocdStatus.target_info ?? "—"}</span>
        </div>
        {ocdStatus.last_error && (
          <div className="ocd-status-row full-width">
            <span className="label">Last Error</span>
            <span className="ocd-error-text">{ocdStatus.last_error}</span>
          </div>
        )}
        <div className="ocd-status-row">
          <span className="label">Exit Code</span>
          <span className="value mono">
            {ocdStatus.last_exit_code != null ? ocdStatus.last_exit_code : "—"}
          </span>
        </div>
        <div className="ocd-status-row full-width">
          <span className="label">Message</span>
          <span className="ocd-msg">{ocdStatus.message}</span>
        </div>
      </div>

      <div className="log-window">
        {ocdLogs.length === 0 && (
          <div className="log-empty">No logs yet. Start OpenOCD to see output.</div>
        )}
        {ocdLogs.map((line, i) => (
          <div
            key={i}
            className={`log-line ${line.startsWith("[stderr]") ? "log-stderr" : "log-stdout"}`}
          >
            {line}
          </div>
        ))}
        <div ref={ocdLogEndRef} />
      </div>

      {/* ── Section 5 & 6: GDB / MI Panel ────────────────────────────────── */}
      <h2 className="section-title">GDB / MI</h2>

      <div className="gdb-config">
        <label>
          <span>ELF Path (optional)</span>
          <input
            type="text"
            value={elfPath}
            onChange={(e) => setElfPath(e.target.value)}
            placeholder="D:\User\Project\firmware\build\firmware.elf"
          />
        </label>
      </div>

      <div className="button-row">
        <button onClick={startGdb} disabled={gdbLoading || gdbStatus.running}>
          Start GDB
        </button>
        <button onClick={stopGdb} disabled={gdbLoading || !gdbStatus.running}>
          Stop GDB
        </button>
        <button onClick={refreshGdbStatus}>Get Status</button>
        <button
          onClick={connectToOpenOcd}
          disabled={!gdbStatus.running}
          className="btn-accent"
        >
          Connect to OpenOCD
        </button>
        <button onClick={clearGdbLogs} className="btn-secondary">
          Clear GDB Log
        </button>
      </div>

      {/* MI command input */}
      <div className="mi-input-row">
        <input
          type="text"
          value={miCommand}
          onChange={(e) => setMiCommand(e.target.value)}
          placeholder="MI command..."
          className="mi-input"
        />
        <button onClick={sendMiCommand} disabled={!gdbStatus.running}>
          Send MI Command
        </button>
      </div>

      {gdbError && <p className="error">{gdbError}</p>}

      {/* GDB status card */}
      <div className="ocd-status-grid">
        <div className="ocd-status-row">
          <span className="label">Status</span>
          <span className={gdbStatus.running ? "badge-ok" : "badge-missing"}>
            {gdbStatus.running ? "Running" : "Stopped"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">PID</span>
          <span className="value mono">
            {gdbStatus.pid != null ? gdbStatus.pid : "—"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">ELF</span>
          <span className="value mono" title={gdbStatus.elf_path || ""}>
            {gdbStatus.elf_path
              ? gdbStatus.elf_path.length > 30
                ? "..." + gdbStatus.elf_path.slice(-27)
                : gdbStatus.elf_path
              : "—"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">Target</span>
          <span className={gdbStatus.connected_to_target ? "badge-ok" : "badge-missing"}>
            {gdbStatus.connected_to_target ? "Connected" : "Disconnected / Unknown"}
          </span>
        </div>
        <div className="ocd-status-row">
          <span className="label">Exit Code</span>
          <span className="value mono">
            {gdbStatus.last_exit_code != null ? gdbStatus.last_exit_code : "—"}
          </span>
        </div>
        <div className="ocd-status-row full-width">
          <span className="label">Message</span>
          <span className="ocd-msg">{gdbStatus.message}</span>
        </div>
      </div>

      {/* GDB log window */}
      <div className="log-window">
        {gdbLogs.length === 0 && (
          <div className="log-empty">No GDB logs yet. Start GDB to see MI output.</div>
        )}
        {gdbLogs.map((line, i) => (
          <div
            key={i}
            className={`log-line ${line.startsWith("[octolink]") ? "log-octolink" : line.startsWith("[stderr]") ? "log-stderr" : "log-stdout"}`}
          >
            {line}
          </div>
        ))}
        <div ref={gdbLogEndRef} />
      </div>

      {/* ── Evaluate Expression ───────────────────────────────────────────── */}
      <h3 className="sub-section-title">Evaluate Expression</h3>

      <div className="eval-input-row">
        <input
          type="text"
          value={expression}
          onChange={(e) => setExpression(e.target.value)}
          placeholder="uwTick or chassis_move.theta"
          className="eval-input"
        />
        <button onClick={evaluateExpr} disabled={evalLoading || !gdbStatus.running}>
          {evalLoading ? "Evaluating..." : "Evaluate"}
        </button>
      </div>

      <div className="eval-input-row" style={{ marginTop: '0.5em' }}>
        <button onClick={readCpuid} disabled={evalLoading || !gdbStatus.running} className="btn-accent">
          Read CPUID by Expression
        </button>
        <button onClick={readCpuidByBytes} disabled={evalLoading || !gdbStatus.running} className="btn-accent">
          Read CPUID by Memory Bytes
        </button>
        <button onClick={readCpuidByMdw} disabled={evalLoading || !gdbStatus.running} className="btn-accent">
          Read CPUID by OpenOCD mdw
        </button>
      </div>

      {evalError && <p className="error">{evalError}</p>}

      {evalResult && (
        <div className="eval-result-card">
          <div className="card-row">
            <span className="label">Expression</span>
            <span className="value mono">{evalResult.expression}</span>
          </div>
          <div className="card-row">
            <span className="label">Success</span>
            <span className={evalResult.success ? "badge-ok" : "badge-missing"}>
              {evalResult.success ? "Yes" : "No"}
            </span>
          </div>
          {evalResult.success && (
            <>
              <div className="card-row">
                <span className="label">Value</span>
                <span className="value mono eval-value">{evalResult.value ?? "—"}</span>
              </div>
              {toHex(evalResult.value) && (
                <div className="card-row">
                  <span className="label">Hex Value</span>
                  <span className="value mono eval-hex">{toHex(evalResult.value)}</span>
                </div>
              )}
            </>
          )}
          {!evalResult.success && evalResult.error && (
            <div className="card-row">
              <span className="label">Error</span>
              <span className="value eval-error-text">{evalResult.error}</span>
            </div>
          )}
          <div className="card-row full-width">
            <span className="label">Raw MI</span>
            <span className="value mono eval-raw">{evalResult.raw_response}</span>
          </div>
        </div>
      )}

      {memBytesResult && (
        <div className="eval-result-card">
          <div className="card-row">
            <span className="label">Address</span>
            <span className="value mono">{memBytesResult.address}</span>
          </div>
          <div className="card-row">
            <span className="label">Length</span>
            <span className="value mono">{memBytesResult.length}</span>
          </div>
          <div className="card-row">
            <span className="label">Success</span>
            <span className={memBytesResult.success ? "badge-ok" : "badge-missing"}>
              {memBytesResult.success ? "Yes" : "No"}
            </span>
          </div>
          {memBytesResult.success && (
            <>
              <div className="card-row">
                <span className="label">Contents Hex</span>
                <span className="value mono eval-hex">{memBytesResult.contents_hex ?? "—"}</span>
              </div>
              <div className="card-row">
                <span className="label">Bytes</span>
                <span className="value mono">{memBytesResult.bytes?.map(b => b.toString(16).padStart(2, '0')).join(' ') ?? "—"}</span>
              </div>
              <div className="card-row">
                <span className="label">U32 LE</span>
                <span className="value mono eval-value">{memBytesResult.u32_le ?? "—"}</span>
              </div>
              {memBytesResult.u32_le != null && toHex(String(memBytesResult.u32_le)) && (
                <div className="card-row">
                  <span className="label">U32 LE Hex</span>
                  <span className="value mono eval-hex">{toHex(String(memBytesResult.u32_le))}</span>
                </div>
              )}
            </>
          )}
          {!memBytesResult.success && memBytesResult.error && (
            <div className="card-row">
              <span className="label">Error</span>
              <span className="value eval-error-text">{memBytesResult.error}</span>
            </div>
          )}
          <div className="card-row full-width">
            <span className="label">Raw MI</span>
            <span className="value mono eval-raw">{memBytesResult.raw_response}</span>
          </div>
        </div>
      )}

      {monitorResult && (
        <div className="eval-result-card">
          <div className="card-row">
            <span className="label">Command</span>
            <span className="value mono">{monitorResult.command}</span>
          </div>
          <div className="card-row">
            <span className="label">Success</span>
            <span className={monitorResult.success ? "badge-ok" : "badge-missing"}>
              {monitorResult.success ? "Yes" : "No"}
            </span>
          </div>
          {monitorResult.success && monitorResult.parsed_value && (
            <div className="card-row">
              <span className="label">Parsed Value</span>
              <span className="value mono eval-hex">{monitorResult.parsed_value}</span>
            </div>
          )}
          {!monitorResult.success && monitorResult.error && (
            <div className="card-row">
              <span className="label">Error</span>
              <span className="value eval-error-text">{monitorResult.error}</span>
            </div>
          )}
          <div className="card-row full-width">
            <span className="label">Raw Response</span>
            <span className="value mono eval-raw">{monitorResult.raw_response}</span>
          </div>
        </div>
      )}
    </main>
  );
}

export default App;
