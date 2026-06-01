// ── App-wide constants ─────────────────────────────────────────────────────

export const CHART_COLORS = ["#d97706", "#2563eb", "#16a34a", "#9333ea", "#dc2626", "#0891b2"];

export const DEFAULT_ELF_PATH = String.raw`D:\User\Project\Nyquist-car\code_ver_003\nyquist_car\nyquist_car_ver_00\build\car_chassis.elf`;

export const MAX_LOG_LINES = 800;

export const OCD_NOISE_PATTERNS = [
  "accepting 'telnet' connection", "dropped 'telnet' connection",
  "error during read: Bad file descriptor", "accepting 'tcl' connection",
  "dropped 'tcl' connection", "attempted 'gdb' connection rejected",
  "rejected 'gdb' connection",
];

export const DEVICE_PROFILES: Record<string, { label: string; ocdMode: "custom" | "split"; interfaceCfg?: string; targetCfg?: string; adapterSpeed?: string; cfgFile?: string }> = {
  horco_cmsis_dap_wireless: { label: "Horco CMSIS-DAP Wireless / STM32H7", ocdMode: "custom", cfgFile: "rm_dap_wireless.cfg" },
  cmsis_dap: { label: "CMSIS-DAP / STM32H7", ocdMode: "split", interfaceCfg: "cmsis-dap.cfg", targetCfg: "stm32h7x.cfg", adapterSpeed: "10000" },
  stlink: { label: "ST-Link / STM32H7", ocdMode: "split", interfaceCfg: "stlink.cfg", targetCfg: "stm32h7x.cfg", adapterSpeed: "8000" },
  jlink: { label: "J-Link / STM32H7", ocdMode: "split", interfaceCfg: "jlink.cfg", targetCfg: "stm32h7x.cfg", adapterSpeed: "12000" },
};
