import { useCallback } from "react";
import { windowMinimize, windowToggleMaximize, windowClose } from "./tauriApi";

/**
 * Custom titlebar window controls hook.
 * Prioritizes Rust invoke commands (reliable across all platforms / capability configs).
 * No JS API dependency — avoids getCurrentWindow() failures on capability mismatches.
 */
export function useWindowControls() {
  const stopWindowButtonEvent = useCallback((e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleWindowMinimize = useCallback(async () => {
    try {
      await windowMinimize();
    } catch (err) {
      console.error("[window] minimize failed", err);
    }
  }, []);

  const handleWindowMaximize = useCallback(async () => {
    try {
      await windowToggleMaximize();
    } catch (err) {
      console.error("[window] toggle maximize failed", err);
    }
  }, []);

  const handleWindowClose = useCallback(async () => {
    try {
      await windowClose();
    } catch (err) {
      console.error("[window] close failed", err);
    }
  }, []);

  return {
    handleWindowMinimize,
    handleWindowMaximize,
    handleWindowClose,
    stopWindowButtonEvent,
  };
}
