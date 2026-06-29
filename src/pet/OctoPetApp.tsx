import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { octopetGetPosition, octopetSetPosition } from "../app/tauriApi";

type PetMood =
  | "wandering"
  | "debugging"
  | "breakpoint"
  | "error"
  | "writing"
  | "receiving"
  | "mcp"
  | "stepping"
  | "resetting"
  | "reading"
  | "serial"
  | "dragging";

interface PetStatusEvent {
  mood?: PetMood;
  label?: string;
  ttlMs?: number;
}

interface PetMotion {
  dragX: number;
  dragY: number;
  lookX: number;
  lookY: number;
}

const MOOD_LABEL: Record<PetMood, string> = {
  wandering: "wandering",
  debugging: "debugging",
  breakpoint: "breakpoint hit",
  error: "error",
  writing: "writing variable",
  receiving: "receiving data",
  mcp: "bridge ready",
  stepping: "step over",
  resetting: "reset target",
  reading: "reading memory",
  serial: "reading stream",
  dragging: "following cursor",
};

const IDLE_LABELS = ["wandering", "scratching head", "waiting for work", "desk patrol"];
const STREAM_LABELS = ["reading stream", "logging samples", "decoding frames", "turning pages"];

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function moodPriority(mood: PetMood): number {
  switch (mood) {
    case "dragging": return 100;
    case "error": return 95;
    case "breakpoint": return 88;
    case "resetting": return 82;
    case "writing": return 74;
    case "stepping": return 68;
    case "debugging": return 58;
    case "reading": return 56;
    case "mcp": return 50;
    case "receiving": return 34;
    case "serial": return 30;
    case "wandering": return 0;
  }
}

function moodFromLog(line: string): PetStatusEvent | null {
  const lower = line.toLowerCase();
  if (lower.includes("breakpoint") || lower.includes("reason=\"breakpoint-hit\"")) {
    if (lower.includes("delete")) return { mood: "debugging", label: "delete breakpoint", ttlMs: 2400 };
    if (lower.includes("insert") || lower.includes("set breakpoint")) return { mood: "debugging", label: "set breakpoint", ttlMs: 2400 };
    return { mood: "breakpoint", label: "breakpoint hit", ttlMs: 3200 };
  }
  if (lower.includes("error") || lower.includes("^error")) {
    return { mood: "error", label: lower.includes("timeout") ? "gdb timeout" : undefined, ttlMs: 3600 };
  }
  if (lower.includes("timeout")) {
    return { mood: "error", label: "gdb timeout", ttlMs: 4200 };
  }
  if (lower.includes("tuning_write_and_observe") || lower.includes("write+observe")) {
    return { mood: "writing", label: "writing and observing", ttlMs: 2800 };
  }
  if (lower.includes("tuning_step_response") || lower.includes("step response")) {
    return { mood: "writing", label: "analyzing response", ttlMs: 3000 };
  }
  if (lower.includes("telemetry_start_capture") || lower.includes("capture telemetry")) {
    return { mood: "receiving", label: "capturing telemetry", ttlMs: 2600 };
  }
  if (lower.includes("telemetry_get_history")) {
    return { mood: "reading", label: "reading history", ttlMs: 2000 };
  }
  if (lower.includes("telemetry_find_series") || lower.includes("telemetry_suggest_series")) {
    return { mood: "reading", label: "finding telemetry", ttlMs: 1800 };
  }
  if (lower.includes("session_health") || lower.includes("health check")) {
    return { mood: "mcp", label: "checking health", ttlMs: 1800 };
  }
  if (lower.includes("exec-next") || lower.includes("step over")) {
    return { mood: "stepping", label: "step over", ttlMs: 2200 };
  }
  if (lower.includes("exec-step") || lower.includes("step into")) {
    return { mood: "stepping", label: "step into", ttlMs: 2200 };
  }
  if (lower.includes("exec-finish") || lower.includes("step out")) {
    return { mood: "stepping", label: "step out", ttlMs: 2200 };
  }
  if (lower.includes("reset halt")) {
    return { mood: "resetting", label: "reset halt", ttlMs: 2800 };
  }
  if (lower.includes("reset run")) {
    return { mood: "resetting", label: "reset run", ttlMs: 2600 };
  }
  if (lower.includes("exec-interrupt") || lower.includes("ctrl-c")) {
    return { mood: "debugging", label: "pause target", ttlMs: 2400 };
  }
  if (lower.includes("[watch]") || lower.includes("display")) {
    return { mood: "reading", label: "watching vars", ttlMs: 2200 };
  }
  if (lower.includes("*running") || lower.includes("^running")) {
    return { mood: "debugging", label: "target running" };
  }
  if (lower.includes("*stopped") || lower.includes("stopped")) {
    return { mood: "debugging", label: "target stopped" };
  }
  if (lower.includes("data-evaluate") || lower.includes("var-update")) {
    return { mood: "reading", label: "read variable", ttlMs: 1800 };
  }
  if (lower.includes("serial")) {
    return { mood: "receiving", label: "reading stream", ttlMs: 1300 };
  }
  if (
    lower.includes("agent bridge") ||
    lower.includes("mcp server") ||
    lower.includes("mcp status") ||
    lower.includes("mcp proxy")
  ) {
    return { mood: "mcp", label: "bridge ready", ttlMs: 1800 };
  }
  return null;
}

export function OctoPetApp() {
  const [mood, setMood] = useState<PetMood>("wandering");
  const [label, setLabel] = useState(MOOD_LABEL.wandering);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [blink, setBlink] = useState(false);
  const [entering, setEntering] = useState(true);
  const [motion, setMotion] = useState<PetMotion>({ dragX: 0, dragY: 0, lookX: 0, lookY: 0 });
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moodRef = useRef<PetMood>("wandering");
  const busyUntilRef = useRef(0);
  const lastStreamMoodAtRef = useRef(0);
  const streamActiveUntilRef = useRef(0);
  const streamLabelIndexRef = useRef(0);
  const idleLabelIndexRef = useRef(0);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const manualDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; active: boolean } | null>(null);
  const clickSuppressedRef = useRef(false);
  const dragUiTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const applyMood = useCallback((incoming: PetMood, incomingLabel?: string, ttlMs?: number) => {
    const now = Date.now();
    let next = incoming;
    let nextLabel = incomingLabel;
    let nextTtlMs = ttlMs;

    if (next === "serial") {
      const label = (incomingLabel || "").toUpperCase();
      if (label.startsWith("TX")) {
        next = "writing";
        nextLabel = "sending packet";
        nextTtlMs = nextTtlMs ?? 1200;
      } else {
        next = "receiving";
        nextLabel = STREAM_LABELS[streamLabelIndexRef.current % STREAM_LABELS.length];
        streamLabelIndexRef.current += 1;
        nextTtlMs = nextTtlMs ?? 1300;
      }
    }

    if (next === "receiving") {
      streamActiveUntilRef.current = now + 4200;
      if (now - lastStreamMoodAtRef.current < 2200) return;
      lastStreamMoodAtRef.current = now;
      if (!nextLabel || /^RX\b/i.test(nextLabel)) {
        nextLabel = STREAM_LABELS[streamLabelIndexRef.current % STREAM_LABELS.length];
        streamLabelIndexRef.current += 1;
      }
      nextTtlMs = Math.min(nextTtlMs ?? 1300, 1500);
    }

    if (
      streamActiveUntilRef.current > now
      && moodRef.current === "receiving"
      && (next === "wandering" || next === "reading")
    ) {
      return;
    }

    if (
      busyUntilRef.current > now
      && moodPriority(next) < moodPriority(moodRef.current)
    ) {
      return;
    }

    if (resetTimer.current) window.clearTimeout(resetTimer.current);
    moodRef.current = next;
    setMood(next);
    setLabel(nextLabel || MOOD_LABEL[next]);
    if (typeof nextTtlMs === "number") {
      busyUntilRef.current = now + nextTtlMs;
      resetTimer.current = window.setTimeout(() => {
        const timeoutNow = Date.now();
        if (next === "receiving" && streamActiveUntilRef.current > timeoutNow) {
          moodRef.current = "receiving";
          busyUntilRef.current = streamActiveUntilRef.current;
          setMood("receiving");
          setLabel(nextLabel || "reading stream");
          resetTimer.current = window.setTimeout(() => {
            moodRef.current = "wandering";
            busyUntilRef.current = 0;
            setMood("wandering");
            setLabel(IDLE_LABELS[idleLabelIndexRef.current % IDLE_LABELS.length]);
            idleLabelIndexRef.current += 1;
          }, streamActiveUntilRef.current - timeoutNow);
          return;
        }
        moodRef.current = "wandering";
        busyUntilRef.current = 0;
        setMood("wandering");
        setLabel(IDLE_LABELS[idleLabelIndexRef.current % IDLE_LABELS.length]);
        idleLabelIndexRef.current += 1;
      }, nextTtlMs);
    } else {
      busyUntilRef.current = 0;
    }
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => setEntering(false), 620);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    const idleId = window.setInterval(() => {
      if (moodRef.current !== "wandering" || dragging) return;
      idleLabelIndexRef.current += 1;
      setLabel(IDLE_LABELS[idleLabelIndexRef.current % IDLE_LABELS.length]);
    }, 5400);
    return () => window.clearInterval(idleId);
  }, [dragging]);

  useEffect(() => {
    const blinkId = window.setInterval(() => {
      setBlink(true);
      window.setTimeout(() => setBlink(false), 120);
    }, 3600);
    return () => window.clearInterval(blinkId);
  }, []);

  useEffect(() => {
    const cleanups: Array<() => void> = [];
    let cancelled = false;

    listen<PetStatusEvent>("octopet-status", (event) => {
      if (!event.payload?.mood) return;
      applyMood(event.payload.mood, event.payload.label, event.payload.ttlMs);
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else cleanups.push(unlisten);
    });

    listen<{ line?: string; stream?: string }>("gdb-log", (event) => {
      const line = event.payload?.line || "";
      const next = moodFromLog(line);
      if (next?.mood) applyMood(next.mood, next.label, next.ttlMs);
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else cleanups.push(unlisten);
    });

    listen<{ changes?: string[] }>("agent_debug_inspector_state_changed", (event) => {
      const changes = event.payload?.changes || [];
      if (changes.includes("timeline") && moodRef.current === "wandering") applyMood("mcp", "agent activity", 1600);
      else if (changes.includes("target")) applyMood("debugging");
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else cleanups.push(unlisten);
    });

    return () => {
      cancelled = true;
      cleanups.forEach((cleanup) => cleanup());
      if (resetTimer.current) window.clearTimeout(resetTimer.current);
    };
  }, [applyMood]);

  const updateLook = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const lookX = clamp((event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2), -1, 1);
    const lookY = clamp((event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2), -1, 1);
    setMotion((prev) => ({ ...prev, lookX, lookY }));
  }, []);

  const startDrag = useCallback(async (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragStartRef.current = { x: event.clientX, y: event.clientY };
    manualDragRef.current = null;
    clickSuppressedRef.current = false;
    if (dragUiTimerRef.current) window.clearTimeout(dragUiTimerRef.current);
    setDragging(true);
    updateLook(event);
    setMotion((prev) => ({
      ...prev,
      dragX: clamp(prev.lookX * 32, -32, 32),
      dragY: clamp(prev.lookY * 24, -24, 24),
    }));

    try {
      await getCurrentWindow().startDragging();
      clickSuppressedRef.current = true;
      dragUiTimerRef.current = window.setTimeout(() => {
        setDragging(false);
        setMotion((prev) => ({ ...prev, dragX: 0, dragY: 0 }));
      }, 180);
      return;
    } catch (nativeErr) {
      console.warn("[OctoPet] native drag failed, using fallback", nativeErr);
    }

    try {
      const [origX, origY] = await octopetGetPosition();
      manualDragRef.current = {
        startX: event.screenX,
        startY: event.screenY,
        origX,
        origY,
        active: true,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch (err) {
      console.warn("[OctoPet] drag setup failed", err);
      setDragging(false);
      setMotion((prev) => ({ ...prev, dragX: 0, dragY: 0 }));
    }
  }, [updateLook]);

  const moveFallbackDrag = useCallback((event: PointerEvent<HTMLDivElement>) => {
    updateLook(event);
    const drag = manualDragRef.current;
    if (!drag?.active) return;
    const dx = event.screenX - drag.startX;
    const dy = event.screenY - drag.startY;
    setMotion((prev) => ({
      ...prev,
      dragX: clamp(dx, -54, 54),
      dragY: clamp(dy, -42, 42),
      lookX: clamp(dx / 72, -1, 1),
      lookY: clamp(dy / 72, -1, 1),
    }));
    void octopetSetPosition(drag.origX + dx, drag.origY + dy).catch((err) => {
      console.warn("[OctoPet] fallback drag failed", err);
      manualDragRef.current = null;
    });
  }, [updateLook]);

  const finishPointer = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    manualDragRef.current = null;
    if (start) {
      const dx = Math.abs(event.clientX - start.x);
      const dy = Math.abs(event.clientY - start.y);
      clickSuppressedRef.current = dx + dy > 4;
    }
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore missing capture.
    }
    if (dragUiTimerRef.current) window.clearTimeout(dragUiTimerRef.current);
    window.setTimeout(() => {
      setDragging(false);
      setMotion((prev) => ({ ...prev, dragX: 0, dragY: 0 }));
    }, 120);
  }, []);

  const cancelPointer = useCallback((event: PointerEvent<HTMLDivElement>) => {
    dragStartRef.current = null;
    manualDragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore missing capture.
    }
    if (dragUiTimerRef.current) window.clearTimeout(dragUiTimerRef.current);
    setDragging(false);
    setMotion((prev) => ({ ...prev, dragX: 0, dragY: 0 }));
  }, []);

  const activeMood = dragging ? "dragging" : mood;
  const displayLabel = dragging ? MOOD_LABEL.dragging : label;
  const petStyle = useMemo(() => ({
    "--drag-x": motion.dragX.toFixed(2),
    "--drag-y": motion.dragY.toFixed(2),
    "--look-x": motion.lookX.toFixed(3),
    "--look-y": motion.lookY.toFixed(3),
  } as CSSProperties & Record<string, string>), [motion]);

  const className = useMemo(() => [
    "octopet",
    `mood-${activeMood}`,
    hovered ? "is-hovered" : "",
    dragging ? "is-dragging" : "",
    blink ? "is-blinking" : "",
    entering ? "is-entering" : "",
  ].filter(Boolean).join(" "), [activeMood, hovered, dragging, blink, entering]);

  return (
    <main
      className="octopet-stage"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div
        className={className}
        style={petStyle}
        data-tauri-drag-region
        onPointerDown={startDrag}
        onPointerMove={moveFallbackDrag}
        onPointerUp={finishPointer}
        onPointerCancel={cancelPointer}
        onPointerLeave={() => {
          if (!manualDragRef.current?.active) setMotion((prev) => ({ ...prev, lookX: 0, lookY: 0 }));
        }}
        aria-label={`OctoPet ${displayLabel}`}
        role="button"
        tabIndex={0}
      >
        <span className="octopet-shadow" />
        <span className="octopet-body">
          <span className="octopet-prop prop-magnifier" />
          <span className="octopet-prop prop-pencil" />
          <span className="octopet-prop prop-book"><span /></span>
          <span className="octopet-prop prop-gear" />
          <span className="octopet-head">
            <span className="octopet-prop prop-hardhat" />
            <span className="octopet-prop prop-headlamp" />
            <span className="octopet-prop prop-antenna"><span /></span>
            <span className="octopet-prop prop-party" />
            <span className="octopet-eye eye-round left"><span /></span>
            <span className="octopet-eye eye-round right"><span /></span>
            <span className="octopet-eye eye-x left"><span /><span /></span>
            <span className="octopet-eye eye-x right"><span /><span /></span>
            <span className="octopet-eye eye-happy left" />
            <span className="octopet-eye eye-happy right" />
            <span className="octopet-blush left" />
            <span className="octopet-blush right" />
            <span className="octopet-prop prop-bandage"><span /></span>
            <span className="octopet-prop prop-glasses"><span /><span /></span>
            <span className="octopet-prop prop-headphones" />
            <span className="octopet-prop prop-scarf"><span /><span /><span /></span>
          </span>
          <span className="octopet-prop prop-sweat" />
          <span className="octopet-prop prop-alert">!</span>
          <span className="octopet-prop prop-zzz">z</span>
          <span className="octopet-prop prop-boots"><span /><span /></span>
          <span className="octopet-prop prop-confetti"><span /><span /><span /><span /></span>
          <span className="octopet-prop prop-sparkle"><span>+</span><span>+</span></span>
          <span className="octopet-tentacle tentacle-1"><span /></span>
          <span className="octopet-tentacle tentacle-2"><span /></span>
          <span className="octopet-tentacle tentacle-3"><span /></span>
          <span className="octopet-tentacle tentacle-4"><span /></span>
          <span className="octopet-tentacle tentacle-5"><span /></span>
        </span>
        <span className="octopet-label">{displayLabel}</span>
      </div>
    </main>
  );
}
