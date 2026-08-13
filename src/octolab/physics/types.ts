export type PhysicsModelId =
  | "spring-mass-damper"
  | "single-inverted-pendulum-cart"
  | "double-inverted-pendulum-cart"
  | "two-link-manipulator";

export type NumericRecord = Readonly<Record<string, number>>;

export interface StateSafetyLimits {
  /** Per-state absolute limits, in the same order as `stateLabels`. */
  readonly maxAbsState: readonly number[];
  readonly maxEnergy: number;
}

export interface PhysicalModel {
  readonly id: PhysicsModelId;
  readonly label: string;
  readonly stateLabels: readonly string[];
  readonly inputLabel: string;
  readonly defaultState: readonly number[];
  readonly defaultParameters: NumericRecord;
  readonly defaultStepSeconds: number;
  readonly safetyLimits: StateSafetyLimits;
  derivative(state: readonly number[], input: number, parameters: NumericRecord): number[];
  output(state: readonly number[], parameters: NumericRecord): NumericRecord;
  energy(state: readonly number[], parameters: NumericRecord): number;
}

export interface PhysicsSnapshot {
  readonly timeSeconds: number;
  readonly state: readonly number[];
  readonly output: NumericRecord;
  readonly energy: number;
  readonly safe: boolean;
  readonly safetyReason?: string;
}

export interface PhysicsSimulatorOptions {
  readonly stepSeconds?: number;
  readonly parameters?: NumericRecord;
  readonly initialState?: readonly number[];
}
