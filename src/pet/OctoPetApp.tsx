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
  mcp: "agent linked",
  stepping: "step over",
  resetting: "reset target",
  reading: "reading memory",
  serial: "serial traffic",
  dragging: "following cursor",
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function moodFromLog(line: string): PetStatusEvent | null {
  const lower = line.toLowerCase();
  if (lower.includes("breakpoint") || lower.includes("reason=\"breakpoint-hit\"")) {
    if (lower.includes("delete")) return { mood: "debugging", label: "delete breakpoint", ttlMs: 2400 };
    if (lower.includes("insert") || lower.includes("set breakpoint")) return { mood: "debugging", label: "set breakpoint", ttlMs: 2400 };
    return { mood: "breakpoint", label: "breakpoint hit", ttlMs: 3200 };
  }
  if (lower.includes("error") || lower.includes("^error")) {
    return { mood: "error", ttlMs: 3600 };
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
    return { mood: "serial", label: "serial traffic", ttlMs: 1800 };
  }
  if (lower.includes("gdb") || lower.includes("mcp")) {
    return { mood: "mcp" };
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
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const manualDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; active: boolean } | null>(null);
  const clickSuppressedRef = useRef(false);
  const dragUiTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const applyMood = useCallback((next: PetMood, nextLabel?: string, ttlMs?: number) => {
    if (resetTimer.current) window.clearTimeout(resetTimer.current);
    setMood(next);
    setLabel(nextLabel || MOOD_LABEL[next]);
    if (typeof ttlMs === "number") {
      resetTimer.current = window.setTimeout(() => {
        setMood("wandering");
        setLabel(MOOD_LABEL.wandering);
      }, ttlMs);
    }
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => setEntering(false), 620);
    return () => window.clearTimeout(id);
  }, []);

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
      if (changes.includes("timeline")) applyMood("mcp");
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
        <span className="octopet-pixel">
          <span className="octopet-head">
            <span className="octopet-highlight" />
            <span className="octopet-eye left" />
            <span className="octopet-eye right" />
            <span className="octopet-status-mark" />
          </span>
          <span className="octopet-costume" aria-hidden="true">
            <span className="pet-prop prop-cap" />
            <span className="pet-prop prop-glasses"><span /><span /></span>
            <span className="pet-prop prop-book"><span /></span>
            <span className="pet-prop prop-pencil" />
            <span className="pet-prop prop-alert">!</span>
            <span className="pet-prop prop-sweat" />
            <span className="pet-prop prop-antenna"><span /><span /></span>
            <span className="pet-prop prop-wrench" />
            <span className="pet-prop prop-flag" />
            <span className="pet-prop prop-chip"><span /><span /></span>
          </span>
          <span className="octopet-tentacle tentacle-left" />
          <span className="octopet-tentacle tentacle-mid-left" />
          <span className="octopet-tentacle tentacle-mid-right" />
          <span className="octopet-tentacle tentacle-right" />
        </span>
        <span className="octopet-pixels" aria-hidden="true">
          <span className="spark s1" /><span className="spark s2" /><span className="spark s3" />
        </span>
        <span className="octopet-label">{displayLabel}</span>
      </div>
    </main>
  );
}
