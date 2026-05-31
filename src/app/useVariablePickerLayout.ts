import { useState, useRef, useEffect, useCallback } from "react";

export function useVariablePickerLayout() {
  const [pickerLeftWidth, setPickerLeftWidth] = useState<number>(() => {
    try { return Number(localStorage.getItem("octolink.pickerLeftWidth")) || 280; } catch { return 280; }
  });
  const [pickerRightWidth, setPickerRightWidth] = useState<number>(() => {
    try { return Number(localStorage.getItem("octolink.pickerRightWidth")) || 300; } catch { return 300; }
  });
  const pickerLeftRef = useRef(pickerLeftWidth);
  const pickerRightRef = useRef(pickerRightWidth);
  useEffect(() => { pickerLeftRef.current = pickerLeftWidth; }, [pickerLeftWidth]);
  useEffect(() => { pickerRightRef.current = pickerRightWidth; }, [pickerRightWidth]);

  const handlePickerResizerDown = useCallback((side: "left" | "right") => (e: React.PointerEvent) => {
    const resizer = e.currentTarget as HTMLElement;
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add("active");
    const startX = e.clientX;
    const startWidth = side === "left" ? pickerLeftRef.current : pickerRightRef.current;
    const minW = side === "left" ? 220 : 260;
    const maxW = 500;

    const onMove = (ev: PointerEvent) => {
      const delta = ev.clientX - startX;
      const newWidth = side === "left" ? startWidth + delta : startWidth - delta;
      const clamped = Math.max(minW, Math.min(maxW, Math.round(newWidth)));
      if (side === "left") {
        pickerLeftRef.current = clamped;
        setPickerLeftWidth(clamped);
      } else {
        pickerRightRef.current = clamped;
        setPickerRightWidth(clamped);
      }
    };

    const onUp = () => {
      resizer.classList.remove("active");
      resizer.removeEventListener("pointermove", onMove);
      resizer.removeEventListener("pointerup", onUp);
      resizer.removeEventListener("pointercancel", onUp);
      localStorage.setItem("octolink.pickerLeftWidth", String(pickerLeftRef.current));
      localStorage.setItem("octolink.pickerRightWidth", String(pickerRightRef.current));
    };

    resizer.addEventListener("pointermove", onMove);
    resizer.addEventListener("pointerup", onUp);
    resizer.addEventListener("pointercancel", onUp);
  }, []);

  return { pickerLeftWidth, pickerRightWidth, handlePickerResizerDown };
}
