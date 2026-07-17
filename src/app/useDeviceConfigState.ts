import { useState, useEffect } from "react";

export function useDeviceConfigState() {
  const [hadPersistedDeviceConfig] = useState(() => [
    "octolink.elfPath",
    "octolink.gdbExePath",
    "octolink.ocdExePath",
    "octolink.ocdCfgFile",
  ].some((key) => localStorage.getItem(key) != null));
  // ── Toolchain paths ──────────────────────────────────────────────────
  const [gdbExePath, setGdbExePath] = useState(() => localStorage.getItem("octolink.gdbExePath") || "arm-none-eabi-gdb");
  const [toolchainBinDir, setToolchainBinDir] = useState(() => localStorage.getItem("octolink.toolchainBinDir") || "");
  useEffect(() => { localStorage.setItem("octolink.gdbExePath", gdbExePath); }, [gdbExePath]);
  useEffect(() => { localStorage.setItem("octolink.toolchainBinDir", toolchainBinDir); }, [toolchainBinDir]);

  // ── Device profile ───────────────────────────────────────────────────
  const deviceProfile = "custom_cfg" as const;
  const setDeviceProfile = (_profile: string) => {
    localStorage.setItem("octolink.deviceProfile", "custom_cfg");
  };
  useEffect(() => { localStorage.setItem("octolink.deviceProfile", "custom_cfg"); }, []);

  // ── OpenOCD config ───────────────────────────────────────────────────
  const ocdMode = "custom" as const;
  const setOcdMode = (_mode: "custom" | "split") => {
    localStorage.setItem("octolink.ocdMode", "custom");
  };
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
  useEffect(() => { localStorage.setItem("octolink.ocdMode", "custom"); }, []);

  // Legacy workspace fields are retained for schema compatibility only.
  const [interfaceCfg, setInterfaceCfg] = useState(() => localStorage.getItem("octolink.interfaceCfg") || "cmsis-dap.cfg");
  const [targetCfg, setTargetCfg] = useState(() => localStorage.getItem("octolink.targetCfg") || "stm32h7x.cfg");
  const [adapterSpeed, setAdapterSpeed] = useState(() => localStorage.getItem("octolink.adapterSpeed") || "10000");
  useEffect(() => { localStorage.setItem("octolink.interfaceCfg", interfaceCfg); }, [interfaceCfg]);
  useEffect(() => { localStorage.setItem("octolink.targetCfg", targetCfg); }, [targetCfg]);
  useEffect(() => { localStorage.setItem("octolink.adapterSpeed", adapterSpeed); }, [adapterSpeed]);

  return {
    hadPersistedDeviceConfig,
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
  } as const;
}
