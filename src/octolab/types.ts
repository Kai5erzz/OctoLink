export interface OctoLabEngineStatus {
  available: boolean;
  enginePath: string | null;
  pythonCommand: string | null;
  pythonVersion: string | null;
  diagnostics: string[];
}

/**
 * Reports are produced by the separately versioned simulation engine. Keep the
 * UI boundary deliberately permissive so an older report remains inspectable
 * when a newer engine adds fields.
 */
export interface OctoLabRunReport {
  schemaVersion?: string | number;
  runId?: string;
  runDir?: string;
  seed?: number;
  passed?: boolean;
  plant?: unknown;
  truth?: unknown;
  identification?: unknown;
  validation?: unknown;
  artifacts?: unknown;
  [key: string]: unknown;
}

export interface OctoLabRunDemoRequest {
  workspacePath?: string;
  seed?: number;
}

export interface OctoLabListRunsRequest {
  workspacePath?: string;
}

export interface OctoLabSerialImportRequest {
  workspacePath?: string;
  trainingBundleDir: string;
  validationBundleDir: string;
  seed?: number;
}

export type OctoLabPhase = "simulation" | "identification" | "validation";
