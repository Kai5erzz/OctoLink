import { invoke } from "@tauri-apps/api/core";
import type {
  OctoLabEngineStatus,
  OctoLabListRunsRequest,
  OctoLabRunDemoRequest,
  OctoLabRunReport,
  OctoLabSerialImportRequest,
} from "./types";

export function getOctoLabEngineStatus(): Promise<OctoLabEngineStatus> {
  return invoke<OctoLabEngineStatus>("octolab_engine_status");
}

export function runOctoLabDemo(request: OctoLabRunDemoRequest): Promise<OctoLabRunReport> {
  return invoke<OctoLabRunReport>("octolab_run_demo", { request });
}

export function listOctoLabRuns(request: OctoLabListRunsRequest): Promise<OctoLabRunReport[]> {
  return invoke<OctoLabRunReport[]>("octolab_list_runs", { request });
}

export function runOctoLabSerialImport(request: OctoLabSerialImportRequest): Promise<OctoLabRunReport> {
  return invoke<OctoLabRunReport>("octolab_run_serial_import", { request });
}
