import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AppErrorBoundary } from "./app/AppErrorBoundary";
import "./App.css";

const App = lazy(() => import("./App"));
const InspectorApp = lazy(() => import("./inspector/InspectorApp").then((module) => ({ default: module.InspectorApp })));
const OctoPetApp = lazy(() => import("./pet/OctoPetApp").then((module) => ({ default: module.OctoPetApp })));
const PidTunerWindowApp = lazy(() => import("./pid/PidTunerWindowApp").then((module) => ({ default: module.PidTunerWindowApp })));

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
      <Suspense fallback={<div aria-hidden="true" style={{ width: "100vw", height: "100vh", background: "var(--bg)" }} />}>
        {isPetWindow ? <OctoPetApp /> : isPidTunerWindow ? <PidTunerWindowApp /> : isInspectorWindow ? <InspectorApp /> : <App />}
      </Suspense>
    </AppErrorBoundary>
  </React.StrictMode>,
);
