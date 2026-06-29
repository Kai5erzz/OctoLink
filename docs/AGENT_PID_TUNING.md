# Agent PID Tuning

OctoLink now includes a PID Agent Tuner under **Tools -> PID Agent Tuner**. It opens as a dedicated tool window, similar to the Agent Debug Inspector, and is designed for live embedded PID tuning with existing OctoLink data sources:

- GDB watch variables for gains and runtime signals.
- Serial/OctoLite stream variables for high-rate process data.
- OpenAI-compatible chat completion APIs for agent recommendations.
- Existing GDB write-and-verify path for applying `Kp`, `Ki`, and `Kd`.

## Workflow

1. Add or stream the required signals in OctoLink:
   - `Kp`, `Ki`, `Kd` as writable GDB variables.
   - Setpoint, process variable, output, and optionally error as GDB watch or stream variables.
2. Configure the OpenAI-compatible API in **Settings -> Agent API** when API recommendations are needed. The Base URL / endpoint is editable and may be a provider root, a `/v1` URL, or a full `/chat/completions` URL.
3. Open **Tools -> PID Agent Tuner**.
4. In **PID Agent Tuner**, click **Auto map** or open **Variable mapping** and select variables from the candidate list. Candidates include current GDB watches, stream variables, and ELF symbols from the configured project ELF.
5. Let OctoLink collect enough samples. The quality badge moves from `missing` to `weak` or `ready`.
6. Use **Local advice** for a conservative built-in recommendation, or click **Ask API Agent**.
7. Review recommended gains, visible reasoning summary, risks, and next test notes in the workspace and Agent chat pane.
8. Check **Arm write**, then click **Apply gains**. OctoLink writes only selected gain variables and uses GDB read-back when available.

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

OctoLink clamps returned gains through the configured min/max and `maxStepPct` safety limit before showing or applying them. Agent-suggested variable bindings are accepted only when the expression exists in the current candidate list.

## Safety Model

- Nothing is written unless **Arm write** is checked.
- Gain writes require GDB to be running.
- API recommendations are clamped before display.
- Agent-suggested bindings must match real GDB, stream, or ELF candidates.
- Missing or weak telemetry produces low confidence and a hold reason.
- Applying gains does not start, stop, reset, or interrupt the target.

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
