import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import "./octopet.css";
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
  | "dragging"
  | "celebrating"
  | "sleeping";

type PetInteraction =
  | "none"
  | "pet"
  | "wave"
  | "curious"
  | "bounce"
  | "stretch"
  | "sleepy"
  | "celebrate"
  | "typing"
  | "watching"
  | "coffee"
  | "repair"
  | "music"
  | "painting";

type InteractionPhase = "idle" | "entering" | "active" | "leaving" | "settling";

interface PetStatusEvent {
  mood?: PetMood;
  label?: string;
  ttlMs?: number;
}

interface PetMotion {
  lookX: number;
  lookY: number;
}

interface SpringChannel {
  value: number;
  velocity: number;
}

interface DragPhysics {
  x: SpringChannel;
  y: SpringChannel;
  rotate: SpringChannel;
  stretch: SpringChannel;
  tailY: SpringChannel;
  swing: SpringChannel;
  tipSwing: SpringChannel;
}

interface DragPhysicsTarget {
  x: number;
  y: number;
  rotate: number;
  stretch: number;
  tailY: number;
  swing: number;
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
  celebrating: "tests passed",
  sleeping: "idle patrol",
};

const IDLE_LABELS = ["wandering", "looking around", "waiting for work", "desk patrol", "keeping watch"];
const STREAM_LABELS = ["reading stream", "logging samples", "decoding frames", "turning pages"];
const PLAYFUL_ACTIONS: Exclude<PetInteraction, "none" | "sleepy" | "celebrate">[] = [
  "pet",
  "wave",
  "curious",
  "bounce",
  "stretch",
  "typing",
  "music",
  "painting",
  "coffee",
  "watching",
  "repair",
];
const IDLE_ACTIONS: Exclude<PetInteraction, "none" | "pet" | "bounce" | "celebrate">[] = [
  "curious",
  "typing",
  "coffee",
  "painting",
  "watching",
  "repair",
  "music",
  "stretch",
  "wave",
  "sleepy",
];
const INTERACTION_LABEL: Record<Exclude<PetInteraction, "none">, string> = {
  pet: "hello there",
  wave: "hello!",
  curious: "what are we building?",
  bounce: "ready!",
  stretch: "stretching",
  sleepy: "tiny break",
  celebrate: "nice!",
  typing: "typing a tiny patch",
  watching: "signal break",
  coffee: "coffee compile",
  repair: "bench repair",
  music: "focus playlist",
  painting: "drawing a waveform",
};

const INTERACTION_DURATION: Record<Exclude<PetInteraction, "none">, number> = {
  pet: 1050,
  wave: 1700,
  curious: 1800,
  bounce: 1250,
  stretch: 1800,
  sleepy: 4200,
  celebrate: 2500,
  typing: 4300,
  watching: 4800,
  coffee: 3600,
  repair: 4400,
  music: 3900,
  painting: 4500,
};

const ACTION_TRANSITION_MS = 220;
const ACTION_SETTLE_MS = 240;
const MOOD_TRANSITION_MS = 260;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const PET_BODY_WIDTH = 104;
const PET_BODY_HEIGHT = 100;
const PET_BODY_TOP = 24;
const createSpringChannel = (): SpringChannel => ({ value: 0, velocity: 0 });
const createDragPhysics = (): DragPhysics => ({
  x: createSpringChannel(),
  y: createSpringChannel(),
  rotate: createSpringChannel(),
  stretch: createSpringChannel(),
  tailY: createSpringChannel(),
  swing: createSpringChannel(),
  tipSwing: createSpringChannel(),
});
const ZERO_DRAG_TARGET: DragPhysicsTarget = {
  x: 0,
  y: 0,
  rotate: 0,
  stretch: 0,
  tailY: 0,
  swing: 0,
};

function stepSpring(
  channel: SpringChannel,
  target: number,
  dt: number,
  stiffness = 180,
  damping = 20,
) {
  channel.velocity += (target - channel.value) * stiffness * dt;
  channel.velocity *= Math.exp(-damping * dt);
  channel.value += channel.velocity * dt;
}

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
    case "celebrating": return 24;
    case "sleeping": return 1;
    case "wandering": return 0;
  }
}

function moodFromLog(line: string): PetStatusEvent | null {
  const lower = line.toLowerCase();
  if (
    lower.includes("test result: ok")
    || lower.includes("tests passed")
    || lower.includes("build succeeded")
    || lower.includes("verification passed")
  ) {
    return { mood: "celebrating", label: "tests passed", ttlMs: 3200 };
  }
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
  const [settling, setSettling] = useState(false);
  const [blink, setBlink] = useState(false);
  const [interaction, setInteraction] = useState<PetInteraction>("none");
  const [interactionPhase, setInteractionPhase] = useState<InteractionPhase>("idle");
  const [interactionLabel, setInteractionLabel] = useState("");
  const [moodEntering, setMoodEntering] = useState(false);
  const [entering, setEntering] = useState(true);
  const [motion, setMotion] = useState<PetMotion>({ lookX: 0, lookY: 0 });
  const petRef = useRef<HTMLDivElement | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interactionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interactionTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moodTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moodRef = useRef<PetMood>("wandering");
  const interactionRef = useRef<PetInteraction>("none");
  const interactionSessionRef = useRef(0);
  const hoveredRef = useRef(false);
  const draggingRef = useRef(false);
  const settlingRef = useRef(false);
  const dragPhysicsRef = useRef<DragPhysics>(createDragPhysics());
  const dragTargetRef = useRef<DragPhysicsTarget>({ ...ZERO_DRAG_TARGET });
  const dragPhysicsFrameRef = useRef<number | null>(null);
  const lastPhysicsFrameAtRef = useRef(0);
  const lastWindowMoveRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const dragSessionRef = useRef(0);
  const pointerActiveRef = useRef(false);
  const busyUntilRef = useRef(0);
  const lastStreamMoodAtRef = useRef(0);
  const streamActiveUntilRef = useRef(0);
  const streamLabelIndexRef = useRef(0);
  const idleLabelIndexRef = useRef(0);
  const idleActionIndexRef = useRef(Math.floor(Math.random() * IDLE_ACTIONS.length));
  const playfulActionIndexRef = useRef(Math.floor(Math.random() * PLAYFUL_ACTIONS.length));
  const touchCountRef = useRef(0);
  const lastUserInputAtRef = useRef(Date.now());
  const lastHoverReactionAtRef = useRef(0);
  const dragStartRef = useRef<{
    clientX: number;
    clientY: number;
    screenX: number;
    screenY: number;
  } | null>(null);
  const nativeDragStartedRef = useRef(false);
  const manualDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; active: boolean } | null>(null);
  const clickSuppressedRef = useRef(false);
  const dragUiTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearInteraction = useCallback(() => {
    interactionSessionRef.current += 1;
    if (interactionTimerRef.current) window.clearTimeout(interactionTimerRef.current);
    if (interactionTransitionTimerRef.current) window.clearTimeout(interactionTransitionTimerRef.current);
    interactionTimerRef.current = null;
    interactionTransitionTimerRef.current = null;
    interactionRef.current = "none";
    setInteraction("none");
    setInteractionPhase("idle");
    setInteractionLabel("");
  }, []);

  const runInteraction = useCallback((next: Exclude<PetInteraction, "none">, nextLabel?: string, ttlMs?: number) => {
    if (interactionTimerRef.current) window.clearTimeout(interactionTimerRef.current);
    if (interactionTransitionTimerRef.current) window.clearTimeout(interactionTransitionTimerRef.current);
    interactionTimerRef.current = null;
    interactionTransitionTimerRef.current = null;
    const duration = ttlMs ?? INTERACTION_DURATION[next];
    const session = interactionSessionRef.current + 1;
    interactionSessionRef.current = session;

    const settleToIdle = () => {
      if (interactionSessionRef.current !== session) return;
      interactionRef.current = "none";
      setInteraction("none");
      setInteractionLabel("");
      setInteractionPhase("settling");
      interactionTransitionTimerRef.current = window.setTimeout(() => {
        if (interactionSessionRef.current !== session) return;
        setInteractionPhase("idle");
        interactionTransitionTimerRef.current = null;
      }, ACTION_SETTLE_MS);
    };

    const leaveInteraction = () => {
      if (interactionSessionRef.current !== session) return;
      interactionTimerRef.current = null;
      setInteractionPhase("leaving");
      interactionTransitionTimerRef.current = window.setTimeout(
        settleToIdle,
        ACTION_TRANSITION_MS,
      );
    };

    const activateInteraction = () => {
      if (interactionSessionRef.current !== session) return;
      interactionRef.current = next;
      setInteraction(next);
      setInteractionLabel(nextLabel || INTERACTION_LABEL[next]);
      setInteractionPhase("entering");
      interactionTransitionTimerRef.current = window.setTimeout(() => {
        if (interactionSessionRef.current !== session) return;
        setInteractionPhase("active");
        interactionTransitionTimerRef.current = null;
        interactionTimerRef.current = window.setTimeout(leaveInteraction, duration);
      }, ACTION_TRANSITION_MS);
    };

    if (interactionRef.current !== "none") {
      setInteractionPhase("leaving");
      interactionTransitionTimerRef.current = window.setTimeout(
        activateInteraction,
        ACTION_TRANSITION_MS,
      );
    } else {
      activateInteraction();
    }
  }, []);

  const transitionToMood = useCallback((next: PetMood) => {
    const changed = moodRef.current !== next;
    moodRef.current = next;
    setMood(next);
    if (!changed) return;
    if (moodTransitionTimerRef.current) window.clearTimeout(moodTransitionTimerRef.current);
    setMoodEntering(true);
    moodTransitionTimerRef.current = window.setTimeout(() => {
      setMoodEntering(false);
      moodTransitionTimerRef.current = null;
    }, MOOD_TRANSITION_MS);
  }, []);

  const writeDragPhysics = useCallback(() => {
    const element = petRef.current;
    if (!element) return;
    const physics = dragPhysicsRef.current;
    element.style.setProperty("--drag-x", physics.x.value.toFixed(3));
    element.style.setProperty("--drag-y", physics.y.value.toFixed(3));
    element.style.setProperty("--drag-rotate", physics.rotate.value.toFixed(3));
    element.style.setProperty("--drag-stretch", physics.stretch.value.toFixed(4));
    element.style.setProperty("--drag-tail-y", physics.tailY.value.toFixed(4));
    element.style.setProperty("--drag-swing", physics.swing.value.toFixed(3));
    element.style.setProperty("--drag-tip-swing", physics.tipSwing.value.toFixed(3));
  }, []);

  const ensureDragPhysicsLoop = useCallback(() => {
    if (dragPhysicsFrameRef.current !== null) return;
    lastPhysicsFrameAtRef.current = performance.now();

    const tick = (now: number) => {
      const dt = clamp((now - lastPhysicsFrameAtRef.current) / 1000, 0.001, 0.034);
      lastPhysicsFrameAtRef.current = now;
      const physics = dragPhysicsRef.current;
      const target = dragTargetRef.current;

      stepSpring(physics.x, target.x, dt, 145, 16.5);
      stepSpring(physics.y, target.y, dt, 160, 18);
      stepSpring(physics.rotate, target.rotate, dt, 135, 15.5);
      stepSpring(physics.stretch, target.stretch, dt, 220, 22);
      stepSpring(physics.tailY, target.tailY, dt, 120, 14);
      stepSpring(physics.swing, target.swing, dt, 112, 12.5);
      stepSpring(physics.tipSwing, physics.swing.value, dt, 76, 9.8);
      writeDragPhysics();

      const channels = Object.values(physics);
      const targetAtRest = Object.values(target).every((value) => Math.abs(value) < 0.001);
      const physicsAtRest = channels.every(
        (channel) => Math.abs(channel.value) < 0.025 && Math.abs(channel.velocity) < 0.3,
      );
      if (targetAtRest && physicsAtRest) {
        for (const channel of channels) {
          channel.value = 0;
          channel.velocity = 0;
        }
        writeDragPhysics();
        petRef.current?.style.setProperty("--drag-origin-x", "50%");
        petRef.current?.style.setProperty("--drag-origin-y", "78%");
        dragPhysicsFrameRef.current = null;
        if (settlingRef.current) {
          settlingRef.current = false;
          setSettling(false);
        }
        return;
      }

      dragPhysicsFrameRef.current = window.requestAnimationFrame(tick);
    };

    dragPhysicsFrameRef.current = window.requestAnimationFrame(tick);
  }, [writeDragPhysics]);

  const beginDragSettle = useCallback(() => {
    dragTargetRef.current = { ...ZERO_DRAG_TARGET };
    const element = petRef.current;
    if (element) {
      element.style.setProperty("--drag-look-x", "0");
      element.style.setProperty("--drag-look-y", "0");
    }
    if (draggingRef.current) {
      draggingRef.current = false;
      setDragging(false);
    }
    if (!settlingRef.current) {
      settlingRef.current = true;
      setSettling(true);
    }
    ensureDragPhysicsLoop();
  }, [ensureDragPhysicsLoop]);

  const pushDragVelocity = useCallback((frameDx: number, frameDy: number) => {
    const speed = Math.hypot(frameDx, frameDy);
    dragTargetRef.current = {
      x: clamp(-frameDx * 1.18, -25, 25),
      y: clamp(-frameDy * 0.78, -18, 18),
      rotate: clamp(-frameDx * 0.86, -15, 15),
      stretch: clamp(speed * 0.013, 0, 0.16),
      tailY: clamp(-frameDy * 0.018, -0.16, 0.18),
      // A downward tentacle rotates positively to trail left when the window moves right.
      swing: clamp(frameDx * 2.75, -42, 42),
    };
    const element = petRef.current;
    if (element) {
      element.style.setProperty("--drag-look-x", clamp(frameDx / 10, -1, 1).toFixed(3));
      element.style.setProperty("--drag-look-y", clamp(frameDy / 10, -1, 1).toFixed(3));
    }
    if (settlingRef.current) {
      settlingRef.current = false;
      setSettling(false);
    }
    if (!draggingRef.current) {
      draggingRef.current = true;
      setDragging(true);
    }
    ensureDragPhysicsLoop();
  }, [ensureDragPhysicsLoop]);

  const scheduleDragSettle = useCallback((delay = 190) => {
    if (dragUiTimerRef.current) window.clearTimeout(dragUiTimerRef.current);
    dragUiTimerRef.current = window.setTimeout(beginDragSettle, delay);
  }, [beginDragSettle]);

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
    if (next !== "wandering" && next !== "sleeping") clearInteraction();
    transitionToMood(next);
    setLabel(nextLabel || MOOD_LABEL[next]);
    if (typeof nextTtlMs === "number") {
      busyUntilRef.current = now + nextTtlMs;
      resetTimer.current = window.setTimeout(() => {
        const timeoutNow = Date.now();
        if (next === "receiving" && streamActiveUntilRef.current > timeoutNow) {
          busyUntilRef.current = streamActiveUntilRef.current;
          transitionToMood("receiving");
          setLabel(nextLabel || "reading stream");
          resetTimer.current = window.setTimeout(() => {
            busyUntilRef.current = 0;
            transitionToMood("wandering");
            setLabel(IDLE_LABELS[idleLabelIndexRef.current % IDLE_LABELS.length]);
            idleLabelIndexRef.current += 1;
          }, streamActiveUntilRef.current - timeoutNow);
          return;
        }
        busyUntilRef.current = 0;
        transitionToMood("wandering");
        setLabel(IDLE_LABELS[idleLabelIndexRef.current % IDLE_LABELS.length]);
        idleLabelIndexRef.current += 1;
      }, nextTtlMs);
    } else {
      busyUntilRef.current = 0;
    }
  }, [clearInteraction, transitionToMood]);

  useEffect(() => {
    const id = window.setTimeout(() => setEntering(false), 620);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleIdleAction = () => {
      const delay = 5200 + Math.round(Math.random() * 3800);
      idleTimer = window.setTimeout(() => {
        if (
          !document.hidden
          && moodRef.current === "wandering"
          && interactionRef.current === "none"
          && !hoveredRef.current
          && !draggingRef.current
        ) {
          const idleFor = Date.now() - lastUserInputAtRef.current;
          const index = idleActionIndexRef.current % IDLE_ACTIONS.length;
          let action = IDLE_ACTIONS[index];
          idleActionIndexRef.current += 1;
          if (action === "sleepy" && idleFor < 18_000) action = "curious";

          idleLabelIndexRef.current += 1;
          setLabel(IDLE_LABELS[idleLabelIndexRef.current % IDLE_LABELS.length]);
          runInteraction(
            action,
            action === "sleepy" ? "idle patrol" : undefined,
            INTERACTION_DURATION[action],
          );
        }
        if (!cancelled) scheduleIdleAction();
      }, delay);
    };

    scheduleIdleAction();
    return () => {
      cancelled = true;
      if (idleTimer) window.clearTimeout(idleTimer);
    };
  }, [runInteraction]);

  useEffect(() => {
    let cancelled = false;
    let blinkTimer: ReturnType<typeof setTimeout> | null = null;
    let reopenTimer: ReturnType<typeof setTimeout> | null = null;
    let doubleBlinkTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleBlink = () => {
      blinkTimer = window.setTimeout(() => {
        setBlink(true);
        reopenTimer = window.setTimeout(() => {
          setBlink(false);
          if (Math.random() < 0.24) {
            doubleBlinkTimer = window.setTimeout(() => {
              setBlink(true);
              reopenTimer = window.setTimeout(() => setBlink(false), 90);
            }, 120);
          }
          if (!cancelled) scheduleBlink();
        }, 110);
      }, 1800 + Math.round(Math.random() * 3000));
    };

    scheduleBlink();
    return () => {
      cancelled = true;
      if (blinkTimer) window.clearTimeout(blinkTimer);
      if (reopenTimer) window.clearTimeout(reopenTimer);
      if (doubleBlinkTimer) window.clearTimeout(doubleBlinkTimer);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    let scaleFactor = 1;
    const currentWindow = getCurrentWindow();

    void Promise.all([
      currentWindow.scaleFactor().catch(() => 1),
      currentWindow.outerPosition().catch(() => null),
    ]).then(([scale, position]) => {
      if (cancelled) return;
      if (Number.isFinite(scale) && scale > 0) scaleFactor = scale;
      if (position) {
        lastWindowMoveRef.current = {
          x: position.x / scaleFactor,
          y: position.y / scaleFactor,
          at: performance.now(),
        };
      }
    });

    void currentWindow.onMoved(({ payload }) => {
      const now = performance.now();
      const point = { x: payload.x / scaleFactor, y: payload.y / scaleFactor, at: now };
      const previous = lastWindowMoveRef.current;
      lastWindowMoveRef.current = point;
      if (
        !nativeDragStartedRef.current
        && !manualDragRef.current?.active
        && !draggingRef.current
      ) {
        return;
      }
      if (nativeDragStartedRef.current || manualDragRef.current?.active) {
        clickSuppressedRef.current = true;
      }
      if (previous) {
        const elapsed = clamp(now - previous.at, 5, 80);
        const frameScale = 16.667 / elapsed;
        pushDragVelocity(
          (point.x - previous.x) * frameScale,
          (point.y - previous.y) * frameScale,
        );
      }
      scheduleDragSettle(210);
    }).then((cleanup) => {
      if (cancelled) cleanup();
      else unlisten = cleanup;
    }).catch((error) => {
      console.warn("[OctoPet] window movement listener unavailable", error);
    });

    return () => {
      cancelled = true;
      unlisten?.();
      if (dragUiTimerRef.current) window.clearTimeout(dragUiTimerRef.current);
      if (dragPhysicsFrameRef.current !== null) {
        window.cancelAnimationFrame(dragPhysicsFrameRef.current);
        dragPhysicsFrameRef.current = null;
      }
    };
  }, [pushDragVelocity, scheduleDragSettle]);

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

    const applyMoodFromGdbBatch = (batch: Array<{ line?: string; stream?: string }>) => {
      for (const entry of batch) {
        const line = entry?.line || "";
        const next = moodFromLog(line);
        if (next?.mood) {
          applyMood(next.mood, next.label, next.ttlMs);
          break; // only react to the first mood-triggering line per batch
        }
      }
    };

    listen<{ line?: string; stream?: string }[]>("gdb-log-batch", (event) => {
      applyMoodFromGdbBatch(event.payload || []);
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else cleanups.push(unlisten);
    });

    listen<{ line?: string; stream?: string }>("gdb-log", (event) => {
      applyMoodFromGdbBatch([event.payload || {}]);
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
      if (interactionTimerRef.current) window.clearTimeout(interactionTimerRef.current);
      if (interactionTransitionTimerRef.current) window.clearTimeout(interactionTransitionTimerRef.current);
      if (moodTransitionTimerRef.current) window.clearTimeout(moodTransitionTimerRef.current);
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
      if (dragUiTimerRef.current) window.clearTimeout(dragUiTimerRef.current);
    };
  }, [applyMood]);

  const updateLook = useCallback((event: PointerEvent<HTMLDivElement>) => {
    lastUserInputAtRef.current = Date.now();
    const rect = event.currentTarget.getBoundingClientRect();
    const lookX = clamp((event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2), -1, 1);
    const lookY = clamp((event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2), -1, 1);
    setMotion((prev) => ({ ...prev, lookX, lookY }));
  }, []);

  const reactToTouch = useCallback((forceCelebrate = false) => {
    lastUserInputAtRef.current = Date.now();
    if (forceCelebrate) {
      runInteraction("celebrate", "good to see you!", 2600);
      return;
    }

    if (moodPriority(moodRef.current) >= moodPriority("serial")) {
      runInteraction(
        "pet",
        moodRef.current === "error" ? "I noticed it too" : "still working",
        950,
      );
      return;
    }

    touchCountRef.current += 1;
    if (touchCountRef.current % 7 === 0) {
      runInteraction("celebrate", "high five!", 2400);
      return;
    }
    const nextIndex = playfulActionIndexRef.current;
    playfulActionIndexRef.current += 1;
    const next = PLAYFUL_ACTIONS[nextIndex % PLAYFUL_ACTIONS.length];
    runInteraction(next);
  }, [runInteraction]);

  const startDrag = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const rect = event.currentTarget.getBoundingClientRect();
    const bodyLeft = (rect.width - PET_BODY_WIDTH) / 2;
    const originX = clamp(
      ((event.clientX - rect.left - bodyLeft) / PET_BODY_WIDTH) * 100,
      8,
      92,
    );
    const originY = clamp(
      ((event.clientY - rect.top - PET_BODY_TOP) / PET_BODY_HEIGHT) * 100,
      6,
      96,
    );
    event.currentTarget.style.setProperty("--drag-origin-x", `${originX.toFixed(2)}%`);
    event.currentTarget.style.setProperty("--drag-origin-y", `${originY.toFixed(2)}%`);
    const start = {
      clientX: event.clientX,
      clientY: event.clientY,
      screenX: event.screenX,
      screenY: event.screenY,
    };
    dragStartRef.current = start;
    pointerActiveRef.current = true;
    nativeDragStartedRef.current = true;
    manualDragRef.current = null;
    clickSuppressedRef.current = false;
    const dragSession = dragSessionRef.current + 1;
    dragSessionRef.current = dragSession;
    if (dragUiTimerRef.current) window.clearTimeout(dragUiTimerRef.current);
    clearInteraction();
    updateLook(event);

    const dragElement = event.currentTarget;
    void getCurrentWindow().startDragging()
      .then(() => {
        if (dragSession !== dragSessionRef.current) return;
        const wasDrag = clickSuppressedRef.current || draggingRef.current;
        pointerActiveRef.current = false;
        nativeDragStartedRef.current = false;
        dragStartRef.current = null;
        manualDragRef.current = null;
        clickSuppressedRef.current = false;
        if (wasDrag) {
          beginDragSettle();
        } else {
          dragElement.style.setProperty("--drag-origin-x", "50%");
          dragElement.style.setProperty("--drag-origin-y", "78%");
          reactToTouch();
        }
      })
      .catch(async (nativeErr) => {
        if (dragSession !== dragSessionRef.current) return;
        nativeDragStartedRef.current = false;
        console.warn("[OctoPet] native drag failed, using fallback", nativeErr);
        const currentStart = dragStartRef.current;
        if (!currentStart || !pointerActiveRef.current) {
          dragStartRef.current = null;
          dragElement.style.setProperty("--drag-origin-x", "50%");
          dragElement.style.setProperty("--drag-origin-y", "78%");
          if (!clickSuppressedRef.current) reactToTouch();
          clickSuppressedRef.current = false;
          return;
        }
        try {
          const [origX, origY] = await octopetGetPosition();
          if (dragSession !== dragSessionRef.current || !pointerActiveRef.current) return;
          manualDragRef.current = {
            startX: currentStart.screenX,
            startY: currentStart.screenY,
            origX,
            origY,
            active: true,
          };
          dragElement.setPointerCapture(event.pointerId);
        } catch (err) {
          console.warn("[OctoPet] drag setup failed", err);
          beginDragSettle();
        }
      });
  }, [beginDragSettle, clearInteraction, reactToTouch, updateLook]);

  const moveFallbackDrag = useCallback((event: PointerEvent<HTMLDivElement>) => {
    updateLook(event);
    const drag = manualDragRef.current;
    if (drag?.active) {
      const dx = event.screenX - drag.startX;
      const dy = event.screenY - drag.startY;
      if (Math.hypot(dx, dy) >= 3) clickSuppressedRef.current = true;
      setMotion(() => ({
        lookX: clamp(dx / 72, -1, 1),
        lookY: clamp(dy / 72, -1, 1),
      }));
      void octopetSetPosition(drag.origX + dx, drag.origY + dy).catch((err) => {
        console.warn("[OctoPet] fallback drag failed", err);
        manualDragRef.current = null;
      });
      return;
    }
  }, [updateLook]);

  const finishPointer = useCallback((event: PointerEvent<HTMLDivElement>) => {
    pointerActiveRef.current = false;
    if (nativeDragStartedRef.current) return;
    const start = dragStartRef.current;
    const wasDrag = clickSuppressedRef.current;
    dragStartRef.current = null;
    nativeDragStartedRef.current = false;
    manualDragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore missing capture.
    }
    if (dragUiTimerRef.current) window.clearTimeout(dragUiTimerRef.current);

    if (start && !wasDrag) {
      event.currentTarget.style.setProperty("--drag-origin-x", "50%");
      event.currentTarget.style.setProperty("--drag-origin-y", "78%");
      const dx = event.clientX - start.clientX;
      const dy = event.clientY - start.clientY;
      if (Math.hypot(dx, dy) < 7) reactToTouch();
    } else if (wasDrag) {
      beginDragSettle();
    }
    clickSuppressedRef.current = false;
  }, [beginDragSettle, reactToTouch]);

  const cancelPointer = useCallback((event: PointerEvent<HTMLDivElement>) => {
    pointerActiveRef.current = false;
    if (nativeDragStartedRef.current) return;
    dragStartRef.current = null;
    nativeDragStartedRef.current = false;
    manualDragRef.current = null;
    clickSuppressedRef.current = false;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore missing capture.
    }
    if (dragUiTimerRef.current) window.clearTimeout(dragUiTimerRef.current);
    if (draggingRef.current || settlingRef.current) beginDragSettle();
    else {
      event.currentTarget.style.setProperty("--drag-origin-x", "50%");
      event.currentTarget.style.setProperty("--drag-origin-y", "78%");
    }
  }, [beginDragSettle]);

  const handleMouseEnter = useCallback(() => {
    const now = Date.now();
    hoveredRef.current = true;
    setHovered(true);
    lastUserInputAtRef.current = now;
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    if (now - lastHoverReactionAtRef.current < 6000) return;
    hoverTimerRef.current = window.setTimeout(() => {
      if (
        hoveredRef.current
        && moodRef.current === "wandering"
        && interactionRef.current === "none"
      ) {
        lastHoverReactionAtRef.current = Date.now();
        runInteraction("curious", "oh, hello", 1450);
      }
    }, 520);
  }, [runInteraction]);

  const handleMouseLeave = useCallback(() => {
    hoveredRef.current = false;
    setHovered(false);
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
    if (!manualDragRef.current?.active && !dragStartRef.current) {
      setMotion((prev) => ({ ...prev, lookX: 0, lookY: 0 }));
    }
  }, []);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    reactToTouch();
  }, [reactToTouch]);

  const handleDoubleClick = useCallback(() => {
    reactToTouch(true);
  }, [reactToTouch]);

  const activeMood = dragging ? "dragging" : mood;
  const displayLabel = dragging
    ? MOOD_LABEL.dragging
    : interaction !== "none"
      ? interactionLabel
      : label;
  const petStyle = useMemo(() => ({
    "--look-x": (motion.lookX ?? 0).toFixed(3),
    "--look-y": (motion.lookY ?? 0).toFixed(3),
  } as CSSProperties & Record<string, string>), [motion]);

  const className = useMemo(() => [
    "octopet",
    `mood-${activeMood}`,
    hovered ? "is-hovered" : "",
    dragging ? "is-dragging" : "",
    settling ? "is-settling" : "",
    dragging || settling ? "is-physics-active" : "",
    blink ? "is-blinking" : "",
    entering ? "is-entering" : "",
    moodEntering ? "is-mood-entering" : "",
    interaction !== "none" ? `action-${interaction}` : "",
    interactionPhase !== "idle" ? `action-phase-${interactionPhase}` : "",
  ].filter(Boolean).join(" "), [
    activeMood,
    hovered,
    dragging,
    settling,
    blink,
    entering,
    moodEntering,
    interaction,
    interactionPhase,
  ]);

  return (
    <main
      className="octopet-stage"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <div
        ref={petRef}
        className={className}
        style={petStyle}
        onPointerDown={startDrag}
        onPointerMove={moveFallbackDrag}
        onPointerUp={finishPointer}
        onPointerCancel={cancelPointer}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        onPointerLeave={() => {
          if (!manualDragRef.current?.active && !dragStartRef.current) {
            setMotion((prev) => ({ ...prev, lookX: 0, lookY: 0 }));
          }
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
          <span className="octopet-prop prop-keyboard">
            <span className="keyboard-screen"><span /><span /><span /></span>
            <span className="keyboard-deck"><span /><span /><span /></span>
          </span>
          <span className="octopet-prop prop-tv">
            <span className="tv-screen"><span /></span>
            <span className="tv-dial" />
            <span className="tv-stand" />
          </span>
          <span className="octopet-prop prop-mug"><span /><span /></span>
          <span className="octopet-prop prop-popcorn"><span /><span /><span /></span>
          <span className="octopet-prop prop-toolbox"><span /><span /></span>
          <span className="octopet-prop prop-speaker"><span /><span /><span /></span>
          <span className="octopet-prop prop-easel"><span /><span /><span /></span>
          <span className="octopet-head">
            <span className="octopet-prop prop-hardhat" />
            <span className="octopet-prop prop-headlamp" />
            <span className="octopet-prop prop-antenna"><span /></span>
            <span className="octopet-prop prop-party" />
            <span className="octopet-prop prop-hoodie"><span /><span /></span>
            <span className="octopet-prop prop-beanie"><span /></span>
            <span className="octopet-prop prop-apron"><span /><span /></span>
            <span className="octopet-prop prop-overalls"><span /><span /></span>
            <span className="octopet-prop prop-cap"><span /></span>
            <span className="octopet-prop prop-beret"><span /></span>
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
        <span className="octopet-label" aria-live="polite">{displayLabel}</span>
      </div>
    </main>
  );
}
