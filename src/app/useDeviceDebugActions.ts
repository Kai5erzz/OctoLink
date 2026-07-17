import type { Dispatch, SetStateAction } from "react";
import {
  buildOpenOcdConfig as buildOpenOcdConfigHelper,
  previewCommand as previewCommandHelper,
} from "./openocdHelpers";
import {
  getOpenOcdStatus,
  startOpenOcd as startOpenOcdApi,
  stopOpenOcd as stopOpenOcdApi,
  killAllOpenOcdProcesses,
  startGdb as startGdbApi,
  connectGdbToOpenOcd,
  getGdbStatus,
  stopGdb as stopGdbApi,
  continueTarget as continueTargetApi,
  interruptTarget as interruptTargetApi,
  resetHaltTarget as resetHaltTargetApi,
  resetRunTarget as resetRunTargetApi,
} from "./tauriApi";
import type {
  OpenOcdConfig,
  OpenOcdStatus,
  GdbStatus,
  ConnectGdbResult,
} from "../types/gdb";

export interface DeviceDebugActionsDeps {
  // OpenOCD config
  ocdExePath: string;
  ocdScriptsDir: string;
  ocdCfgFile: string;
  ocdExtraCommands: string;
  disableTelnetTcl: boolean;
  // GDB config
  elfPath: string;
  gdbExePath: string;
  // Status (read)
  ocdStatus: OpenOcdStatus;
  gdbStatus: GdbStatus;
  // Setters
  setOcdStatus: Dispatch<SetStateAction<OpenOcdStatus>>;
  setOcdLoading: Dispatch<SetStateAction<boolean>>;
  setOcdError: Dispatch<SetStateAction<string>>;
  setGdbStatus: Dispatch<SetStateAction<GdbStatus>>;
  setGdbLoading: Dispatch<SetStateAction<boolean>>;
  setGdbError: Dispatch<SetStateAction<string>>;
  setConnectLoading: Dispatch<SetStateAction<boolean>>;
  setConnectStep: Dispatch<SetStateAction<string>>;
  setConnectError: Dispatch<SetStateAction<string>>;
  setDisconnectLoading: Dispatch<SetStateAction<boolean>>;
  // Callbacks
  stopWatchPolling: () => void;
  // i18n
  language: "zh" | "en";
  t: { startingOcd: string; startingGdb: string; connectingGdb: string; connected: string };
}

export function useDeviceDebugActions(d: DeviceDebugActionsDeps) {
  function buildOpenOcdConfig(): OpenOcdConfig {
    return buildOpenOcdConfigHelper({
      mode: "custom", executablePath: d.ocdExePath, scriptsDir: d.ocdScriptsDir,
      cfgFile: d.ocdCfgFile, interfaceCfg: "", targetCfg: "",
      adapterSpeed: "", extraCommands: d.ocdExtraCommands, disableTelnetTcl: d.disableTelnetTcl,
    });
  }

  function requireCfgFile() {
    if (d.ocdCfgFile.trim()) return;
    throw new Error(d.language === "zh" ? "请先选择 OpenOCD CFG 文件。" : "Select an OpenOCD CFG file first.");
  }

  function requireElfFile() {
    if (d.elfPath.trim()) return;
    throw new Error(d.language === "zh" ? "请先选择 ELF 文件。" : "Select an ELF file first.");
  }

  function previewCommand(): string {
    return previewCommandHelper(buildOpenOcdConfig());
  }

  // ── Inner helpers (no UI state) ───────────────────────────────────────────

  async function startOpenOcdInner(): Promise<OpenOcdStatus> {
    requireCfgFile();
    return await startOpenOcdApi(buildOpenOcdConfig());
  }
  async function startGdbInner(): Promise<GdbStatus> {
    requireElfFile();
    return await startGdbApi({ elf_path: d.elfPath.trim(), gdb_path: d.gdbExePath || null });
  }
  async function connectGdbInner(): Promise<ConnectGdbResult> {
    return await connectGdbToOpenOcd();
  }
  async function waitForOpenOcdReady(maxWaitMs = 6000): Promise<OpenOcdStatus> {
    const deadline = Date.now() + maxWaitMs;
    let status = await getOpenOcdStatus();
    while (!status.gdb_server_ready && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 400));
      status = await getOpenOcdStatus();
    }
    return status;
  }

  // ── OpenOCD handlers ────────────────────────────────────────────────────

  async function startOpenOcd() {
    d.setOcdLoading(true);
    d.setOcdError("");
    try {
      const result = await startOpenOcdInner();
      d.setOcdStatus(result);
    } catch (e) { d.setOcdError(String(e)); } finally { d.setOcdLoading(false); }
  }

  async function stopOpenOcd() {
    d.setOcdLoading(true);
    d.setOcdError("");
    try {
      const result = await stopOpenOcdApi();
      d.setOcdStatus(result);
    } catch (e) { d.setOcdError(String(e)); } finally { d.setOcdLoading(false); }
  }

  async function killAllOpenOcd() {
    if (!window.confirm("Kill ALL openocd.exe processes on this computer?")) return;
    d.setOcdLoading(true);
    try {
      await killAllOpenOcdProcesses();
      const r = await getOpenOcdStatus();
      d.setOcdStatus(r);
    } catch (e) { d.setOcdError(String(e)); } finally { d.setOcdLoading(false); }
  }

  // ── Connect to Device ────────────────────────────────────────────────────

  async function connectToDevice() {
    d.setConnectLoading(true);
    d.setConnectError("");
    try {
      requireCfgFile();
      requireElfFile();
      // Step 1: OpenOCD
      d.setConnectStep(d.t.startingOcd);
      let ocd = d.ocdStatus;
      if (!ocd.running || !ocd.gdb_server_ready) {
        ocd = await startOpenOcdInner();
        d.setOcdStatus(ocd);
        ocd = await waitForOpenOcdReady();
        d.setOcdStatus(ocd);
      }
      if (!ocd.gdb_server_ready) throw new Error("OpenOCD GDB server is not ready");

      // Step 2: GDB
      d.setConnectStep(d.t.startingGdb);
      let gdb = d.gdbStatus;
      if (!gdb.running) {
        gdb = await startGdbInner();
        d.setGdbStatus(gdb);
      }

      // Step 3: Connect
      d.setConnectStep(d.t.connectingGdb);
      if (!gdb.connected_to_target) {
        const result = await connectGdbInner();
        d.setGdbStatus(result.status);
        if (!result.success) throw new Error(result.message);
      }

      d.setConnectStep(d.t.connected);
    } catch (e) {
      d.setConnectError(String(e));
    } finally {
      d.setConnectLoading(false);
    }
  }

  // ── Disconnect ───────────────────────────────────────────────────────────

  async function disconnectDevice() {
    d.setDisconnectLoading(true);
    d.setConnectError("");
    d.setConnectStep("");
    d.stopWatchPolling();
    try { await stopGdbApi(); } catch { /* ignore */ }
    try { await stopOpenOcd(); } catch { /* ignore */ }
    d.setGdbStatus({ running: false, pid: null, elf_path: null, connected_to_target: false, target_state: "unknown", last_stop_reason: null, last_exit_code: null, message: "GDB is not running" });
    d.setOcdStatus((prev) => ({ ...prev, running: false, gdb_server_ready: false, target_ready: false }));
    d.setDisconnectLoading(false);
  }

  // ── GDB handlers ────────────────────────────────────────────────────────

  async function startGdb() {
    d.setGdbLoading(true);
    d.setGdbError("");
    try {
      const result = await startGdbInner();
      d.setGdbStatus(result);
    } catch (e) { d.setGdbError(String(e)); } finally { d.setGdbLoading(false); }
  }

  async function stopGdb() {
    d.setGdbLoading(true);
    d.setGdbError("");
    try {
      const result = await stopGdbApi();
      d.setGdbStatus(result);
    } catch (e) { d.setGdbError(String(e)); } finally { d.setGdbLoading(false); }
  }

  async function connectToOpenOcd() {
    d.setGdbError("");
    if (!d.ocdStatus.gdb_server_ready) {
      if (!window.confirm("OpenOCD has not reported GDB server ready. Continue?")) return;
    }
    try {
      const result = await connectGdbInner();
      d.setGdbStatus(result.status);
      if (!result.success) d.setGdbError(result.message);
    } catch (e) {
      d.setGdbStatus((prev) => ({ ...prev, connected_to_target: false }));
      d.setGdbError(String(e));
    }
  }

  async function refreshGdbStatus() {
    try { d.setGdbStatus(await getGdbStatus()); } catch (e) { d.setGdbError(String(e)); }
  }

  // ── Target controls ─────────────────────────────────────────────────────

  async function continueTarget() {
    d.setGdbError("");
    try { await continueTargetApi(); d.setGdbStatus((p) => ({ ...p, target_state: "running" })); }
    catch (e) { d.setGdbError(String(e)); }
  }

  async function interruptTarget() {
    d.setGdbError("");
    try { await interruptTargetApi(); refreshGdbStatus(); }
    catch (e) { d.setGdbError(String(e)); }
  }

  async function resetHaltTarget() {
    d.setGdbError("");
    try { await resetHaltTargetApi(); d.setGdbStatus((p) => ({ ...p, target_state: "stopped" })); }
    catch (e) { d.setGdbError(String(e)); }
  }

  async function resetRunTarget() {
    d.setGdbError("");
    try { await resetRunTargetApi(); d.setGdbStatus((p) => ({ ...p, target_state: "running" })); }
    catch (e) { d.setGdbError(String(e)); }
  }

  return {
    buildOpenOcdConfig,
    previewCommand,
    startOpenOcd,
    stopOpenOcd,
    killAllOpenOcd,
    connectToDevice,
    disconnectDevice,
    startGdb,
    stopGdb,
    connectToOpenOcd,
    refreshGdbStatus,
    continueTarget,
    interruptTarget,
    resetHaltTarget,
    resetRunTarget,
  };
}
