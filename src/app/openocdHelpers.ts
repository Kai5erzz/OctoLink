/**
 * Pure helpers for building OpenOCD configuration objects and preview commands.
 * No React state, no Tauri calls, no side effects.
 */
import type { OpenOcdConfig } from "../types/gdb";

export interface OpenOcdConfigParams {
  mode: "custom" | "split";
  executablePath: string;
  scriptsDir: string;
  cfgFile: string;
  interfaceCfg: string;
  targetCfg: string;
  adapterSpeed: string;
  extraCommands: string;
  disableTelnetTcl: boolean;
}

export function buildOpenOcdConfig(p: OpenOcdConfigParams): OpenOcdConfig {
  if (p.mode === "custom") {
    return {
      mode: "custom",
      executablePath: p.executablePath || null,
      scriptsDir: p.scriptsDir || null,
      cfgFiles: p.cfgFile.trim() ? [p.cfgFile.trim()] : null,
      commands: p.extraCommands.trim()
        ? p.extraCommands.split("\n").map((l) => l.trim()).filter(Boolean)
        : null,
      disableTelnetTcl: p.disableTelnetTcl,
    };
  }
  return {
    mode: "split",
    executablePath: p.executablePath || null,
    scriptsDir: p.scriptsDir || null,
    interfaceCfg: p.interfaceCfg || null,
    targetCfg: p.targetCfg || null,
    adapterSpeed: parseInt(p.adapterSpeed, 10) || 10000,
    commands: p.extraCommands.trim()
      ? p.extraCommands.split("\n").map((l) => l.trim()).filter(Boolean)
      : null,
    disableTelnetTcl: p.disableTelnetTcl,
  };
}

export function previewCommand(cfg: OpenOcdConfig): string {
  const exe = cfg.executablePath || "openocd";
  const parts: string[] = [exe];
  if (cfg.scriptsDir) parts.push(`-s ${cfg.scriptsDir}`);
  if (cfg.mode === "custom" && cfg.cfgFiles) {
    cfg.cfgFiles.forEach((f) => parts.push(`-f ${f}`));
  } else {
    if (cfg.interfaceCfg) parts.push(`-f interface/${cfg.interfaceCfg}`);
    if (cfg.targetCfg) parts.push(`-f target/${cfg.targetCfg}`);
  }
  if (cfg.adapterSpeed) parts.push(`-c "adapter speed ${cfg.adapterSpeed}"`);
  if (cfg.commands) cfg.commands.forEach((c) => parts.push(`-c "${c}"`));
  if (cfg.disableTelnetTcl) parts.push(`-c "tcl_port disabled; telnet_port disabled"`);
  return parts.join(" ");
}
