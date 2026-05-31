import type { I18nDict } from "../../app/i18n";
import type { BackendStatus, ToolStatus, GdbStatus, EvaluateExpressionResult, ReadMemoryBytesResult, OpenOcdMonitorResult } from "../../types/gdb";
import { DevToolsModal } from "./DevToolsModal";

interface DevToolsHostProps {
  devToolsOpen: boolean;
  status: BackendStatus | null;
  tools: ToolStatus[];
  gdbStatus: GdbStatus;
  expression: string;
  evalLoading: boolean;
  evalResult: EvaluateExpressionResult | null;
  memBytesResult: ReadMemoryBytesResult | null;
  monitorResult: OpenOcdMonitorResult | null;
  evalError: string;
  miCommand: string;
  t: I18nDict;
  onClose: () => void;
  onExpressionChange: (v: string) => void;
  onMiCommandChange: (v: string) => void;
  onCheckStatus: () => void;
  onCheckToolchain: () => void;
  onEvaluate: () => void;
  onReadCpuid: () => void;
  onReadCpuidByBytes: () => void;
  onReadCpuidByMdw: () => void;
  onSendMiCommand: () => void;
}

export function DevToolsHost({ devToolsOpen, ...modalProps }: DevToolsHostProps) {
  if (!devToolsOpen) return null;
  return <DevToolsModal {...modalProps} />;
}
