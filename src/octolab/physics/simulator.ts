import { rk4Step } from "./integrator.ts";
import type { NumericRecord, PhysicalModel, PhysicsSimulatorOptions, PhysicsSnapshot } from "./types";

const cloneState = (state: readonly number[]): number[] => [...state];

export class PhysicsSimulator {
  private state: number[];
  private timeSeconds = 0;
  private lastSafetyReason: string | undefined;
  readonly model: PhysicalModel;
  readonly parameters: NumericRecord;
  readonly stepSeconds: number;

  constructor(model: PhysicalModel, options: PhysicsSimulatorOptions = {}) {
    this.model = model;
    this.parameters = { ...model.defaultParameters, ...options.parameters };
    this.stepSeconds = options.stepSeconds ?? model.defaultStepSeconds;
    this.state = cloneState(options.initialState ?? model.defaultState);
    if (this.state.length !== model.defaultState.length || !this.isSafe(this.state)) this.reset();
  }

  reset(state: readonly number[] = this.model.defaultState): PhysicsSnapshot {
    this.state = cloneState(state);
    this.timeSeconds = 0;
    this.lastSafetyReason = this.isSafe(this.state) ? undefined : "invalid reset state; model default restored";
    if (this.lastSafetyReason) this.state = cloneState(this.model.defaultState);
    return this.snapshot();
  }

  step(input = 0): PhysicsSnapshot {
    const next = rk4Step(this.model, this.state, input, this.parameters, this.stepSeconds);
    if (!next) {
      this.lastSafetyReason = "non-finite derivative or integration result";
      return this.snapshot();
    }
    const reason = this.safetyReason(next);
    if (reason) {
      this.lastSafetyReason = reason;
      return this.snapshot();
    }
    this.state = next;
    this.timeSeconds += this.stepSeconds;
    this.lastSafetyReason = undefined;
    return this.snapshot();
  }

  snapshot(): PhysicsSnapshot {
    const energy = this.model.energy(this.state, this.parameters);
    return { timeSeconds: this.timeSeconds, state: cloneState(this.state), output: this.model.output(this.state, this.parameters), energy, safe: !this.lastSafetyReason, safetyReason: this.lastSafetyReason };
  }

  private isSafe(state: readonly number[]): boolean { return this.safetyReason(state) === undefined; }
  private safetyReason(state: readonly number[]): string | undefined {
    if (state.length !== this.model.defaultState.length || !state.every(Number.isFinite)) return "state contains non-finite values";
    if (state.some((item, index) => Math.abs(item) > this.model.safetyLimits.maxAbsState[index])) return "state exceeded configured safety limit";
    const energy = this.model.energy(state, this.parameters);
    if (!Number.isFinite(energy) || Math.abs(energy) > this.model.safetyLimits.maxEnergy) return "energy exceeded configured safety limit";
    return undefined;
  }
}
