import { useState, useEffect } from "react";
import { DEVICE_PROFILES } from "./constants";
import { getOpenOcdPresets, listOpenOcdCfgFiles } from "./tauriApi";
import type { OpenOcdCfgFileLists, OpenOcdPreset } from "../types/gdb";

export function useDeviceConfigState() {
  // ── Toolchain paths ──────────────────────────────────────────────────
  const [gdbExePath, setGdbExePath] = useState(() => localStorage.getItem("octolink.gdbExePath") || "arm-none-eabi-gdb");
  const [toolchainBinDir, setToolchainBinDir] = useState(() => localStorage.getItem("octolink.toolchainBinDir") || "");
  useEffect(() => { localStorage.setItem("octolink.gdbExePath", gdbExePath); }, [gdbExePath]);
  useEffect(() => { localStorage.setItem("octolink.toolchainBinDir", toolchainBinDir); }, [toolchainBinDir]);

  // ── Device profile ───────────────────────────────────────────────────
  const [deviceProfile, setDeviceProfile] = useState(() => localStorage.getItem("octolink.deviceProfile") || "horco_cmsis_dap_wireless");
  useEffect(() => { localStorage.setItem("octolink.deviceProfile", deviceProfile); }, [deviceProfile]);

  // ── OpenOCD config ───────────────────────────────────────────────────
  const [ocdMode, setOcdMode] = useState<"custom" | "split">(() => {
    return (localStorage.getItem("octolink.ocdMode") as "custom" | "split") || "custom";
  });
  const [ocdExePath, setOcdExePath] = useState(() => {
    return localStorage.getItem("octolink.ocdExePath") || String.raw`D:\application_restore\openocd\openocd-20260302\OpenOCD-20260302-0.12.0\bin\openocd.exe`;
  });
  const [ocdScriptsDir, setOcdScriptsDir] = useState(() => {
    return localStorage.getItem("octolink.ocdScriptsDir") || String.raw`D:\application_restore\openocd\openocd-20260302\OpenOCD-20260302-0.12.0\share\openocd\scripts`;
  });
  const [ocdCfgFile, setOcdCfgFile] = useState(() => {
    return localStorage.getItem("octolink.ocdCfgFile") || String.raw`D:\User\Project\CLION+CUBEMX\cfj\rm_dap_wireless.cfg`;
  });
  const [ocdExtraCommands, setOcdExtraCommands] = useState("");
  const [disableTelnetTcl, setDisableTelnetTcl] = useState(true);
  useEffect(() => { localStorage.setItem("octolink.ocdExePath", ocdExePath); }, [ocdExePath]);
  useEffect(() => { localStorage.setItem("octolink.ocdScriptsDir", ocdScriptsDir); }, [ocdScriptsDir]);
  useEffect(() => { localStorage.setItem("octolink.ocdCfgFile", ocdCfgFile); }, [ocdCfgFile]);
  useEffect(() => { localStorage.setItem("octolink.ocdMode", ocdMode); }, [ocdMode]);

  // ── OpenOCD split-mode config ────────────────────────────────────────
  const [interfaceCfg, setInterfaceCfg] = useState(() => localStorage.getItem("octolink.interfaceCfg") || "cmsis-dap.cfg");
  const [targetCfg, setTargetCfg] = useState(() => localStorage.getItem("octolink.targetCfg") || "stm32h7x.cfg");
  const [adapterSpeed, setAdapterSpeed] = useState(() => localStorage.getItem("octolink.adapterSpeed") || "10000");
  const [openOcdCfgFiles, setOpenOcdCfgFiles] = useState<OpenOcdCfgFileLists>({ interfaces: [], targets: [], error: null });
  useEffect(() => { localStorage.setItem("octolink.interfaceCfg", interfaceCfg); }, [interfaceCfg]);
  useEffect(() => { localStorage.setItem("octolink.targetCfg", targetCfg); }, [targetCfg]);
  useEffect(() => { localStorage.setItem("octolink.adapterSpeed", adapterSpeed); }, [adapterSpeed]);
  useEffect(() => {
    let cancelled = false;
    listOpenOcdCfgFiles(ocdScriptsDir)
      .then((files) => { if (!cancelled) setOpenOcdCfgFiles(files); })
      .catch((err) => {
        if (!cancelled) setOpenOcdCfgFiles({ interfaces: [], targets: [], error: String(err) });
      });
    return () => { cancelled = true; };
  }, [ocdScriptsDir]);

  // ── OpenOCD presets ──────────────────────────────────────────────────
  const [, setPresets] = useState<OpenOcdPreset[]>([]);

  useEffect(() => {
    getOpenOcdPresets().then(setPresets).catch(() => {});
  }, []);

  // ── Device profile selector ──────────────────────────────────────────
  function handleDeviceProfileSelect(key: string) {
    setDeviceProfile(key);
    const p = DEVICE_PROFILES[key];
    if (p) {
      setOcdMode(p.ocdMode);
      if (p.interfaceCfg) setInterfaceCfg(p.interfaceCfg);
      if (p.targetCfg) setTargetCfg(p.targetCfg);
      if (p.adapterSpeed) setAdapterSpeed(p.adapterSpeed);
      if (p.cfgFile) setOcdCfgFile(p.cfgFile);
    }
  }

  return {
    gdbExePath, setGdbExePath,
    toolchainBinDir, setToolchainBinDir,
    deviceProfile, setDeviceProfile,
    ocdMode, setOcdMode,
    ocdExePath, setOcdExePath,
    ocdScriptsDir, setOcdScriptsDir,
    ocdCfgFile, setOcdCfgFile,
    ocdExtraCommands, setOcdExtraCommands,
    disableTelnetTcl, setDisableTelnetTcl,
    interfaceCfg, setInterfaceCfg,
    targetCfg, setTargetCfg,
    adapterSpeed, setAdapterSpeed,
    openOcdCfgFiles,
    setPresets,
    handleDeviceProfileSelect,
  } as const;
}
