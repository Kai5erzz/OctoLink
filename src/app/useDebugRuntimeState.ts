import { useState, useEffect, useRef } from "react";
import { DEFAULT_ELF_PATH } from "./constants";
import type { OpenOcdStatus, GdbStatus } from "../types/gdb";

const DEFAULT_OCD_STATUS: OpenOcdStatus = {
  running: false, pid: null,
  gdb_port_occupied: false, telnet_port_occupied: false, tcl_port_occupied: false,
  gdb_server_ready: false, telnet_server_ready: false, tcl_server_ready: false,
  target_ready: false, target_info: null, last_error: null, last_exit_code: null,
  message: "OpenOCD is not running",
};

const DEFAULT_GDB_STATUS: GdbStatus = {
  running: false, pid: null, elf_path: null,
  connected_to_target: false, target_state: "unknown",
  last_stop_reason: null, last_exit_code: null,
  message: "GDB is not running",
};

export function useDebugRuntimeState() {
  // ── Connect state ──────────────────────────────────────────────────────
  const [connectLoading, setConnectLoading] = useState(false);
  const [connectStep, setConnectStep] = useState("");
  const [connectError, setConnectError] = useState("");
  const [disconnectLoading, setDisconnectLoading] = useState(false);
  const elfPathRef = useRef("");

  // ── OpenOCD state ─────────────────────────────────────────────────────
  const [ocdStatus, setOcdStatus] = useState<OpenOcdStatus>(DEFAULT_OCD_STATUS);
  const [ocdLoading, setOcdLoading] = useState(false);
  const [ocdError, setOcdError] = useState("");
  const [ocdLogs, setOcdLogs] = useState<string[]>([]);
  const ocdLogEndRef = useRef<HTMLDivElement>(null);

  // ── GDB state ─────────────────────────────────────────────────────────
  const [elfPath, setElfPath] = useState(() => {
    return localStorage.getItem("octolink.elfPath") ?? DEFAULT_ELF_PATH;
  });
  useEffect(() => { elfPathRef.current = elfPath; }, [elfPath]);

  const [gdbStatus, setGdbStatus] = useState<GdbStatus>(DEFAULT_GDB_STATUS);
  const [gdbLoading, setGdbLoading] = useState(false);
  const [gdbError, setGdbError] = useState("");
  const [gdbLogs, setGdbLogs] = useState<string[]>([]);
  const gdbLogEndRef = useRef<HTMLDivElement>(null);

  // ── Watch poll tuning ─────────────────────────────────────────────────
  const [runBeforeHaltMs, setRunBeforeHaltMs] = useState(100);
  const [skippedPolls, setSkippedPolls] = useState(0);

  return {
    connectLoading, setConnectLoading,
    connectStep, setConnectStep,
    connectError, setConnectError,
    disconnectLoading, setDisconnectLoading,
    elfPathRef,
    ocdStatus, setOcdStatus,
    ocdLoading, setOcdLoading,
    ocdError, setOcdError,
    ocdLogs, setOcdLogs,
    ocdLogEndRef,
    elfPath, setElfPath,
    gdbStatus, setGdbStatus,
    gdbLoading, setGdbLoading,
    gdbError, setGdbError,
    gdbLogs, setGdbLogs,
    gdbLogEndRef,
    runBeforeHaltMs, setRunBeforeHaltMs,
    skippedPolls, setSkippedPolls,
  };
}
