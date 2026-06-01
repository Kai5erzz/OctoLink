import { useState } from "react";
import type { StreamDecoderMode, SerialPortInfo, SerialStatus } from "../types/serial";

/** Serial connection config + terminal UI state declarations. */
export function useSerialState() {
  // ── Serial connection config ──────────────────────────────────────────
  const [serialPorts, setSerialPorts] = useState<SerialPortInfo[]>([]);
  const [serialStatus, setSerialStatus] = useState<SerialStatus>({ open: false, rxBytes: 0, txBytes: 0, message: "Serial closed" });
  const [serialPortName, setSerialPortName] = useState("");
  const [serialBaudRate, setSerialBaudRate] = useState(921600);
  const [serialDataBits, setSerialDataBits] = useState(8);
  const [serialStopBits, setSerialStopBits] = useState(1);
  const [serialParity, setSerialParity] = useState("none");
  const [serialFlowControl, setSerialFlowControl] = useState("none");

  // ── Decoder mode ──────────────────────────────────────────────────────
  const [serialDecoderMode, setSerialDecoderMode] = useState<StreamDecoderMode>("raw");

  // ── Terminal UI state ─────────────────────────────────────────────────
  const [serialTerminalPaused, setSerialTerminalPaused] = useState(false);
  const [serialTerminalAutoScroll, setSerialTerminalAutoScroll] = useState(true);
  const [serialTerminalViewMode, setSerialTerminalViewMode] = useState<"text" | "hex" | "mixed">("text");
  const [serialShowTimestamp, setSerialShowTimestamp] = useState(false);
  const [serialTxInput, setSerialTxInput] = useState("");
  const [serialTxMode, setSerialTxMode] = useState<"text" | "hex">("text");
  const [serialAppendNewline, setSerialAppendNewline] = useState<"none" | "lf" | "crlf">("crlf");

  return {
    serialPorts, setSerialPorts,
    serialStatus, setSerialStatus,
    serialPortName, setSerialPortName,
    serialBaudRate, setSerialBaudRate,
    serialDataBits, setSerialDataBits,
    serialStopBits, setSerialStopBits,
    serialParity, setSerialParity,
    serialFlowControl, setSerialFlowControl,
    serialDecoderMode, setSerialDecoderMode,
    serialTerminalPaused, setSerialTerminalPaused,
    serialTerminalAutoScroll, setSerialTerminalAutoScroll,
    serialTerminalViewMode, setSerialTerminalViewMode,
    serialShowTimestamp, setSerialShowTimestamp,
    serialTxInput, setSerialTxInput,
    serialTxMode, setSerialTxMode,
    serialAppendNewline, setSerialAppendNewline,
  };
}
