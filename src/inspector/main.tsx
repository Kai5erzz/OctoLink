import React from "react";
import ReactDOM from "react-dom/client";
import { InspectorApp } from "./InspectorApp";
import { AppErrorBoundary } from "../app/AppErrorBoundary";
import "../App.css";
import "./inspector.css";

// Hide the loading fallback once React is about to mount
const rootEl = document.getElementById("root")!;

try {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <AppErrorBoundary>
        <InspectorApp />
      </AppErrorBoundary>
    </React.StrictMode>,
  );
} catch (err) {
  // Catastrophic failure — React couldn't even create the root.
  // Show an error message so the window isn't a blank white screen.
  console.error("[Inspector] Failed to mount React:", err);
  rootEl.innerHTML = `
    <div style="padding:32px;font-family:system-ui,sans-serif;background:#15110d;color:#f4eadc;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;">
      <h2 style="margin:0;font-size:18px;">Inspector Failed to Load</h2>
      <pre style="white-space:pre-wrap;max-width:600px;font-size:12px;color:#a8947e;background:#211a14;padding:12px;border-radius:8px;border:1px solid #443526;overflow:auto;">${String(err)}</pre>
      <p style="font-size:12px;color:#5a4632;">Use the system title bar to close this window.</p>
    </div>
  `;
}
