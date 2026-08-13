import { physicalModelPresets } from "./models.ts";
import { PhysicsSimulator } from "./simulator.ts";

export interface PhysicsSelfCheckResult {
  passed: boolean;
  checks: string[];
  diagnostics: Record<string, number | string | boolean>;
}

export function runPhysicsSelfCheck(): PhysicsSelfCheckResult {
  const checks: string[] = [];
  const diagnostics: Record<string, number | string | boolean> = {};

  for (const model of physicalModelPresets) {
    const first = new PhysicsSimulator(model);
    const second = new PhysicsSimulator(model);
    for (let index = 0; index < 800; index += 1) {
      const input = Math.sin(index * 0.031) * 0.05;
      first.step(input);
      second.step(input);
    }
    const left = first.snapshot();
    const right = second.snapshot();
    if (!left.safe || !right.safe || !left.state.every(Number.isFinite)) {
      throw new Error(`${model.id} produced an unsafe or non-finite nominal trajectory`);
    }
    if (left.timeSeconds !== right.timeSeconds || left.state.some((value, index) => value !== right.state[index])) {
      throw new Error(`${model.id} is not deterministic for the same input sequence`);
    }
    checks.push(`${model.id}-finite-and-deterministic`);
    diagnostics[`${model.id}.timeSeconds`] = left.timeSeconds;
    diagnostics[`${model.id}.energy`] = left.energy;
  }

  const guarded = new PhysicsSimulator(physicalModelPresets[0]);
  const before = guarded.snapshot();
  const rejected = guarded.step(Number.NaN);
  if (rejected.safe || rejected.timeSeconds !== before.timeSeconds || rejected.state.some((value, index) => value !== before.state[index])) {
    throw new Error("non-finite input was not rejected without committing state");
  }
  checks.push("non-finite-input-guard");

  return { passed: true, checks, diagnostics };
}
