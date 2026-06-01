import { useState, useEffect } from "react";
import type { BackendStatus, ToolStatus, EvaluateExpressionResult, ReadMemoryBytesResult, OpenOcdMonitorResult } from "../types/gdb";
import type { SettingsTab } from "../components/settings/SettingsModal";
import {
  getBackendStatus, checkToolchain as checkToolchainApi,
  evaluateExpression, readMemoryU32, readMemoryBytes,
  monitorMdw, sendGdbMiCommand,
} from "./tauriApi";

/**
 * Settings modal + DevTools modal state and handlers.
 * Safe extraction: self-contained async handlers, no refs or effects
 * beyond the two Escape-key listeners.  Only external coupling is
 * `onGdbError` (setGdbError from App) for `sendCustomMiCommand`.
 */
export function useDevTools(onGdbError: (msg: string) => void) {
  // ── Settings modal ───────────────────────────────────────────────────────
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSettingsOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settingsOpen]);

  // ── Developer Tools modal ────────────────────────────────────────────────
  const [devToolsOpen, setDevToolsOpen] = useState(false);
  useEffect(() => {
    if (!devToolsOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDevToolsOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [devToolsOpen]);

  // ── DevTools state ──────────────────────────────────────────────────────
  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [miCommand, setMiCommand] = useState('-interpreter-exec console "info registers"');
  const [expression, setExpression] = useState("uwTick");
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalResult, setEvalResult] = useState<EvaluateExpressionResult | null>(null);
  const [memBytesResult, setMemBytesResult] = useState<ReadMemoryBytesResult | null>(null);
  const [monitorResult, setMonitorResult] = useState<OpenOcdMonitorResult | null>(null);
  const [evalError, setEvalError] = useState("");

  // ── DevTools handlers ───────────────────────────────────────────────────
  async function checkStatus() {
    try { setStatus(await getBackendStatus()); } catch { setStatus(null); }
  }

  async function checkToolchain() {
    try { setTools(await checkToolchainApi()); } catch { setTools([]); }
  }

  async function evaluateExpr() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null);
    try {
      setEvalResult(await evaluateExpression({
        expression, timeout_ms: 2000,
      }));
    } catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function readCpuid() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null); setMemBytesResult(null); setMonitorResult(null);
    try { setEvalResult(await readMemoryU32("0xE000ED00")); }
    catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function readCpuidByBytes() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null); setMemBytesResult(null); setMonitorResult(null);
    try { setMemBytesResult(await readMemoryBytes("0xE000ED00", 4)); }
    catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function readCpuidByMdw() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null); setMemBytesResult(null); setMonitorResult(null);
    try { setMonitorResult(await monitorMdw("0xE000ED00", 1)); }
    catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function sendCustomMiCommand() {
    onGdbError("");
    try { await sendGdbMiCommand(miCommand); }
    catch (e) { onGdbError(String(e)); }
  }

  return {
    // Settings modal
    settingsOpen, setSettingsOpen,
    settingsTab, setSettingsTab,
    // DevTools modal
    devToolsOpen, setDevToolsOpen,
    // DevTools state
    status, setStatus,
    tools, setTools,
    miCommand, setMiCommand,
    expression, setExpression,
    evalLoading, evalResult, memBytesResult, monitorResult, evalError,
    // DevTools handlers
    checkStatus, checkToolchain, evaluateExpr,
    readCpuid, readCpuidByBytes, readCpuidByMdw,
    sendCustomMiCommand,
  };
}
