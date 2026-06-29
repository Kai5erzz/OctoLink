import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { AppErrorBoundary } from "./app/AppErrorBoundary";
import { InspectorApp } from "./inspector/InspectorApp";
import { OctoPetApp } from "./pet/OctoPetApp";
import { PidTunerWindowApp } from "./pid/PidTunerWindowApp";
import "./App.css";
import "./inspector/inspector.css";
import "./pet/octopet.css";
import "./pid/pidTunerWindow.css";

function detectInspectorWindow() {
  if (new URLSearchParams(window.location.search).get("window") === "inspector") return true;
  try {
    return getCurrentWindow().label === "inspector";
  } catch {
    return false;
  }
}

function detectPetWindow() {
  if (new URLSearchParams(window.location.search).get("window") === "pet") return true;
  try {
    return getCurrentWindow().label === "octopet";
  } catch {
    return false;
  }
}

function detectPidTunerWindow() {
  if (new URLSearchParams(window.location.search).get("window") === "pid-tuner") return true;
  try {
    return getCurrentWindow().label === "pid-tuner";
  } catch {
    return false;
  }
}

const isInspectorWindow = detectInspectorWindow();
const isPetWindow = detectPetWindow();
const isPidTunerWindow = detectPidTunerWindow();

if (isPetWindow) {
  document.documentElement.classList.add("octopet-document");
  document.body.classList.add("octopet-document");
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AppErrorBoundary>
      {isPetWindow ? <OctoPetApp /> : isPidTunerWindow ? <PidTunerWindowApp /> : isInspectorWindow ? <InspectorApp /> : <App />}
    </AppErrorBoundary>
  </React.StrictMode>,
);
