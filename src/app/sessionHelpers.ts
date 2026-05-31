/**
 * Pure helpers for building session objects.
 * No React state, no Tauri calls, no side effects.
 */
import type { WatchVariable } from "../types/gdb";
import type { SessionMarker } from "../types/plot";
import type { WorkspaceLayout } from "./workspaceUtils";

// ── Session builder ─────────────────────────────────────────────────────

export interface OctoLinkSession {
  schemaVersion: 1;
  name: string;
  startedAt: string;
  updatedAt: string;
  profileName: string;
  elfPath: string;
  markers: SessionMarker[];
  watchVariables: { expression: string; valueType: string; visible: boolean }[];
  layout: WorkspaceLayout;
  notes: string;
}

export interface SessionBuildParams {
  name: string;
  startedAt: string;
  profileName: string;
  elfPath: string;
  markers: SessionMarker[];
  watchVars: WatchVariable[];
  chartVisibleIds: Record<string, boolean>;
  layout: WorkspaceLayout;
  notes: string;
}

export function buildSessionFromParams(p: SessionBuildParams): OctoLinkSession {
  return {
    schemaVersion: 1,
    name: p.name,
    startedAt: p.startedAt,
    updatedAt: new Date().toISOString(),
    profileName: p.profileName,
    elfPath: p.elfPath,
    markers: p.markers,
    watchVariables: p.watchVars.map(v => ({
      expression: v.expression,
      valueType: v.value_type,
      visible: p.chartVisibleIds[v.id] === true,
    })),
    layout: p.layout,
    notes: p.notes,
  };
}
