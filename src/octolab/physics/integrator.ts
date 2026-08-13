import type { NumericRecord, PhysicalModel } from "./types";

const finiteVector = (values: readonly number[]): boolean => values.every(Number.isFinite);

/** Deterministic classical RK4 integration with no adaptive time steps. */
export function rk4Step(
  model: PhysicalModel,
  state: readonly number[],
  input: number,
  parameters: NumericRecord,
  stepSeconds: number,
): number[] | null {
  if (!Number.isFinite(input) || !Number.isFinite(stepSeconds) || stepSeconds <= 0 || !finiteVector(state)) return null;
  const derivative = (candidate: readonly number[]): number[] | null => {
    const result = model.derivative(candidate, input, parameters);
    return result.length === state.length && finiteVector(result) ? result : null;
  };
  const k1 = derivative(state);
  if (!k1) return null;
  const advance = (base: readonly number[], slope: readonly number[], factor: number): number[] =>
    base.map((value, index) => value + slope[index] * factor);
  const k2 = derivative(advance(state, k1, stepSeconds / 2));
  if (!k2) return null;
  const k3 = derivative(advance(state, k2, stepSeconds / 2));
  if (!k3) return null;
  const k4 = derivative(advance(state, k3, stepSeconds));
  if (!k4) return null;
  const next = state.map((value, index) => value + (stepSeconds / 6) * (k1[index] + 2 * k2[index] + 2 * k3[index] + k4[index]));
  return finiteVector(next) ? next : null;
}
