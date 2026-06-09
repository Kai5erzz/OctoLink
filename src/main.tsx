import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { AppErrorBoundary } from "./app/AppErrorBoundary";
import { InspectorApp } from "./inspector/InspectorApp";
import "./App.css";
import "./inspector/inspector.css";

function detectInspectorWindow() {
  if (new URLSearchParams(window.location.search).get("window") === "inspector") return true;
  try {
    return getCurrentWindow().label === "inspector";
  } catch {
    return false;
  }
}

const isInspectorWindow = detectInspectorWindow();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AppErrorBoundary>
      {isInspectorWindow ? <InspectorApp /> : <App />}
    </AppErrorBoundary>
  </React.StrictMode>,
);
