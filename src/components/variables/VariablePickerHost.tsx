import type { I18nDict } from "../../app/i18n";
import type { GdbStatus, WatchVariable } from "../../types/gdb";
import type { SourceFileTreeNode, VariableTreeNode } from "../../types/symbols";
import { VariablePickerModal } from "./VariablePickerModal";

type VariableProviderMode = "merged" | "gdb" | "nm";

interface VariablePickerHostProps {
  variablePickerOpen: boolean;
  elfPath: string;
  symbolLoadSource: string;
  symbolLoadMessage: string;
  variableTree: VariableTreeNode[];
  variableTreeLoading: boolean;
  variableTreeError: string;
  variableProviderMode: VariableProviderMode;
  selectedSourceFile: string;
  variableSearch: string;
  expandedVariableIds: Record<string, boolean>;
  selectedVariableNodeId: string | null;
  collapsedVariableFileGroups: Record<string, boolean>;
  collapsedSourceDirs: Record<string, boolean>;
  pickerLeftWidth: number;
  pickerRightWidth: number;
  projectRootForVariablePicker: string;
  sourceFileTree: SourceFileTreeNode[];
  sourceFilesForSidebar: string[];
  symbolCacheStats: { variables: number; typeInfo: number; expanded: number };
  recentAddedExpressions: string[];
  gdbStatus: GdbStatus;
  selectedWidgetId: string | null;
  language: "zh" | "en";
  t: I18nDict;
  onClose: () => void;
  onSetSelectedSourceFile: (value: string) => void;
  onSetVariableSearch: (value: string) => void;
  onSetCollapsedSourceDirs: (updater: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  onSetCollapsedVariableFileGroups: (updater: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  onSetSelectedVariableNodeId: (id: string | null) => void;
  onSetVariableProviderMode: (mode: VariableProviderMode) => void;
  onLoadVariablesWithCache: (forceReload: boolean) => void;
  onExpandVariableNode: (nodeId: string) => void;
  onAddVariableNodeToWatch: (node: VariableTreeNode) => void;
  onBatchAddDrawableChildren: (node: VariableTreeNode) => void;
  onGetFilteredVariableTree: () => VariableTreeNode[];
  onGetGroupedVariableTree: (projectRoot: string) => Record<string, VariableTreeNode[]>;
  onNormalizeSourceKey: (key: string | null | undefined) => string;
  onHasVariablePickerViewFilter: () => boolean;
  onGetValidVariableCount: () => number;
  onResetVariablePickerViewState: () => void;
  onBindExpressionToWidget: (widgetId: string, expression: string, opts?: { valueType?: WatchVariable["value_type"] }) => void;
  onSetProfileMessage: (msg: { type: "error" | "info" | "success"; text: string } | null) => void;
  onSetDashboardMode: (mode: "classic" | "dashboard") => void;
  onAddWatchExpression: (expression: string, valueType?: WatchVariable["value_type"], options?: { plotVisible?: boolean }) => void;
  onHandlePickerResizerDown: (side: "left" | "right") => (e: React.PointerEvent) => void;
}

export function VariablePickerHost({ variablePickerOpen, ...modalProps }: VariablePickerHostProps) {
  if (!variablePickerOpen) return null;
  return <VariablePickerModal {...modalProps} />;
}
