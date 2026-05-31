// ── Tool path resolution pure helpers ───────────────────────────────────────

export function isExplicitToolPath(p: string): boolean {
  const s = p.trim();
  if (!s) return false;
  if (s.includes("\\") || s.includes("/")) return true;
  if (/^[A-Za-z]:/.test(s)) return true;
  return false;
}

export function joinToolPath(dir: string, exeName: string): string {
  const d = dir.trim();
  if (!d) return exeName;
  const sep = d.includes("\\") ? "\\" : "/";
  return `${d.replace(/[\\/]+$/, "")}${sep}${exeName}`;
}

export function platformExeName(base: string): string {
  const isWin = typeof navigator !== "undefined" && /win/i.test(navigator.platform || navigator.userAgent || "");
  if (isWin && !base.endsWith(".exe")) return `${base}.exe`;
  return base;
}

export function resolveOfflineGdbPath(gdbExePath: string, toolchainBinDir: string): string {
  const gdb = gdbExePath.trim();
  if (gdb && isExplicitToolPath(gdb)) return gdb;
  if (toolchainBinDir.trim()) return joinToolPath(toolchainBinDir, platformExeName("arm-none-eabi-gdb"));
  return gdb || "arm-none-eabi-gdb";
}

export function resolveOfflineNmPath(gdbExePath: string, toolchainBinDir: string): string {
  if (toolchainBinDir.trim()) return joinToolPath(toolchainBinDir, platformExeName("arm-none-eabi-nm"));
  const gdb = gdbExePath.trim();
  if (gdb && isExplicitToolPath(gdb)) {
    const idx = Math.max(gdb.lastIndexOf("\\"), gdb.lastIndexOf("/"));
    if (idx >= 0) return `${gdb.slice(0, idx + 1)}${platformExeName("arm-none-eabi-nm")}`;
  }
  return "arm-none-eabi-nm";
}
