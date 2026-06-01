import { useMemo, useCallback } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { windowMinimize, windowToggleMaximize, windowClose } from "./tauriApi";

/**
 * Custom titlebar window controls hook.
 * Uses Tauri JS API with fallback to Rust invoke commands.
 * Safe in non-Tauri (browser) environments — all errors are caught.
 */
export function useWindowControls() {
  const appWindow = useMemo(() => {
    try {
      return getCurrentWindow();
    } catch (err) {
      console.warn("[window] tauri window api unavailable", err);
      return null;
    }
  }, []);

  const stopWindowButtonEvent = useCallback((e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleWindowMinimize = useCallback(async () => {
    console.log("[window] minimize clicked");
    try {
      if (!appWindow) throw new Error("tauri window unavailable");
      await appWindow.minimize();
      console.log("[window] minimize ok via js api");
    } catch (err) {
      console.warn("[window] minimize js api failed, fallback to rust", err);
      try {
        await windowMinimize();
        console.log("[window] minimize ok via rust");
      } catch (fallbackErr) {
        console.error("[window] minimize failed", fallbackErr);
      }
    }
  }, [appWindow]);

  const handleWindowMaximize = useCallback(async () => {
    console.log("[window] toggle maximize clicked");
    try {
      if (!appWindow) throw new Error("tauri window unavailable");
      await appWindow.toggleMaximize();
      console.log("[window] toggle maximize ok via js api");
    } catch (err) {
      console.warn("[window] toggle maximize js api failed, fallback to rust", err);
      try {
        await windowToggleMaximize();
        console.log("[window] toggle maximize ok via rust");
      } catch (fallbackErr) {
        console.error("[window] toggle maximize failed", fallbackErr);
      }
    }
  }, [appWindow]);

  const handleWindowClose = useCallback(async () => {
    console.log("[window] close clicked");
    try {
      if (!appWindow) throw new Error("tauri window unavailable");
      await appWindow.close();
      console.log("[window] close ok via js api");
    } catch (err) {
      console.warn("[window] close js api failed, fallback to rust", err);
      try {
        await windowClose();
        console.log("[window] close ok via rust");
      } catch (fallbackErr) {
        console.error("[window] close failed", fallbackErr);
      }
    }
  }, [appWindow]);

  return {
    handleWindowMinimize,
    handleWindowMaximize,
    handleWindowClose,
    stopWindowButtonEvent,
  };
}
