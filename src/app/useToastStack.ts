import { useState, useRef } from "react";
import type { AppToast } from "../types/workspace";

const TYPE_TIMEOUTS: Record<AppToast["type"], number> = {
  info: 4500,
  success: 4000,
  warning: 6000,
  error: 8000,
};

export function useToastStack() {
  const [toasts, setToasts] = useState<AppToast[]>([]);
  const counterRef = useRef(0);

  function pushToast(type: AppToast["type"], title: string, message?: string, timeoutMs?: number) {
    const id = `toast-${++counterRef.current}-${Date.now()}`;
    const toast: AppToast = {
      id,
      type,
      title,
      message,
      createdAt: Date.now(),
      timeoutMs: timeoutMs ?? TYPE_TIMEOUTS[type],
    };
    setToasts((prev) => [...prev.slice(-3), toast]);
    setTimeout(() => dismissToast(id), toast.timeoutMs);
    return id;
  }

  function dismissToast(id: string) {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }

  return { toasts, pushToast, dismissToast };
}
