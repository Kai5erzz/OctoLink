# Agent PID Tuning

OctoLink now includes a PID Agent Tuner under **Tools -> PID Agent Tuner**. It opens as a dedicated tool window, similar to the Agent Debug Inspector, and is designed for live embedded PID tuning with existing OctoLink data sources:

- GDB watch variables for gains and runtime signals.
- Serial/OctoLite stream variables for high-rate process data.
- OpenAI-compatible chat completion APIs for agent recommendations.
- A dedicated GDB transaction path for applying `Kp`, `Ki`, and `Kd` with read-back and rollback.

## Workflow

1. Configure the OpenAI-compatible API in **Settings -> Agent API** when API recommendations are needed. API Key, model, and Base URL are editable.
2. Open **Tools -> PID Agent Tuner**. The window keeps variable configuration on the left, live analysis in the center, and the chronological Agent conversation on the right.
3. Describe the loop in the Agent conversation, use **Auto detect**, or choose each variable from the variable picker. Required mappings are writable `Kp`, `Ki`, and `Kd`, setpoint, process variable, output, and optional explicit error.
4. Wait for the subscription receipt. Each mapping reports `subscribing`, `subscribed`, `live`, `stale`, or `waiting for connection`; selecting an ELF symbol automatically adds the corresponding GDB watch and starts polling after GDB connects.
5. Capture a baseline after sample health becomes usable. The workbench measures RMS/mean/peak error, IAE, ISE, sample rate, jitter, dropouts, freshness, PV noise, output saturation, and detected step-response rise time, settling time, and overshoot.
6. Use **Local analysis** or **Agent analyze**. The Agent may read a bounded set of relevant project source files, real variable candidates, and the current telemetry window. Its visible analysis summary is an execution report, not hidden chain-of-thought.
7. Review mapping/limit differences. Agent-proposed mappings never mutate the active configuration automatically; choose **Accept mapping** first, then wait for the new subscription receipt.
8. Review the current-to-proposed gain differences and select the gains to write. Check **Arm write**, then choose **Write and observe**.
9. OctoLink halts a running target once, captures all old values, writes the selected gain batch, reads every value back, and restores the original run state. Any failed write or read-back triggers rollback before the target is resumed.
10. After a verified write, OctoLink observes a fresh window and records a before/after comparison. Keep the new result as the next baseline or use **Rollback last write** to restore the captured values.

## Workbench Layout

- **Loop**: workflow state, GDB/target state, sample health, project/ELF context, and baseline capture.
- **Variables**: real candidate picker and per-binding subscription/live-data health. Variables are not free-form text fields.
- **Safety**: analysis window, target sampling interval, maximum gain step, gain/output limits, reverse action, and optional angle wrap period.
- **Live wave**: setpoint/PV and error/output plots with current values.
- **Performance**: current metrics against the accepted baseline.
- **History**: baseline, apply, failed transaction, and rollback records.
- **Agent conversation**: user messages and execution events in chronological top-to-bottom order, with explicit requesting, success, failure, cancellation, and retry feedback.

## API

The API call uses an OpenAI-compatible chat-completions request. Configure it from **Settings -> Agent API**. In the desktop app, OctoLink sends the request through a Tauri backend proxy to avoid WebView/browser CORS limits; browser-only dev preview falls back to direct `fetch`.

- `endpoint`: defaults to `https://api.openai.com/v1`
- accepted endpoint forms:
  - provider root, for example `https://api.deepseek.com`
  - versioned base URL, for example `https://api.deepseek.com/v1`
  - full chat-completions URL, for example `https://api.openai.com/v1/chat/completions`
- `model`: configurable
- `apiKey`: stored locally in the app profile
- `temperature`: configurable

The model is instructed to return strict JSON:

```json
{
  "summary": "string",
  "confidence": 0.0,
  "recommended": { "kp": 0.0, "ki": 0.0, "kd": 0.0 },
  "apply": { "kp": true, "ki": false, "kd": false },
  "bindings": {
    "gains": { "kp": "pid.kp", "ki": "pid.ki", "kd": "pid.kd" },
    "signals": { "setpoint": "target", "processVariable": "feedback", "output": "pwm", "error": "err" }
  },
  "suggestedLimits": {
    "kpMin": 0,
    "kpMax": 100,
    "kiMin": 0,
    "kiMax": 100,
    "kdMin": 0,
    "kdMax": 100,
    "maxStepPct": 15,
    "outputMin": -1000,
    "outputMax": 1000
  },
  "rationale": ["string"],
  "risks": ["string"],
  "nextTest": ["string"],
  "holdReason": "optional string"
}
```

OctoLink clamps returned gains through the configured min/max and `maxStepPct` safety limit before showing them. Agent-suggested variable bindings are accepted only when the expression exists in the current candidate list, and are held as a reviewable proposal until the user accepts them.

If an OpenAI-compatible provider returns HTTP 200 with an empty assistant message, OctoLink performs one strict-JSON retry. The Cancel action sends a real backend cancellation signal; a late response cannot alter the session. API errors distinguish authentication, missing endpoints, insufficient balance, timeout, empty messages, and incompatible JSON responses.

## Safety Model

- Nothing is written unless **Arm write** is checked.
- Gain writes require a connected GDB target and at least one selected, mapped recommendation.
- API recommendations are clamped before display.
- Agent-suggested bindings must match real GDB, stream, or ELF candidates.
- Agent-proposed mappings and limits require explicit review and acceptance.
- Missing or weak telemetry produces low confidence and a hold reason.
- A gain transaction captures every previous value before changing anything.
- A running target is interrupted once for the batch and resumed only if it was running before the transaction. A target that was already stopped remains stopped.
- Every write must pass numeric read-back verification. A partial failure restores all values touched by the batch.
- The most recent verified transaction remains available for explicit rollback.
- Angle loops may configure a wrap period such as `360` or `2*pi` represented numerically, preventing the long-way error around the wrap boundary.

## Telemetry and Performance

The PID window uses incremental telemetry snapshots after its initial history load. It merges a short overlap by timestamp, caps each local series, prevents overlapping refresh calls, and slows refresh while the window is hidden. This avoids repeatedly copying the full telemetry store on every update.

The following metrics are available when the mapped data permits them:

- duration, sample rate, freshness, jitter, and dropout count;
- mean absolute, RMS, peak, and final error;
- IAE and ISE using time-weighted trapezoidal integration;
- error trend, zero crossings, and oscillation score;
- PV span, slope, and high-frequency noise estimate;
- output saturation percentage using configured actuator limits;
- detected setpoint-step rise time, 2% settling time, and overshoot.

## Reference Projects

The PID Agent Tuner borrows implementation ideas from these projects:

- [KINGSTON-115/llm-pid-tuner](https://github.com/KINGSTON-115/llm-pid-tuner): OpenAI-compatible provider setup, guarded recommendations, and best-so-far / rollback tuning loops.
- [0xPlaygrounds/rig-pid-controller-tuner-example](https://github.com/0xPlaygrounds/rig-pid-controller-tuner-example): LLM recommendations from step-response metrics such as overshoot, settling time, and steady-state error.
- [Dlloydev/QuickPID](https://github.com/Dlloydev/QuickPID): aggressive versus conservative gain behavior based on distance from the setpoint.
- [backgom2357/Reinforcement_learning_based_PID_Tuner](https://github.com/backgom2357/Reinforcement_learning_based_PID_Tuner): PID tuning framed as state, action, and reward over error and gain history.

For external agents, the existing MCP tuning tools remain available:

- `telemetry_find_series`
- `telemetry_get_history`
- `tuning_write_and_observe`
- `tuning_step_response`
- `tuning_compare_before_after`
- `write_gdb_variable`
