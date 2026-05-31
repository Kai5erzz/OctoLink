import { useEffect, useRef } from "react";
import { readTextFile } from "./tauriApi";
import { validateProfile } from "./workspaceUtils";
import type { OctoLinkProfile } from "../types/workspace";

export function useStartupProfileRestore(opts: {
  applyingProfileRef: React.RefObject<boolean>;
  applyingWorkspaceRef: React.RefObject<boolean>;
  workspaceLoadedRef: React.RefObject<boolean>;
  applyProfile: (profile: OctoLinkProfile) => void;
  setCurrentProfilePath: (path: string | null) => void;
  setCurrentProfileName: (name: string) => void;
  addRecentProfile: (path: string, name: string) => void;
  setProfileDirty: (dirty: boolean) => void;
  setProfileMessage: (msg: { type: "info" | "error" | "success"; text: string } | null) => void;
  elfPath: string;
  gdbExePath: string;
  toolchainBinDir: string | null;
  ocdMode: string;
  ocdExePath: string;
  ocdScriptsDir: string;
  ocdCfgFile: string;
  interfaceCfg: string;
  targetCfg: string;
  adapterSpeed: string;
  ocdExtraCommands: string;
  disableTelnetTcl: boolean;
  deviceProfile: string;
  watchMode: string;
  watchInterval: number;
  chartWindowSec: number;
  chartYZoom: number;
  autoScaleY: boolean;
  plotYScaleMode: string;
  plotXMode: string;
  language: string;
  showLogs: boolean;
  logTab: string;
  watchVarsLength: number;
  chartVisibleIds: Record<string, boolean>;
  plotChannelConfig: Record<string, unknown>;
  t: { profileLoadError: string };
}) {
  const {
    applyingProfileRef, applyingWorkspaceRef, workspaceLoadedRef,
    applyProfile, setCurrentProfilePath, setCurrentProfileName,
    addRecentProfile, setProfileDirty, setProfileMessage,
    elfPath, gdbExePath, toolchainBinDir,
    ocdMode, ocdExePath, ocdScriptsDir, ocdCfgFile,
    interfaceCfg, targetCfg, adapterSpeed,
    ocdExtraCommands, disableTelnetTcl, deviceProfile,
    watchMode, watchInterval, chartWindowSec, chartYZoom, autoScaleY,
    plotYScaleMode, plotXMode, language, showLogs, logTab,
    watchVarsLength, chartVisibleIds, plotChannelConfig, t,
  } = opts;

  const profileInitializedRef = useRef(false);

  useEffect(() => {
    profileInitializedRef.current = true;
  }, []);

  useEffect(() => {
    if (!profileInitializedRef.current) return;
    if (applyingProfileRef.current || applyingWorkspaceRef.current) return;
    setProfileDirty(true);
  }, [elfPath, gdbExePath, toolchainBinDir, ocdMode, ocdExePath, ocdScriptsDir, ocdCfgFile,
    interfaceCfg, targetCfg, adapterSpeed, ocdExtraCommands, disableTelnetTcl, deviceProfile,
    watchMode, watchInterval, chartWindowSec, chartYZoom, autoScaleY, plotYScaleMode, plotXMode,
    language, showLogs, logTab,
    applyingProfileRef, applyingWorkspaceRef, setProfileDirty]);

  useEffect(() => {
    if (!profileInitializedRef.current) return;
    if (applyingProfileRef.current || applyingWorkspaceRef.current) return;
    setProfileDirty(true);
  }, [watchVarsLength, chartVisibleIds, plotChannelConfig,
    applyingProfileRef, applyingWorkspaceRef, setProfileDirty]);

  useEffect(() => {
    async function restoreProfile() {
      if (workspaceLoadedRef.current) return;
      const savedPath = localStorage.getItem("octolink.currentProfilePath");
      if (savedPath) {
        try {
          const contents = await readTextFile(savedPath);
          const parsed = JSON.parse(contents);
          const profile = validateProfile(parsed);
          applyProfile(profile);
          setCurrentProfilePath(savedPath);
          setCurrentProfileName(profile.name);
          addRecentProfile(savedPath, profile.name);
          setProfileDirty(false);
        } catch {
          setProfileMessage({ type: "error", text: `${t.profileLoadError}: ${savedPath}` });
          setCurrentProfilePath(null);
        }
      }
    }
    restoreProfile();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (applyingWorkspaceRef.current) return;
    localStorage.setItem("octolink.elfPath", elfPath);
  }, [elfPath, applyingWorkspaceRef]);

  return { profileInitializedRef };
}
