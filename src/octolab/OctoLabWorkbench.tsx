import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  getOctoLabEngineStatus,
  listOctoLabRuns,
  runOctoLabDemo,
  runOctoLabSerialImport,
} from "./api";
import type { OctoLabEngineStatus, OctoLabPhase, OctoLabRunReport } from "./types";
import {
  abortSerialExperiment,
  armSerialExperiment,
  finishSerialExperiment,
  getSerialExperimentStatus,
  listSerialExperiments,
  safeListen,
  startSerialExperiment,
  virtualMcuGenerateRunBundles, virtualMcuStart, virtualMcuStatus, virtualMcuStop,
  type VirtualMcuRunBundles, type VirtualMcuStatus,
} from "../app/tauriApi";
import type {
  SerialExperimentListItem,
  SerialExperimentRole,
  SerialExperimentStatus,
  SerialStatus,
  StreamSamplePoint,
  StreamVariable,
} from "../types/serial";
import "./octolab.css";

const OctoLabPhysicsExperience = lazy(() => import("./OctoLabPhysicsExperience"));

interface OctoLabWorkbenchProps {
  language: "zh" | "en";
  workspacePath?: string | null;
  serialStatus?: SerialStatus;
  streamVariables?: Record<string, StreamVariable>;
  streamHistory?: Record<string, StreamSamplePoint[]>;
  streamDataVersion?: number;
  onPrepareSerialDecoder?: () => void;
}

type UnknownRecord = Record<string, unknown>;

const PHASES: Array<{ id: OctoLabPhase; zh: string; en: string }> = [
  { id: "simulation", zh: "辨识数据", en: "Identification data" },
  { id: "identification", zh: "辨识", en: "Identification" },
  { id: "validation", zh: "独立验证", en: "Independent validation" },
];

type SerialWorkflowStage = "idle" | "decoder" | "stream" | "bundle" | "analysis" | "complete";

const SERIAL_PHASES: Array<{ id: SerialWorkflowStage; zh: string; en: string }> = [
  { id: "stream", zh: "串口采集", en: "Serial capture" },
  { id: "bundle", zh: "校验固化", en: "Verified bundle" },
  { id: "analysis", zh: "系统辨识", en: "Identification" },
  { id: "complete", zh: "模型验证", en: "Model validation" },
];

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as UnknownRecord
    : null;
}

function readPath(source: unknown, path: string): unknown {
  let cursor: unknown = source;
  for (const key of path.split(".")) {
    const record = asRecord(cursor);
    if (!record || !(key in record)) return undefined;
    cursor = record[key];
  }
  return cursor;
}

function readAny(source: unknown, paths: string[]): unknown {
  for (const path of paths) {
    const value = readPath(source, path);
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function textValue(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "-";
}

function numericValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function formatNumber(value: unknown, digits = 4): string {
  const number = numericValue(value);
  if (number === null) return "-";
  if (number !== 0 && (Math.abs(number) >= 10000 || Math.abs(number) < 0.001)) {
    return number.toExponential(3);
  }
  return number.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function formatPercent(value: unknown): string {
  const number = numericValue(value);
  return number === null ? "-" : `${(number * 100).toFixed(1)}%`;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatRunDate(value: number): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString();
}

function physicalRunEligible(run: SerialExperimentListItem): boolean {
  return run.status === "finished"
    && run.receivedBytes > 0
    && run.mcuTimestampCount >= 100
    && run.mcuSequenceCount === run.mcuTimestampCount
    && run.droppedSequenceCount === 0
    && run.outOfOrderSequenceCount === 0
    && run.hardwareClosedLoopTested === false;
}

function physicalRunIssue(run: SerialExperimentListItem, zh: boolean): string {
  if (run.status === "aborted") return zh ? "已中止" : "Aborted";
  if (run.mcuTimestampCount === 0 || run.mcuSequenceCount === 0) return zh ? "缺少 MCU 时钟" : "MCU timing missing";
  if (run.mcuTimestampCount < 100) return zh ? "样本不足" : "Too few samples";
  if (run.mcuTimestampCount !== run.mcuSequenceCount) return zh ? "元数据未对齐" : "Metadata mismatch";
  if (run.droppedSequenceCount > 0 || run.outOfOrderSequenceCount > 0) return zh ? "序列异常" : "Sequence issue";
  if (run.receivedBytes === 0) return zh ? "无数据" : "No data";
  return zh ? "完整" : "Verified";
}

function reportPassed(report: OctoLabRunReport | null): boolean | null {
  if (!report) return null;
  const value = readAny(report, ["passed", "validation.passed", "success"]);
  return typeof value === "boolean" ? value : null;
}

function reportId(report: OctoLabRunReport): string {
  return textValue(readAny(report, ["runId", "run_id", "id"]));
}

function reportTime(report: OctoLabRunReport): string {
  const raw = readAny(report, ["createdAt", "created_at", "timestamp"]);
  if (typeof raw === "string") {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed.toLocaleString();
  }
  const id = reportId(report);
  return id === "-" ? "" : id;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try { return JSON.stringify(error); } catch { return String(error); }
}

function FitCard({ title, value }: { title: string; value: unknown }) {
  return (
    <div className="octolab-fit-card">
      <span>{title}</span>
      <strong>{formatPercent(value)}</strong>
    </div>
  );
}

export function OctoLabWorkbench({ language, workspacePath, serialStatus, streamVariables = {}, streamHistory = {}, streamDataVersion = 0, onPrepareSerialDecoder }: OctoLabWorkbenchProps) {
  const zh = language === "zh";
  const [engineStatus, setEngineStatus] = useState<OctoLabEngineStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [history, setHistory] = useState<OctoLabRunReport[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [selectedReport, setSelectedReport] = useState<OctoLabRunReport | null>(null);
  const [seed, setSeed] = useState("20260802");
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState("");
  const [virtualMcu, setVirtualMcu] = useState<VirtualMcuStatus | null>(null);
  const [virtualBusy, setVirtualBusy] = useState(false);
  const [virtualError, setVirtualError] = useState("");
  const [bundles, setBundles] = useState<VirtualMcuRunBundles | null>(null);
  const [serialStage, setSerialStage] = useState<SerialWorkflowStage>("idle");
  const [sourceMode, setSourceMode] = useState<"virtual" | "physical">("physical");
  const [physicalExperiment, setPhysicalExperiment] = useState<SerialExperimentStatus | null>(null);
  const [physicalBusy, setPhysicalBusy] = useState(false);
  const [physicalError, setPhysicalError] = useState("");
  const [experimentName, setExperimentName] = useState("");
  const [experimentRole, setExperimentRole] = useState<SerialExperimentRole>("identification-training");
  const [physicalRuns, setPhysicalRuns] = useState<SerialExperimentListItem[]>([]);
  const [physicalRunsBusy, setPhysicalRunsBusy] = useState(false);
  const [physicalRunsError, setPhysicalRunsError] = useState("");
  const [selectedTrainingRunId, setSelectedTrainingRunId] = useState("");
  const [selectedValidationRunId, setSelectedValidationRunId] = useState("");
  const [sidePanelHost, setSidePanelHost] = useState<HTMLElement | null>(null);
  const [safetyAcknowledged, setSafetyAcknowledged] = useState(false);
  const [disconnectAcknowledged, setDisconnectAcknowledged] = useState(false);
  const [workspaceMode, setWorkspaceMode] = useState<"physics" | "evidence">("physics");

  const requestWorkspacePath = workspacePath?.trim() || undefined;
  const parsedSeed = seed.trim() === "" ? Number.NaN : Number(seed);
  const seedValid = Number.isSafeInteger(parsedSeed) && parsedSeed >= 0 && parsedSeed <= 4_294_967_295;

  useEffect(() => {
    const host = document.getElementById("octolab-control-sidebar-host");
    setSidePanelHost(host);
    return () => setSidePanelHost(null);
  }, []);

  const refresh = useCallback(async () => {
    setStatusError("");
    setHistoryError("");
    if (!("__TAURI_INTERNALS__" in window)) {
      setEngineStatus({
        available: false,
        enginePath: null,
        pythonCommand: null,
        pythonVersion: null,
        diagnostics: [zh
          ? "当前是浏览器预览环境。请从 OctoLink 桌面应用打开 Control Lab。"
          : "This is a browser preview. Open Control Lab from the OctoLink desktop app."],
      });
      setHistory([]);
      setSelectedReport(null);
      return;
    }
    const [statusResult, runsResult] = await Promise.allSettled([
      getOctoLabEngineStatus(),
      listOctoLabRuns({ workspacePath: requestWorkspacePath }),
    ]);
    if (statusResult.status === "fulfilled") setEngineStatus(statusResult.value);
    else {
      setEngineStatus(null);
      setStatusError(errorMessage(statusResult.reason));
    }
    if (runsResult.status === "fulfilled") {
      const runs = Array.isArray(runsResult.value) ? runsResult.value : [];
      setHistory(runs);
      setSelectedReport(runs[0] ?? null);
    } else {
      setHistoryError(errorMessage(runsResult.reason));
    }
  }, [requestWorkspacePath, zh]);

  useEffect(() => { void refresh(); }, [refresh]);

  const refreshVirtualMcu = useCallback(async () => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    try {
      setVirtualMcu(await virtualMcuStatus());
      setVirtualError("");
    } catch (error) {
      setVirtualError(errorMessage(error));
    }
  }, []);

  useEffect(() => { void refreshVirtualMcu(); }, [refreshVirtualMcu]);

  const refreshPhysicalExperiment = useCallback(async () => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    try {
      setPhysicalExperiment(await getSerialExperimentStatus());
      setPhysicalError("");
    } catch (error) {
      setPhysicalError(errorMessage(error));
    }
  }, []);

  useEffect(() => {
    void refreshPhysicalExperiment();
    let unlisten = () => {};
    void safeListen<SerialExperimentStatus>("serial-experiment-status-updated", ({ payload }) => {
      setPhysicalExperiment(payload);
      setPhysicalError(payload.lastError || "");
    }).then((dispose) => { unlisten = dispose; });
    return () => unlisten();
  }, [refreshPhysicalExperiment]);

  useEffect(() => {
    if (physicalExperiment?.phase !== "capturing") return;
    const timer = window.setInterval(() => void refreshPhysicalExperiment(), 750);
    return () => window.clearInterval(timer);
  }, [physicalExperiment?.phase, refreshPhysicalExperiment]);

  useEffect(() => {
    if (physicalExperiment?.experimentRole && (physicalExperiment.phase === "armed" || physicalExperiment.phase === "capturing")) {
      setExperimentRole(physicalExperiment.experimentRole);
    }
  }, [physicalExperiment?.experimentRole, physicalExperiment?.phase]);

  const refreshPhysicalRuns = useCallback(async () => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    setPhysicalRunsBusy(true);
    setPhysicalRunsError("");
    try {
      const runs = await listSerialExperiments({ workspacePath: requestWorkspacePath });
      const safeRuns = Array.isArray(runs) ? runs : [];
      setPhysicalRuns(safeRuns);
      const firstTraining = safeRuns.find((run) => run.experimentRole === "training" && physicalRunEligible(run));
      const firstValidation = safeRuns.find((run) => run.experimentRole === "validation" && physicalRunEligible(run));
      setSelectedTrainingRunId((current) => safeRuns.some((run) => run.runId === current && run.experimentRole === "training" && physicalRunEligible(run))
        ? current
        : firstTraining?.runId ?? "");
      setSelectedValidationRunId((current) => safeRuns.some((run) => run.runId === current && run.experimentRole === "validation" && physicalRunEligible(run))
        ? current
        : firstValidation?.runId ?? "");
    } catch (error) {
      setPhysicalRunsError(errorMessage(error));
    } finally {
      setPhysicalRunsBusy(false);
    }
  }, [requestWorkspacePath]);

  useEffect(() => { void refreshPhysicalRuns(); }, [refreshPhysicalRuns]);

  useEffect(() => {
    if (physicalExperiment?.phase === "finished" || physicalExperiment?.phase === "aborted") {
      void refreshPhysicalRuns();
    }
  }, [physicalExperiment?.finishedAtMs, physicalExperiment?.phase, refreshPhysicalRuns]);

  const toggleVirtualMcu = async () => {
    if (virtualBusy) return;
    setVirtualBusy(true);
    setVirtualError("");
    try {
      if (!virtualMcu?.running) onPrepareSerialDecoder?.();
      setVirtualMcu(virtualMcu?.running
        ? await virtualMcuStop()
        : await virtualMcuStart({ seed: seedValid ? parsedSeed : undefined, samplePeriodMs: 20 }));
    } catch (error) {
      setVirtualError(errorMessage(error));
    } finally {
      setVirtualBusy(false);
    }
  };

  const runVirtualSerialValidation = async () => {
    if (running || virtualBusy || !engineStatus?.available || !seedValid) return;
    let sourceStarted = false;
    setRunning(true);
    setVirtualBusy(true);
    setVirtualError("");
    setRunError("");
    setBundles(null);
    try {
      setSerialStage("decoder");
      onPrepareSerialDecoder?.();

      setSerialStage("stream");
      setVirtualMcu(await virtualMcuStart({ seed: parsedSeed, samplePeriodMs: 20 }));
      sourceStarted = true;
      await new Promise((resolve) => window.setTimeout(resolve, 160));
      const liveStatus = await virtualMcuStatus();
      setVirtualMcu(liveStatus);
      if ((liveStatus.emittedSamples ?? 0) < 1) {
        throw new Error(zh ? "虚拟串口没有产生数据帧。" : "The virtual serial source emitted no frames.");
      }

      setSerialStage("bundle");
      const result = await virtualMcuGenerateRunBundles({
        workspacePath: requestWorkspacePath,
        seed: parsedSeed,
        trainingDurationMs: 30_000,
        validationDurationMs: 15_000,
        samplePeriodMs: 20,
      });
      setBundles(result);

      setSerialStage("analysis");
      const report = await runOctoLabSerialImport({
        workspacePath: requestWorkspacePath,
        trainingBundleDir: result.trainingBundleDir,
        validationBundleDir: result.validationBundleDir,
        seed: parsedSeed,
      });
      setSelectedReport(report);
      const runs = await listOctoLabRuns({ workspacePath: requestWorkspacePath }).catch(() => null);
      setHistory(Array.isArray(runs) ? runs : (current) => [report, ...current]);
      setSerialStage("complete");
    } catch (error) {
      setRunError(errorMessage(error));
      setSerialStage("idle");
    } finally {
      if (sourceStarted) {
        try {
          setVirtualMcu(await virtualMcuStop());
        } catch (error) {
          setVirtualError(errorMessage(error));
        }
      }
      setRunning(false);
      setVirtualBusy(false);
    }
  };

  const runDemo = async () => {
    if (running || virtualBusy || !engineStatus?.available || !seedValid) return;
    setSerialStage("idle");
    setRunning(true);
    setRunError("");
    try {
      const report = await runOctoLabDemo({
        workspacePath: requestWorkspacePath,
        seed: parsedSeed,
      });
      setSelectedReport(report);
      const runs = await listOctoLabRuns({ workspacePath: requestWorkspacePath }).catch(() => null);
      setHistory(Array.isArray(runs) ? runs : (current) => [report, ...current]);
    } catch (error) {
      setRunError(errorMessage(error));
    } finally {
      setRunning(false);
    }
  };

  const runPhysicalAction = async (action: () => Promise<SerialExperimentStatus>) => {
    if (physicalBusy) return;
    setPhysicalBusy(true);
    setPhysicalError("");
    try {
      setPhysicalExperiment(await action());
    } catch (error) {
      setPhysicalError(errorMessage(error));
    } finally {
      setPhysicalBusy(false);
    }
  };

  const armPhysicalExperiment = () => {
    const portName = serialStatus?.portName?.trim();
    if (!portName) {
      setPhysicalError(zh ? "请先在串口页打开一个物理串口。" : "Open a physical serial port first.");
      return;
    }
    void runPhysicalAction(() => armSerialExperiment({
      workspacePath: requestWorkspacePath,
      portName,
      experimentName: experimentName.trim() || undefined,
      experimentRole,
      safetyAcknowledged,
      pcDisconnectNotSafetyAcknowledged: disconnectAcknowledged,
    }));
  };

  const startPhysicalExperiment = () => {
    void runPhysicalAction(() => startSerialExperiment({
      confirmed: true,
      pcDisconnectNotSafetyAcknowledged: disconnectAcknowledged,
    }));
  };

  const finishPhysicalExperiment = () => {
    void runPhysicalAction(() => finishSerialExperiment());
  };

  const abortPhysicalExperiment = () => {
    void runPhysicalAction(() => abortSerialExperiment("Operator aborted capture from Control Lab"));
  };

  const runPhysicalIdentification = async () => {
    if (running || physicalBusy || !engineStatus?.available) return;
    const training = physicalRuns.find((run) => run.runId === selectedTrainingRunId);
    const validation = physicalRuns.find((run) => run.runId === selectedValidationRunId);
    if (!training || !validation || !physicalRunEligible(training) || !physicalRunEligible(validation)) {
      setPhysicalRunsError(zh ? "请选择一组完整、无丢包的训练 Run 和独立验证 Run。" : "Select one complete, loss-free training Run and validation Run.");
      return;
    }
    setRunning(true);
    setRunError("");
    setPhysicalRunsError("");
    setSerialStage("analysis");
    try {
      const report = await runOctoLabSerialImport({
        workspacePath: requestWorkspacePath,
        trainingBundleDir: training.runDir,
        validationBundleDir: validation.runDir,
        seed: seedValid ? parsedSeed : 20_260_802,
      });
      setSelectedReport(report);
      const runs = await listOctoLabRuns({ workspacePath: requestWorkspacePath }).catch(() => null);
      setHistory(Array.isArray(runs) ? runs : (current) => [report, ...current]);
      setSerialStage("complete");
    } catch (error) {
      setRunError(errorMessage(error));
      setSerialStage("bundle");
    } finally {
      setRunning(false);
    }
  };

  const truthRows = [
    {
      label: zh ? "静态增益 K" : "Plant gain K",
      truth: readAny(selectedReport, ["truth.gain", "truth.k"]),
      estimate: readAny(selectedReport, ["identification.gain", "identification.k"]),
    },
    {
      label: zh ? "时间常数 τ (s)" : "Time constant τ (s)",
      truth: readAny(selectedReport, ["truth.tauSeconds", "truth.tau_seconds", "truth.tau"]),
      estimate: readAny(selectedReport, ["identification.tauSeconds", "identification.tau_seconds", "identification.tau"]),
    },
    {
      label: zh ? "纯延迟 L (s)" : "Dead time L (s)",
      truth: readAny(selectedReport, ["truth.delaySeconds", "truth.delay_seconds", "truth.delay"]),
      estimate: readAny(selectedReport, ["identification.delaySeconds", "identification.delay_seconds", "identification.delay"]),
    },
  ];

  const artifacts = asRecord(readPath(selectedReport, "artifacts"));
  const passed = reportPassed(selectedReport);
  const validationNrmse = readAny(selectedReport, ["identification.validation.nrmse", "validation.openLoop.validation.nrmse", "validation.open_loop.validation.nrmse"]);
  const serialImport = asRecord(readPath(selectedReport, "import"));
  const importSource = typeof serialImport?.source === "string" ? serialImport.source : "";
  const isSerialReport = ["serial-run-bundle-v1", "physical-serial-experiment-v1", "mixed-serial-source-v1"].includes(importSource);
  const serialStageIndex = SERIAL_PHASES.findIndex((phase) => phase.id === serialStage);
  const serialReportComplete = Boolean(selectedReport && isSerialReport && passed === true);
  const physicalPhase = physicalExperiment?.phase ?? "idle";
  const physicalPortOpen = Boolean(serialStatus?.open && serialStatus.portName && !serialStatus.portName.startsWith("virtual://"));
  const physicalCanArm = physicalPortOpen && safetyAcknowledged && disconnectAcknowledged;
  const trainingRuns = physicalRuns.filter((run) => run.experimentRole === "training");
  const validationRuns = physicalRuns.filter((run) => run.experimentRole === "validation");
  const selectedTrainingRun = trainingRuns.find((run) => run.runId === selectedTrainingRunId);
  const selectedValidationRun = validationRuns.find((run) => run.runId === selectedValidationRunId);
  const physicalPairReady = Boolean(
    selectedTrainingRun && selectedValidationRun
    && physicalRunEligible(selectedTrainingRun)
    && physicalRunEligible(selectedValidationRun),
  );

  const workflowStepClass = (index: number) => {
    if (sourceMode === "physical") {
      if (serialReportComplete || serialStage === "complete") return "complete";
      if (serialStage === "analysis") return index < 2 ? "complete" : index === 2 ? "active" : "";
      if (physicalPhase === "capturing") return index === 0 ? "active" : "";
      if (physicalPairReady) return index < 2 ? "complete" : index === 2 ? "ready" : "";
      if (physicalPhase === "finished") return index === 0 ? "complete" : index === 1 ? "ready" : "";
      return index === 0 ? "ready" : "";
    }
    if (serialReportComplete || serialStage === "complete") return "complete";
    if (serialStage === "idle") return index === 0 ? "ready" : "";
    if (serialStage === "decoder") return index === 0 ? "active" : "";
    if (serialStageIndex > index) return "complete";
    if (serialStageIndex === index) return "active";
    return "";
  };

  const renderPhysicalRunColumn = (
    role: "training" | "validation",
    runs: SerialExperimentListItem[],
    selectedId: string,
    select: (runId: string) => void,
  ) => (
    <div className="octolab-run-column">
      <div className="octolab-run-column-heading">
        <div>
          <span>{role === "training" ? "01" : "02"}</span>
          <div>
            <strong>{role === "training" ? (zh ? "辨识训练" : "Identification training") : (zh ? "独立验证" : "Independent validation")}</strong>
            <small>{role === "training" ? (zh ? "用于拟合模型参数" : "Used to fit model parameters") : (zh ? "只用于检验泛化误差" : "Reserved for generalization checks")}</small>
          </div>
        </div>
        <b>{runs.filter(physicalRunEligible).length} {zh ? "可用" : "ready"}</b>
      </div>
      <div className="octolab-run-list" role="radiogroup" aria-label={role === "training" ? (zh ? "选择训练 Run" : "Select training Run") : (zh ? "选择验证 Run" : "Select validation Run")}>
        {runs.length === 0 && <div className="octolab-run-list-empty">
          <span>＋</span>
          <p>{role === "training"
            ? (zh ? "先采集一段含充分激励的训练数据。" : "Capture an adequately excited training run first.")
            : (zh ? "再采集一段不同激励的独立验证数据。" : "Then capture a separate validation run with different excitation.")}</p>
        </div>}
        {runs.map((run) => {
          const eligible = physicalRunEligible(run);
          const issue = physicalRunIssue(run, zh);
          return <button
            key={run.runId}
            type="button"
            role="radio"
            aria-checked={selectedId === run.runId}
            className={`octolab-run-item ${selectedId === run.runId ? "selected" : ""} ${eligible ? "eligible" : "ineligible"}`}
            disabled={!eligible}
            onClick={() => select(run.runId)}
          >
            <span className="octolab-run-radio" aria-hidden="true" />
            <span className="octolab-run-copy">
              <strong>{run.experimentName?.trim() || run.runId}</strong>
              <small>{formatRunDate(run.finishedAtMs)} · {run.portName} · {run.mcuSequenceCount} samples · {formatBytes(run.receivedBytes)}</small>
            </span>
            <span className={`octolab-run-integrity ${eligible ? "verified" : "warning"}`}>{eligible ? "✓ " : "! "}{issue}</span>
          </button>;
        })}
      </div>
    </div>
  );

  if (workspaceMode === "physics") {
    return <Suspense fallback={<section className="octolab-workbench" aria-busy="true" />}>
      <OctoLabPhysicsExperience
        language={language}
        sidePanelHost={sidePanelHost}
        serialOpen={Boolean(serialStatus?.open)}
        streamVariables={streamVariables}
        streamHistory={streamHistory}
        streamDataVersion={streamDataVersion}
        reports={history}
        selectedReport={selectedReport}
        storageScope={workspacePath}
        identification={{
          engineReady: Boolean(engineStatus?.available),
          trainingRuns: trainingRuns.filter(physicalRunEligible).map((run) => ({
            id: run.runId,
            label: run.experimentName?.trim() || run.runId,
            detail: `${formatRunDate(run.finishedAtMs)} · ${run.mcuSequenceCount} samples`,
          })),
          validationRuns: validationRuns.filter(physicalRunEligible).map((run) => ({
            id: run.runId,
            label: run.experimentName?.trim() || run.runId,
            detail: `${formatRunDate(run.finishedAtMs)} · ${run.mcuSequenceCount} samples`,
          })),
          selectedTrainingId: selectedTrainingRunId,
          selectedValidationId: selectedValidationRunId,
          ready: physicalPairReady,
          running: running && serialStage === "analysis",
          demoRunning: running || virtualBusy,
          error: physicalRunsError || runError,
          onSelectTraining: setSelectedTrainingRunId,
          onSelectValidation: setSelectedValidationRunId,
          onRun: () => void runPhysicalIdentification(),
          onGenerateDemo: () => void runVirtualSerialValidation(),
        }}
        onSelectReport={setSelectedReport}
      />
    </Suspense>;
  }

  const controlSidebar = (
    <div className="octolab-control-sidebar">
      <button type="button" className="octolab-legacy-return" onClick={() => setWorkspaceMode("physics")}>← {zh ? "返回数据映射" : "Back to data mapping"}</button>
      <section className="octolab-side-engine-line">
        <div>
          <span className={`octolab-side-dot ${engineStatus?.available ? "ready" : "offline"}`} />
          <div><strong>{zh ? "OctoLab 引擎" : "OctoLab engine"}</strong><small>{engineStatus?.available ? (zh ? "可以运行分析" : "Ready for analysis") : (zh ? "仅可采集，暂不可分析" : "Capture only; analysis offline")}</small></div>
        </div>
        <button type="button" onClick={() => void refresh()} aria-label={zh ? "重新检测引擎" : "Check engine again"}>↻</button>
      </section>

      <section className="octolab-side-section">
        <header><span>01</span><div><strong>{zh ? "选择数据源" : "Choose source"}</strong><small>{zh ? "决定辨识数据从哪里取得" : "Choose where identification data comes from"}</small></div></header>
        <div className="octolab-side-source-tabs" role="tablist" aria-label={zh ? "辨识数据源" : "Identification source"}>
          <button type="button" role="tab" aria-selected={sourceMode === "physical"} className={sourceMode === "physical" ? "active" : ""} onClick={() => setSourceMode("physical")}><span>P</span><div><strong>{zh ? "真实串口" : "Physical serial"}</strong><small>{physicalPortOpen ? serialStatus?.portName : (zh ? "尚未连接" : "Not connected")}</small></div></button>
          <button type="button" role="tab" aria-selected={sourceMode === "virtual"} className={sourceMode === "virtual" ? "active" : ""} onClick={() => setSourceMode("virtual")}><span>V</span><div><strong>{zh ? "模拟串口" : "Simulated serial"}</strong><small>{zh ? "开发验证" : "Development check"}</small></div></button>
        </div>
      </section>

      {sourceMode === "virtual" ? <>
        <section className="octolab-side-section">
          <header><span>02</span><div><strong>{zh ? "设置仿真" : "Configure simulation"}</strong><small>{zh ? "一键生成训练与验证数据" : "Generate train and validation data"}</small></div></header>
          <label className="octolab-side-field">
            <span>{zh ? "演示数据编号" : "Demo data seed"}</span>
            <input type="number" min="0" max="4294967295" step="1" value={seed} disabled={running || virtualBusy} aria-invalid={!seedValid} onChange={(event) => setSeed(event.target.value)} />
            <small>{zh ? "相同编号会得到完全一致的结果" : "Reuse it to reproduce the same result"}</small>
          </label>
          <div className="octolab-side-facts"><span>20 ms</span><span>30 s TRAIN</span><span>15 s CHECK</span></div>
          {!seedValid && <p className="octolab-side-error">{zh ? "请输入 0 到 4294967295 的整数。" : "Enter an integer from 0 to 4294967295."}</p>}
        </section>

        <section className="octolab-side-action-section">
          <button type="button" className="octolab-side-primary" disabled={virtualBusy || running || !engineStatus?.available || !seedValid} onClick={() => void runVirtualSerialValidation()}>
            <span>▶</span>{running && serialStage !== "idle" ? (zh ? "正在生成并辨识…" : "Generating and identifying…") : (zh ? "生成演示辨识数据" : "Generate identification demo")}
          </button>
          <button type="button" className="octolab-side-secondary" disabled={virtualBusy || running} onClick={() => void toggleVirtualMcu()}>{virtualMcu?.running ? (zh ? "停止测试数据源" : "Stop test source") : (zh ? "仅测试数据源" : "Test source only")}</button>
          {serialStage !== "idle" && <div className="octolab-side-progress"><i /><span>{zh ? SERIAL_PHASES[Math.max(0, serialStageIndex)]?.zh : SERIAL_PHASES[Math.max(0, serialStageIndex)]?.en}</span></div>}
          {virtualError && <p className="octolab-side-error">{virtualError}</p>}
          {bundles && <p className="octolab-side-note">✓ {zh ? `${bundles.trainingSamples} 训练点 · ${bundles.validationSamples} 验证点` : `${bundles.trainingSamples} training · ${bundles.validationSamples} validation`}</p>}
        </section>

        <details className="octolab-side-advanced">
          <summary>{zh ? "开发诊断：演示辨识数据" : "Development diagnostics: demo identification data"}</summary>
          <div><button type="button" className="octolab-side-secondary" disabled={running || virtualBusy || !engineStatus?.available || !seedValid} onClick={() => void runDemo()}>{running && serialStage === "idle" ? (zh ? "正在运行…" : "Running…") : (zh ? "生成演示辨识数据" : "Generate demo identification data")}</button><small>{engineStatus?.pythonVersion || engineStatus?.pythonCommand || "Python -"}</small></div>
        </details>
      </> : <>
        <section className="octolab-side-section">
          <header><span>02</span><div><strong>{zh ? "定义本次采集" : "Define capture"}</strong><small>{zh ? "训练与验证必须分开" : "Training and validation stay separate"}</small></div></header>
          <div className={`octolab-side-port ${physicalPortOpen ? "ready" : "offline"}`}><span /><div><strong>{physicalPortOpen ? serialStatus?.portName : (zh ? "未连接物理串口" : "Physical port not connected")}</strong><small>{physicalPortOpen ? `${serialStatus?.baudRate || "-"} baud` : (zh ? "请先到数据流页打开端口" : "Open a port on the Stream page")}</small></div></div>
          <div className="octolab-role-switch octolab-side-role" role="radiogroup" aria-label={zh ? "选择采集用途" : "Select capture role"}>
            <button type="button" role="radio" aria-checked={experimentRole === "identification-training"} className={experimentRole === "identification-training" ? "active" : ""} disabled={physicalPhase === "armed" || physicalPhase === "capturing"} onClick={() => setExperimentRole("identification-training")}><strong>{zh ? "训练 Run" : "Training"}</strong><small>{zh ? "用于拟合" : "Fit model"}</small></button>
            <button type="button" role="radio" aria-checked={experimentRole === "independent-validation"} className={experimentRole === "independent-validation" ? "active" : ""} disabled={physicalPhase === "armed" || physicalPhase === "capturing"} onClick={() => setExperimentRole("independent-validation")}><strong>{zh ? "验证 Run" : "Validation"}</strong><small>{zh ? "只做检验" : "Holdout only"}</small></button>
          </div>
          <label className="octolab-side-field"><span>{zh ? "采集名称（可选）" : "Capture name (optional)"}</span><input type="text" maxLength={120} value={experimentName} disabled={physicalPhase === "armed" || physicalPhase === "capturing"} placeholder={zh ? "例如：速度响应 PRBS #01" : "e.g. speed response PRBS #01"} onChange={(event) => setExperimentName(event.target.value)} /></label>
        </section>

        {(physicalPhase === "idle" || physicalPhase === "finished" || physicalPhase === "aborted" || physicalPhase === "failed") && <section className="octolab-side-safety">
          <strong>{zh ? "开始前必须确认" : "Required before capture"}</strong>
          <label><input type="checkbox" checked={safetyAcknowledged} onChange={(event) => setSafetyAcknowledged(event.target.checked)} /><span>{zh ? "MCU 本地限位、急停和故障保护有效" : "MCU-side limits and emergency stop are active"}</span></label>
          <label><input type="checkbox" checked={disconnectAcknowledged} onChange={(event) => setDisconnectAcknowledged(event.target.checked)} /><span>{zh ? "断开 PC 不是安全停机" : "PC disconnect is not a safety stop"}</span></label>
        </section>}

        <section className="octolab-side-action-section">
          {(physicalPhase === "idle" || physicalPhase === "finished" || physicalPhase === "aborted" || physicalPhase === "failed") && <button type="button" className="octolab-side-primary" disabled={physicalBusy || !physicalCanArm} onClick={armPhysicalExperiment}>{zh ? "武装新的采集" : "Arm new capture"}</button>}
          {physicalPhase === "armed" && <button type="button" className="octolab-side-primary" disabled={physicalBusy || !disconnectAcknowledged} onClick={startPhysicalExperiment}>{zh ? "确认开始采集" : "Confirm start"}</button>}
          {physicalPhase === "capturing" && <button type="button" className="octolab-side-primary" disabled={physicalBusy} onClick={finishPhysicalExperiment}>{zh ? "完成并封存" : "Finish and preserve"}</button>}
          {(physicalPhase === "armed" || physicalPhase === "capturing") && <button type="button" className="octolab-side-danger" disabled={physicalBusy} onClick={abortPhysicalExperiment}>{zh ? "中止并封存" : "Abort and preserve"}</button>}
          <button type="button" className="octolab-side-secondary" disabled={physicalBusy} onClick={() => void refreshPhysicalExperiment()}>{zh ? "刷新采集状态" : "Refresh capture status"}</button>
          {physicalExperiment && physicalPhase !== "idle" && <div className="octolab-side-capture-stats"><div><span>{zh ? "数据" : "Data"}</span><strong>{formatBytes(physicalExperiment.receivedBytes)}</strong></div><div><span>{zh ? "样本时钟" : "MCU timing"}</span><strong>{physicalExperiment.mcuTimestampCount}</strong></div><div><span>{zh ? "丢包" : "Gaps"}</span><strong>{physicalExperiment.droppedSequenceCount}</strong></div><div><span>{zh ? "乱序" : "Order"}</span><strong>{physicalExperiment.outOfOrderSequenceCount}</strong></div></div>}
          {physicalError && <p className="octolab-side-error">{physicalError}</p>}
        </section>
      </>}

      <details className="octolab-side-history">
        <summary><span><strong>{zh ? "历史验证" : "Run history"}</strong><small>{history.length} {zh ? "条记录" : "runs"}</small></span><b>+</b></summary>
        <div className="octolab-side-history-body">
          <button type="button" className="octolab-side-secondary" onClick={() => void refresh()} disabled={running}>{zh ? "刷新历史" : "Refresh history"}</button>
          {historyError && <p className="octolab-side-error">{historyError}</p>}
          <div className="octolab-history-list">
            {history.map((report, index) => {
              const itemPassed = reportPassed(report);
              const selected = selectedReport === report || (selectedReport && reportId(selectedReport) !== "-" && reportId(selectedReport) === reportId(report));
              return <button type="button" className={`octolab-history-item ${selected ? "selected" : ""}`} key={`side-${reportId(report)}-${index}`} onClick={() => setSelectedReport(report)}><span className={`octolab-history-dot ${itemPassed === true ? "pass" : itemPassed === false ? "fail" : "unknown"}`} /><span><strong>{reportId(report)}</strong><small>{reportTime(report)}</small></span><em>{textValue(readPath(report, "seed"))}</em></button>;
            })}
            {history.length === 0 && <div className="octolab-history-empty">{zh ? "还没有验证记录。" : "No validation runs yet."}</div>}
          </div>
        </div>
      </details>

      <footer className="octolab-side-boundary"><strong>{zh ? "安全边界" : "Safety boundary"}</strong><span>{zh ? "此处只采集证据并做模型仿真，不向硬件下发控制命令。" : "This surface captures evidence and simulates models; it sends no hardware control commands."}</span></footer>
    </div>
  );

  return (
    <section className="octolab-workbench">
      {sidePanelHost && createPortal(controlSidebar, sidePanelHost)}
      <header className="octolab-hero">
        <div>
          <div className="octolab-eyebrow">OCTOLAB / CONTROL ENGINEERING</div>
          <h1>{zh ? "辨识数据采集" : "Identification Data Capture"}</h1>
          <p>{zh ? "从可信数据到可复现的辨识模型。" : "From trustworthy data to a reproducible identified model."}</p>
        </div>
        <div className="octolab-hero-status">
          <span className="octolab-version-chip">V2</span>
          <div className={`octolab-engine-pill ${engineStatus?.available ? "ready" : "offline"}`}>
            <span />
            {engineStatus?.available
              ? (zh ? "计算引擎就绪" : "Engine ready")
              : (zh ? "计算引擎离线" : "Engine offline")}
          </div>
        </div>
      </header>

      <nav className="octolab-workflow" aria-label={zh ? "验证流程" : "Validation workflow"}>
        {SERIAL_PHASES.map((phase, index) => (
          <div className={`octolab-workflow-step ${workflowStepClass(index)}`} key={phase.id}>
            <span>{workflowStepClass(index) === "complete" ? "✓" : index + 1}</span>
            <div>
              <strong>{zh ? phase.zh : phase.en}</strong>
              <small>{zh
                ? ["接收二进制帧", "生成证据包", "拟合传递函数", "独立数据验证"][index]
                : ["Capture binary frames", "Build evidence bundle", "Fit transfer function", "Validate independently"][index]}</small>
            </div>
          </div>
        ))}
      </nav>

      <section className={`octolab-focus-strip ${sourceMode}`} aria-live="polite">
        <div className="octolab-focus-symbol" aria-hidden="true">{sourceMode === "virtual" ? "V" : "P"}</div>
        <div className="octolab-focus-copy">
          <span className="octolab-card-kicker">{sourceMode === "virtual" ? "VIRTUAL VALIDATION" : "PHYSICAL EVIDENCE"}</span>
          <h2>{sourceMode === "virtual"
            ? (zh ? "从左侧启动一键验证" : "Start one-click validation from the left")
            : physicalPortOpen
              ? (zh ? `已连接 ${serialStatus?.portName}` : `Connected to ${serialStatus?.portName}`)
              : (zh ? "先连接串口，再分别采集训练与验证" : "Connect serial, then capture training and validation")}</h2>
          <p>{sourceMode === "virtual"
            ? (zh ? "自动生成训练与验证数据，辨识传递函数并检查拟合。" : "Automatically generate training and validation data, identify the transfer function, and check its fit.")
            : (zh ? "采集控制已移到左侧；中央区域只负责证据配对和结果判断。" : "Capture controls now live on the left; the workspace is reserved for evidence pairing and results.")}</p>
        </div>
        <div className="octolab-focus-meta">
          {sourceMode === "virtual" ? <>
            <div><span>{zh ? "训练" : "TRAIN"}</span><strong>30 s</strong></div>
            <div><span>{zh ? "验证" : "CHECK"}</span><strong>15 s</strong></div>
          </> : <>
            <div><span>{zh ? "训练可用" : "TRAIN READY"}</span><strong>{trainingRuns.filter(physicalRunEligible).length}</strong></div>
            <div><span>{zh ? "验证可用" : "CHECK READY"}</span><strong>{validationRuns.filter(physicalRunEligible).length}</strong></div>
          </>}
        </div>
      </section>

      <section className="octolab-launch-grid octolab-central-legacy" aria-label={zh ? "新建验证" : "New validation"}>
        <div className="octolab-launch-panel">
          <div className="octolab-section-heading">
            <div>
              <span className="octolab-card-kicker">NEW VALIDATION</span>
              <h2>{zh ? "获取训练与验证数据" : "Prepare training and validation data"}</h2>
            </div>
            <span className={`octolab-virtual-state ${(sourceMode === "virtual" ? virtualMcu?.running : physicalPhase === "capturing") ? "running" : "stopped"}`}>
              {sourceMode === "virtual"
                ? (virtualMcu?.running ? (zh ? "数据流运行中" : "Source running") : (zh ? "等待启动" : "Ready to start"))
                : ({ idle: zh ? "尚未武装" : "Not armed", armed: zh ? "已武装" : "Armed", capturing: zh ? "正在采集" : "Capturing", finished: zh ? "已封存" : "Preserved", aborted: zh ? "已中止" : "Aborted", failed: zh ? "采集失败" : "Failed" }[physicalPhase])}
            </span>
          </div>

          <div className="octolab-source-tabs" role="tablist" aria-label={zh ? "辨识数据源" : "Identification source"}>
            <button type="button" role="tab" aria-selected={sourceMode === "physical"} className={sourceMode === "physical" ? "active" : ""} onClick={() => setSourceMode("physical")}>
              <span>P</span><div><strong>{zh ? "真实串口" : "Physical serial"}</strong><small>{physicalPortOpen ? serialStatus?.portName : (zh ? "请先打开串口" : "Open a serial port")}</small></div>
            </button>
            <button type="button" role="tab" aria-selected={sourceMode === "virtual"} className={sourceMode === "virtual" ? "active" : ""} onClick={() => setSourceMode("virtual")}>
              <span>V</span><div><strong>{zh ? "模拟串口" : "Simulated serial"}</strong><small>{zh ? "开发链路验证" : "Development pipeline check"}</small></div>
            </button>
          </div>

          {sourceMode === "virtual" ? <>
          <div className="octolab-source-choice compact-source">
            <div className="octolab-source-icon" aria-hidden="true">V</div>
            <div className="octolab-source-copy">
              <strong>{zh ? "虚拟 MCU 串口" : "Virtual MCU serial"}</strong>
              <span>{virtualMcu?.running
                ? (zh ? `正在通过 ${virtualMcu.portName || "virtual://octolab-mcu"} 发送 OctoLink 二进制帧` : `Streaming through ${virtualMcu.portName || "virtual://octolab-mcu"}`)
                : (zh ? "使用与真实设备一致的 OctoLink 二进制协议，生成训练与独立验证数据。" : "Uses the same OctoLink binary protocol as a physical device and creates independent training and validation data.")}</span>
            </div>
            <span className="octolab-source-tag">{zh ? "当前数据源" : "Selected"}</span>
          </div>

          <div className="octolab-launch-actions">
            <button type="button" className="octolab-run-button octolab-primary-action" disabled={virtualBusy || running || !engineStatus?.available || !seedValid} onClick={() => void runVirtualSerialValidation()}>
              <span aria-hidden="true">▶</span>
              {running && serialStage !== "idle"
                ? (zh ? "正在执行验证…" : "Validation running…")
                : (zh ? "生成演示辨识数据" : "Generate identification demo")}
            </button>
            <button type="button" className="octolab-secondary-button" disabled={virtualBusy || running} onClick={() => void toggleVirtualMcu()}>
              {virtualMcu?.running ? (zh ? "停止数据源" : "Stop source") : (zh ? "仅测试数据源" : "Test source only")}
            </button>
          </div>

          {(serialStage !== "idle" || serialReportComplete) && <div className="octolab-serial-progress" aria-live="polite">
            {SERIAL_PHASES.map((phase, index) => {
              const state = workflowStepClass(index);
              return <span className={state} key={phase.id}>{state === "complete" ? "✓" : index + 1} {zh ? phase.zh : phase.en}</span>;
            })}
          </div>}
          {virtualError && <p className="octolab-virtual-error" role="alert">{virtualError}</p>}
          {bundles && <p className="octolab-virtual-bundles">{zh ? `证据已固化：训练 ${bundles.trainingSamples} 点 · 验证 ${bundles.validationSamples} 点 · ${bundles.runDir}` : `Evidence saved: ${bundles.trainingSamples} training samples · ${bundles.validationSamples} validation samples · ${bundles.runDir}`}</p>}
          </> : <>
            <div className={`octolab-source-choice compact-source physical ${physicalPortOpen ? "available" : "unavailable"}`}>
              <div className="octolab-source-icon" aria-hidden="true">P</div>
              <div className="octolab-source-copy">
                <strong>{physicalPortOpen ? `${serialStatus?.portName} · ${serialStatus?.baudRate || "-"} baud` : (zh ? "未连接物理串口" : "No physical serial port")}</strong>
                <span>{zh ? "只旁路记录原始接收字节，不向 MCU 下发实验命令，也不承担任何安全控制。" : "Observes raw received bytes only. It sends no experiment commands and provides no safety control."}</span>
              </div>
              <span className="octolab-source-tag">RAW / V1</span>
            </div>

            {(physicalPhase === "idle" || physicalPhase === "finished" || physicalPhase === "aborted" || physicalPhase === "failed") && <div className="octolab-safety-ack">
              <label><input type="checkbox" checked={safetyAcknowledged} onChange={(event) => setSafetyAcknowledged(event.target.checked)} /><span>{zh ? "已确认 MCU 端限位、急停和故障保护有效。" : "MCU-side limits, emergency stop, and fault protection are active."}</span></label>
              <label><input type="checkbox" checked={disconnectAcknowledged} onChange={(event) => setDisconnectAcknowledged(event.target.checked)} /><span>{zh ? "我理解：断开 PC 或关闭 OctoLink 不是安全停机。" : "I understand that disconnecting the PC or closing OctoLink is not a safety stop."}</span></label>
            </div>}

            <div className="octolab-launch-actions physical-actions">
              {(physicalPhase === "idle" || physicalPhase === "finished" || physicalPhase === "aborted" || physicalPhase === "failed") && <button type="button" className="octolab-run-button octolab-primary-action" disabled={physicalBusy || !physicalCanArm} onClick={armPhysicalExperiment}>{zh ? "武装新的采集" : "Arm new capture"}</button>}
              {physicalPhase === "armed" && <button type="button" className="octolab-run-button octolab-primary-action" disabled={physicalBusy || !disconnectAcknowledged} onClick={startPhysicalExperiment}>{zh ? "确认开始采集" : "Confirm start capture"}</button>}
              {physicalPhase === "capturing" && <button type="button" className="octolab-run-button octolab-primary-action" disabled={physicalBusy} onClick={finishPhysicalExperiment}>{zh ? "完成并封存证据" : "Finish and preserve"}</button>}
              {(physicalPhase === "armed" || physicalPhase === "capturing") && <button type="button" className="octolab-danger-button" disabled={physicalBusy} onClick={abortPhysicalExperiment}>{zh ? "中止并封存" : "Abort and preserve"}</button>}
              <button type="button" className="octolab-secondary-button" disabled={physicalBusy} onClick={() => void refreshPhysicalExperiment()}>{zh ? "刷新状态" : "Refresh status"}</button>
            </div>

            {physicalExperiment && physicalPhase !== "idle" && <div className="octolab-capture-stats" aria-live="polite">
              <div><span>{zh ? "接收数据" : "Received"}</span><strong>{formatBytes(physicalExperiment.receivedBytes)}</strong></div>
              <div><span>{zh ? "数据块" : "Chunks"}</span><strong>{physicalExperiment.receivedChunks}</strong></div>
              <div><span>{zh ? "序号缺口" : "Sequence gaps"}</span><strong>{physicalExperiment.droppedSequenceCount}</strong></div>
              <div><span>{zh ? "乱序" : "Out of order"}</span><strong>{physicalExperiment.outOfOrderSequenceCount}</strong></div>
            </div>}
            {physicalExperiment?.runDir && <p className="octolab-virtual-bundles">{zh ? `证据目录：${physicalExperiment.runDir}` : `Evidence directory: ${physicalExperiment.runDir}`}</p>}
            {physicalError && <p className="octolab-virtual-error" role="alert">{physicalError}</p>}
          </>}
        </div>

        <aside className="octolab-run-config">
          <div className="octolab-section-heading compact">
            <div><span className="octolab-card-kicker">RUN SETUP</span><h2>{zh ? "本次设置" : "Run setup"}</h2></div>
          </div>
          {sourceMode === "virtual" ? <>
          <label className="octolab-seed-field">
            <span>{zh ? "演示数据编号" : "Demo data seed"}</span>
            <input type="number" min="0" max="4294967295" step="1" value={seed} disabled={running || virtualBusy} aria-invalid={!seedValid} onChange={(event) => setSeed(event.target.value)} />
            <small>{zh ? "相同编号可复现完全一致的数据。" : "Reuse the seed to reproduce identical data."}</small>
          </label>
          {!seedValid && <small className="octolab-seed-error" role="alert">{zh ? "请输入 0 到 4294967295 之间的整数。" : "Enter an integer from 0 to 4294967295."}</small>}

          <dl className="octolab-config-list">
            <div><dt>{zh ? "采样周期" : "Sample period"}</dt><dd>20 ms</dd></div>
            <div><dt>{zh ? "训练 / 验证" : "Train / validate"}</dt><dd>30 s / 15 s</dd></div>
            <div><dt>{zh ? "保存位置" : "Save target"}</dt><dd title={workspacePath || ""}>{workspacePath ? (zh ? "当前工作区" : "Workspace") : (zh ? "默认目录" : "Default")}</dd></div>
          </dl>
          </> : <>
            <div className="octolab-role-field">
              <span>{zh ? "本次采集用途" : "Capture role"}</span>
              <div className="octolab-role-switch" role="radiogroup" aria-label={zh ? "选择采集用途" : "Select capture role"}>
                <button type="button" role="radio" aria-checked={experimentRole === "identification-training"} className={experimentRole === "identification-training" ? "active" : ""} disabled={physicalPhase === "armed" || physicalPhase === "capturing"} onClick={() => setExperimentRole("identification-training")}>
                  <strong>{zh ? "训练 Run" : "Training Run"}</strong><small>{zh ? "拟合模型" : "Fit model"}</small>
                </button>
                <button type="button" role="radio" aria-checked={experimentRole === "independent-validation"} className={experimentRole === "independent-validation" ? "active" : ""} disabled={physicalPhase === "armed" || physicalPhase === "capturing"} onClick={() => setExperimentRole("independent-validation")}>
                  <strong>{zh ? "验证 Run" : "Validation Run"}</strong><small>{zh ? "独立验模" : "Holdout check"}</small>
                </button>
              </div>
              <small>{zh ? "训练与验证必须分两次采集，验证数据不会参与模型拟合。" : "Capture training and validation separately; validation data never participates in fitting."}</small>
            </div>
            <label className="octolab-seed-field">
              <span>{zh ? "采集名称（可选）" : "Capture name (optional)"}</span>
              <input type="text" maxLength={120} value={experimentName} disabled={physicalPhase === "armed" || physicalPhase === "capturing"} placeholder={zh ? "例如：速度环 PRBS #01" : "e.g. speed-loop PRBS #01"} onChange={(event) => setExperimentName(event.target.value)} />
              <small>{zh ? "名称与原始证据一起写入不可覆盖的清单。" : "Stored with the immutable raw-evidence manifest."}</small>
            </label>
            <dl className="octolab-config-list">
              <div><dt>{zh ? "物理串口" : "Physical port"}</dt><dd>{physicalPortOpen ? serialStatus?.portName : "-"}</dd></div>
              <div><dt>{zh ? "会话状态" : "Session state"}</dt><dd>{physicalPhase.toUpperCase()}</dd></div>
              <div><dt>{zh ? "硬件闭环" : "Hardware loop"}</dt><dd>NOT TESTED</dd></div>
            </dl>
            <div className="octolab-capture-boundary"><strong>{zh ? "采集边界" : "Capture boundary"}</strong><span>{zh ? "OctoLink 只记录证据；实时安全判断必须由 MCU 完成。" : "OctoLink records evidence only. Real-time safety decisions must run on the MCU."}</span></div>
          </>}

          {sourceMode === "virtual" && (statusError || engineStatus?.available === false) && (
            <div className="octolab-diagnostic" role="alert">
              <div><span /> <strong>{zh ? "计算引擎未就绪" : "Engine not ready"}</strong></div>
              <p>{statusError || engineStatus?.diagnostics?.[0] || (zh ? "当前安装无法找到可执行的仿真引擎。" : "No executable simulation engine was found.")}</p>
              <button type="button" className="octolab-text-button" onClick={() => void refresh()}>{zh ? "重新检测" : "Check again"} →</button>
            </div>
          )}

          {sourceMode === "virtual" && <details className="octolab-config-more">
            <summary>{zh ? "开发诊断与引擎信息" : "Development diagnostics and engine details"}</summary>
            <div>
              <button type="button" className="octolab-secondary-button" disabled={running || virtualBusy || !engineStatus?.available || !seedValid} onClick={() => void runDemo()}>
                {running && serialStage === "idle" ? (zh ? "正在运行…" : "Running…") : (zh ? "生成演示辨识数据" : "Generate demo identification data")}
              </button>
              <span>{engineStatus?.pythonVersion || engineStatus?.pythonCommand || "Python -"}</span>
              {engineStatus?.enginePath && <code title={engineStatus.enginePath}>{engineStatus.enginePath}</code>}
            </div>
          </details>}
        </aside>
      </section>

      {sourceMode === "physical" && <section className="octolab-physical-runs" aria-label={zh ? "物理采集 Run 配对" : "Physical capture Run pairing"}>
        <div className="octolab-physical-runs-heading">
          <div>
            <span className="octolab-card-kicker">VERIFIED EVIDENCE</span>
            <h2>{zh ? "选择训练与验证证据" : "Pair training and validation evidence"}</h2>
            <p>{zh ? "这里只显示清单完整且 SHA-256 校验通过的封存采集；异常 Run 会保留显示，但不能用于辨识。" : "Only finalized captures with verified manifests and SHA-256 evidence appear here. Problem runs remain visible but cannot be analyzed."}</p>
          </div>
          <button type="button" className="octolab-secondary-button" disabled={physicalRunsBusy} onClick={() => void refreshPhysicalRuns()}>
            {physicalRunsBusy ? (zh ? "正在检查…" : "Checking…") : (zh ? "刷新 Run" : "Refresh Runs")}
          </button>
        </div>

        <div className="octolab-run-pair-grid">
          {renderPhysicalRunColumn("training", trainingRuns, selectedTrainingRunId, setSelectedTrainingRunId)}
          <div className="octolab-pair-connector" aria-hidden="true"><span>→</span><small>FIT / CHECK</small></div>
          {renderPhysicalRunColumn("validation", validationRuns, selectedValidationRunId, setSelectedValidationRunId)}
        </div>

        <div className="octolab-pair-action">
          <div className={physicalPairReady ? "ready" : "waiting"}>
            <span>{physicalPairReady ? "✓" : "i"}</span>
            <p><strong>{physicalPairReady ? (zh ? "证据对已就绪" : "Evidence pair ready") : (zh ? "还需要两个独立 Run" : "Two independent Runs required")}</strong>
            <small>{physicalPairReady
              ? (zh ? "将先校验原始二进制时间轴，再辨识传递函数并用独立数据验证。" : "Raw binary timing is checked before identifying and independently validating the transfer function.")
              : (zh ? "训练 Run 用于拟合；验证 Run 只用于验证，不能复用同一次采集。" : "Training fits the model; validation is held out and must come from a separate capture.")}</small></p>
          </div>
          <button type="button" className="octolab-run-button octolab-primary-action" disabled={!physicalPairReady || running || physicalBusy || !engineStatus?.available} onClick={() => void runPhysicalIdentification()}>
            <span aria-hidden="true">▶</span>{running && serialStage === "analysis" ? (zh ? "正在辨识…" : "Identifying…") : (zh ? "运行系统辨识" : "Run identification")}
          </button>
        </div>
        {physicalRunsError && <p className="octolab-virtual-error octolab-run-library-error" role="alert">{physicalRunsError}</p>}
      </section>}

      {running && <div className="octolab-running-banner" aria-live="polite"><i />{serialStage !== "idle"
        ? (zh ? "正在验证数据完整性、辨识传递函数并进行独立验证…" : "Validating data integrity, identifying the transfer function, and checking it independently…")
        : (zh ? "正在生成辨识数据并验证模型…" : "Generating identification data and validating the model…")}</div>}

      {runError && <div className="octolab-run-error" role="alert"><strong>{zh ? "验证运行失败" : "Validation run failed"}</strong><span>{runError}</span></div>}

      {!selectedReport && sourceMode === "virtual" && <section className="octolab-empty-stage">
        <div className="octolab-empty-mark" aria-hidden="true"><span>∿</span></div>
        <div>
          <span className="octolab-card-kicker">READY</span>
          <h2>{zh ? "还没有验证结果" : "No validation result yet"}</h2>
          <p>{zh ? "运行后，这里只显示传递函数参数、拟合误差和独立验证结果。" : "After a run, this area shows only transfer-function parameters, fit error, and independent validation."}</p>
        </div>
        <div className="octolab-empty-preview" aria-hidden="true">
          <span><i />{zh ? "数据完整性" : "Data integrity"}</span>
          <span><i />{zh ? "模型可信度" : "Model confidence"}</span>
          <span><i />{zh ? "传递函数" : "Transfer function"}</span>
        </div>
      </section>}

      {selectedReport && <div className="octolab-content-grid">
        <div className="octolab-results">
          <section className="octolab-card octolab-summary-card">
            <div className="octolab-card-heading">
              <div>
                <span className="octolab-card-kicker">{zh ? "当前结果" : "Current result"}</span>
                <h2>{textValue(readAny(selectedReport, ["plant.name", "plant.id"]))}</h2>
              </div>
              <div className={`octolab-verdict ${passed === true ? "pass" : passed === false ? "fail" : "unknown"}`}>
                {passed === true ? (zh ? "通过" : "PASS") : passed === false ? (zh ? "未通过" : "FAIL") : (zh ? "待运行" : "NO RESULT")}
              </div>
            </div>
            <dl className="octolab-summary-grid octolab-outcome-grid">
              <div><dt>{zh ? "验证误差" : "Validation error"}</dt><dd>{formatPercent(validationNrmse)}</dd><small>NRMSE · {zh ? "越低越好" : "lower is better"}</small></div>
              <div><dt>{zh ? "静态增益 K" : "Gain K"}</dt><dd>{formatNumber(readAny(selectedReport, ["identification.gain", "identification.k"]), 4)}</dd><small>{zh ? "辨识传递函数" : "identified transfer function"}</small></div>
              <div><dt>{zh ? "时间常数 τ" : "Time constant τ"}</dt><dd>{formatNumber(readAny(selectedReport, ["identification.tauSeconds", "identification.tau_seconds"]), 4)} s</dd><small>{zh ? "一阶模型" : "first-order model"}</small></div>
              <div><dt>{zh ? "验证 R²" : "Validation R²"}</dt><dd>{formatNumber(readAny(selectedReport, ["identification.validation.r2", "validation.openLoop.validation.r2"]), 4)}</dd><small>{zh ? "独立验证" : "independent validation"}</small></div>
            </dl>
            <div className="octolab-completion-strip" aria-label={zh ? "已完成的验证阶段" : "Completed validation phases"}>
              {(isSerialReport ? SERIAL_PHASES : PHASES).map((phase) => <span key={phase.id}>✓ {zh ? phase.zh : phase.en}</span>)}
            </div>
          </section>

          {isSerialReport && <div className="octolab-model-only-warning" role="note">
            <strong>{zh ? "边界：仅完成系统辨识" : "Boundary: system identification only"}</strong>
            <span>{zh ? "结果仅描述输入到输出的辨识模型与独立验证拟合；所有数据路径保持只读。" : "The result contains only the identified input-output model and its independent-validation fit; all data paths remain read-only."}</span>
          </div>}

          <details className="octolab-card octolab-detail-card">
            <summary><span><b>IDENTIFICATION</b>{zh ? "模型辨识详情" : "Identification details"}</span><i>{zh ? "展开" : "Expand"}</i></summary>
            <div className="octolab-detail-body">
            <div className="octolab-table-wrap">
              <table className="octolab-table">
                <thead><tr><th>{zh ? "参数" : "Parameter"}</th>{!isSerialReport && <th>{zh ? "真值" : "Truth"}</th>}<th>{isSerialReport ? (zh ? "辨识结果" : "Identified") : (zh ? "估计值" : "Estimate")}</th></tr></thead>
                <tbody>{truthRows.map((row) => <tr key={row.label}><td>{row.label}</td>{!isSerialReport && <td>{formatNumber(row.truth)}</td>}<td>{formatNumber(row.estimate)}</td></tr>)}</tbody>
              </table>
            </div>
            <div className="octolab-fit-grid">
              <FitCard title={zh ? "训练 NRMSE" : "Training NRMSE"} value={readAny(selectedReport, ["identification.training.nrmse", "validation.openLoop.training.nrmse", "validation.open_loop.training.nrmse"])} />
              <FitCard title={zh ? "验证 NRMSE" : "Validation NRMSE"} value={readAny(selectedReport, ["identification.validation.nrmse", "validation.openLoop.validation.nrmse", "validation.open_loop.validation.nrmse"])} />
              <FitCard title={zh ? "训练 R²" : "Training R²"} value={readAny(selectedReport, ["identification.training.r2", "validation.openLoop.training.r2", "validation.open_loop.training.r2"])} />
              <FitCard title={zh ? "验证 R²" : "Validation R²"} value={readAny(selectedReport, ["identification.validation.r2", "validation.openLoop.validation.r2", "validation.open_loop.validation.r2"])} />
            </div>
            </div>
          </details>

          <details className="octolab-card octolab-detail-card">
            <summary><span><b>ARTIFACTS</b>{zh ? "运行详情与可追溯产物" : "Run details and traceable artifacts"}</span><i>{reportId(selectedReport)}</i></summary>
            <div className="octolab-detail-body">
            <div className="octolab-run-dir"><span>{zh ? "运行目录" : "Run directory"}</span><code>{textValue(readAny(selectedReport, ["runDir", "run_dir"]))}</code></div>
            <div className="octolab-artifact-list">
              {artifacts && Object.keys(artifacts).length > 0
                ? Object.entries(artifacts).map(([name, path]) => <div key={name}><span>{name}</span><code>{textValue(path)}</code></div>)
                : <p>{zh ? "暂无产物。" : "No artifacts yet."}</p>}
            </div>
            </div>
          </details>
        </div>

        <aside className="octolab-history">
          <div className="octolab-history-heading">
            <div><span className="octolab-card-kicker">RUNS</span><h2>{zh ? "历史验证" : "Run history"}</h2></div>
            <button type="button" onClick={() => void refresh()} disabled={running} title={zh ? "刷新" : "Refresh"}>↻</button>
          </div>
          {historyError && <div className="octolab-history-error">{historyError}</div>}
          <div className="octolab-history-list">
            {history.map((report, index) => {
              const itemPassed = reportPassed(report);
              const selected = selectedReport === report || (selectedReport && reportId(selectedReport) !== "-" && reportId(selectedReport) === reportId(report));
              return (
                <button type="button" className={`octolab-history-item ${selected ? "selected" : ""}`} key={`${reportId(report)}-${index}`} onClick={() => setSelectedReport(report)}>
                  <span className={`octolab-history-dot ${itemPassed === true ? "pass" : itemPassed === false ? "fail" : "unknown"}`} />
                  <span><strong>{reportId(report)}</strong><small>{reportTime(report)}</small></span>
                  <em>{textValue(readPath(report, "seed"))}</em>
                </button>
              );
            })}
            {history.length === 0 && <div className="octolab-history-empty">{zh ? "还没有辨识记录。运行第一组数据以建立模型。" : "No identification runs yet. Run the first dataset to create a model."}</div>}
          </div>
        </aside>
      </div>}
    </section>
  );
}

export default OctoLabWorkbench;
