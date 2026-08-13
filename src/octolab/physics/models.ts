import type { NumericRecord, PhysicalModel } from "./types";

const gravity = 9.81;
const value = (parameters: NumericRecord, key: string): number => parameters[key];

function solve2(a: number, b: number, c: number, d: number, x: number, y: number): [number, number] {
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-10) return [Number.NaN, Number.NaN];
  return [(d * x - b * y) / determinant, (-c * x + a * y) / determinant];
}

function solve3(matrix: readonly number[][], vector: readonly number[]): number[] {
  const augmented = matrix.map((row, index) => [...row, vector[index]]);
  for (let pivot = 0; pivot < 3; pivot += 1) {
    let best = pivot;
    for (let row = pivot + 1; row < 3; row += 1) if (Math.abs(augmented[row][pivot]) > Math.abs(augmented[best][pivot])) best = row;
    if (Math.abs(augmented[best][pivot]) < 1e-10) return [Number.NaN, Number.NaN, Number.NaN];
    [augmented[pivot], augmented[best]] = [augmented[best], augmented[pivot]];
    const divisor = augmented[pivot][pivot];
    for (let column = pivot; column < 4; column += 1) augmented[pivot][column] /= divisor;
    for (let row = 0; row < 3; row += 1) {
      if (row === pivot) continue;
      const scale = augmented[row][pivot];
      for (let column = pivot; column < 4; column += 1) augmented[row][column] -= scale * augmented[pivot][column];
    }
  }
  return augmented.map((row) => row[3]);
}

export const springMassDamper: PhysicalModel = {
  id: "spring-mass-damper", label: "Spring–mass–damper", stateLabels: ["x (m)", "v (m/s)"], inputLabel: "Force (N)",
  defaultState: [0, 0], defaultParameters: { massKg: 1, dampingNsPerM: 0.45, springNPerM: 8 }, defaultStepSeconds: 0.002,
  safetyLimits: { maxAbsState: [5, 50], maxEnergy: 1e4 },
  derivative: ([x, velocity], force, parameters) => [velocity, (force - value(parameters, "dampingNsPerM") * velocity - value(parameters, "springNPerM") * x) / value(parameters, "massKg")],
  output: ([x, velocity]) => ({ positionM: x, velocityMps: velocity }),
  energy: ([x, velocity], parameters) => 0.5 * value(parameters, "massKg") * velocity ** 2 + 0.5 * value(parameters, "springNPerM") * x ** 2,
};

export const singleInvertedPendulumCart: PhysicalModel = {
  id: "single-inverted-pendulum-cart", label: "Single inverted pendulum on cart", stateLabels: ["x (m)", "ẋ (m/s)", "θ upright (rad)", "θ̇ (rad/s)"], inputLabel: "Cart force (N)",
  defaultState: [0, 0, 0.12, 0], defaultParameters: { cartMassKg: 1, pendulumMassKg: 0.18, lengthM: 0.42, cartDamping: 0.08, pivotDamping: 0.012 }, defaultStepSeconds: 0.001,
  safetyLimits: { maxAbsState: [5, 40, Math.PI * 8, 80], maxEnergy: 2e4 },
  derivative: ([x, xDot, theta, thetaDot], force, p) => {
    const cart = value(p, "cartMassKg"); const mass = value(p, "pendulumMassKg"); const length = value(p, "lengthM");
    const sin = Math.sin(theta); const cos = Math.cos(theta); const denominator = cart + mass * sin ** 2;
    const effectiveForce = force - value(p, "cartDamping") * xDot;
    const xDDot = (effectiveForce + mass * sin * (length * thetaDot ** 2 - gravity * cos)) / denominator;
    const thetaDDot = (-effectiveForce * cos - mass * length * thetaDot ** 2 * cos * sin + (cart + mass) * gravity * sin) / (length * denominator) - value(p, "pivotDamping") * thetaDot;
    return [xDot, xDDot, thetaDot, thetaDDot];
  },
  output: ([x, xDot, theta, thetaDot]) => ({ cartPositionM: x, cartVelocityMps: xDot, pendulumAngleRad: theta, pendulumRateRadps: thetaDot }),
  energy: ([, xDot, theta, thetaDot], p) => {
    const cart = value(p, "cartMassKg"); const mass = value(p, "pendulumMassKg"); const length = value(p, "lengthM");
    return 0.5 * (cart + mass) * xDot ** 2 + mass * length * xDot * thetaDot * Math.cos(theta) + 0.5 * mass * length ** 2 * thetaDot ** 2 + mass * gravity * length * Math.cos(theta);
  },
};

export const doubleInvertedPendulumCart: PhysicalModel = {
  id: "double-inverted-pendulum-cart", label: "Double inverted pendulum on cart", stateLabels: ["x (m)", "ẋ (m/s)", "θ₁ upright (rad)", "θ̇₁ (rad/s)", "θ₂ upright (rad)", "θ̇₂ (rad/s)"], inputLabel: "Cart force (N)",
  defaultState: [0, 0, 0.1, 0, -0.08, 0], defaultParameters: { cartMassKg: 1.2, mass1Kg: 0.16, mass2Kg: 0.12, length1M: 0.42, length2M: 0.34, cartDamping: 0.08, jointDamping: 0.01 }, defaultStepSeconds: 0.0005,
  safetyLimits: { maxAbsState: [5, 40, Math.PI * 8, 100, Math.PI * 8, 100], maxEnergy: 3e4 },
  derivative: ([x, xDot, theta1, theta1Dot, theta2, theta2Dot], force, p) => {
    const cart = value(p, "cartMassKg"); const m1 = value(p, "mass1Kg"); const m2 = value(p, "mass2Kg"); const l1 = value(p, "length1M"); const l2 = value(p, "length2M");
    const delta = theta1 - theta2; const coupling = m2 * l1 * l2 * Math.cos(delta);
    const massMatrix = [[cart + m1 + m2, (m1 + m2) * l1 * Math.cos(theta1), m2 * l2 * Math.cos(theta2)], [(m1 + m2) * l1 * Math.cos(theta1), (m1 + m2) * l1 ** 2, coupling], [m2 * l2 * Math.cos(theta2), coupling, m2 * l2 ** 2]];
    const h0 = -(m1 + m2) * l1 * Math.sin(theta1) * theta1Dot ** 2 - m2 * l2 * Math.sin(theta2) * theta2Dot ** 2;
    const h1 = m2 * l1 * l2 * Math.sin(delta) * theta2Dot ** 2 - (m1 + m2) * gravity * l1 * Math.sin(theta1);
    const h2 = -m2 * l1 * l2 * Math.sin(delta) * theta1Dot ** 2 - m2 * gravity * l2 * Math.sin(theta2);
    const acceleration = solve3(massMatrix, [force - value(p, "cartDamping") * xDot - h0, -h1 - value(p, "jointDamping") * theta1Dot, -h2 - value(p, "jointDamping") * theta2Dot]);
    return [xDot, acceleration[0], theta1Dot, acceleration[1], theta2Dot, acceleration[2]];
  },
  output: ([x, xDot, theta1, theta1Dot, theta2, theta2Dot]) => ({ cartPositionM: x, cartVelocityMps: xDot, link1AngleRad: theta1, link1RateRadps: theta1Dot, link2AngleRad: theta2, link2RateRadps: theta2Dot }),
  energy: ([, xDot, theta1, theta1Dot, theta2, theta2Dot], p) => {
    const cart = value(p, "cartMassKg"); const m1 = value(p, "mass1Kg"); const m2 = value(p, "mass2Kg"); const l1 = value(p, "length1M"); const l2 = value(p, "length2M");
    const kinetic = 0.5 * (cart + m1 + m2) * xDot ** 2 + (m1 + m2) * l1 * Math.cos(theta1) * xDot * theta1Dot + m2 * l2 * Math.cos(theta2) * xDot * theta2Dot + 0.5 * (m1 + m2) * l1 ** 2 * theta1Dot ** 2 + 0.5 * m2 * l2 ** 2 * theta2Dot ** 2 + m2 * l1 * l2 * Math.cos(theta1 - theta2) * theta1Dot * theta2Dot;
    return kinetic + (m1 + m2) * gravity * l1 * Math.cos(theta1) + m2 * gravity * l2 * Math.cos(theta2);
  },
};

export const twoLinkManipulator: PhysicalModel = {
  id: "two-link-manipulator", label: "Two-link manipulator", stateLabels: ["q₁ (rad)", "q̇₁ (rad/s)", "q₂ (rad)", "q̇₂ (rad/s)"], inputLabel: "Joint-1 torque (N·m)",
  defaultState: [0.2, 0, -0.25, 0], defaultParameters: { mass1Kg: 0.8, mass2Kg: 0.55, length1M: 0.45, com1M: 0.22, com2M: 0.18, inertia1KgM2: 0.018, inertia2KgM2: 0.011, jointDamping: 0.025 }, defaultStepSeconds: 0.001,
  safetyLimits: { maxAbsState: [Math.PI * 12, 100, Math.PI * 12, 100], maxEnergy: 2e4 },
  derivative: ([q1, q1Dot, q2, q2Dot], torque, p) => {
    const m1 = value(p, "mass1Kg"); const m2 = value(p, "mass2Kg"); const l1 = value(p, "length1M"); const c1 = value(p, "com1M"); const c2 = value(p, "com2M"); const i1 = value(p, "inertia1KgM2"); const i2 = value(p, "inertia2KgM2");
    const cosine = Math.cos(q2); const sine = Math.sin(q2); const coupling = m2 * l1 * c2;
    const m11 = i1 + i2 + m1 * c1 ** 2 + m2 * (l1 ** 2 + c2 ** 2 + 2 * l1 * c2 * cosine);
    const m12 = i2 + m2 * (c2 ** 2 + l1 * c2 * cosine); const m22 = i2 + m2 * c2 ** 2;
    const h1 = -coupling * sine * (2 * q1Dot * q2Dot + q2Dot ** 2); const h2 = coupling * sine * q1Dot ** 2;
    const g1 = (m1 * c1 + m2 * l1) * gravity * Math.sin(q1) + m2 * c2 * gravity * Math.sin(q1 + q2); const g2 = m2 * c2 * gravity * Math.sin(q1 + q2);
    const damping = value(p, "jointDamping"); const [q1DDot, q2DDot] = solve2(m11, m12, m12, m22, torque - h1 - g1 - damping * q1Dot, -h2 - g2 - damping * q2Dot);
    return [q1Dot, q1DDot, q2Dot, q2DDot];
  },
  output: ([q1, q1Dot, q2, q2Dot]) => ({ joint1AngleRad: q1, joint1RateRadps: q1Dot, joint2AngleRad: q2, joint2RateRadps: q2Dot }),
  energy: ([q1, q1Dot, q2, q2Dot], p) => {
    const m1 = value(p, "mass1Kg"); const m2 = value(p, "mass2Kg"); const l1 = value(p, "length1M"); const c1 = value(p, "com1M"); const c2 = value(p, "com2M"); const i1 = value(p, "inertia1KgM2"); const i2 = value(p, "inertia2KgM2");
    const m11 = i1 + i2 + m1 * c1 ** 2 + m2 * (l1 ** 2 + c2 ** 2 + 2 * l1 * c2 * Math.cos(q2)); const m12 = i2 + m2 * (c2 ** 2 + l1 * c2 * Math.cos(q2)); const m22 = i2 + m2 * c2 ** 2;
    return 0.5 * (m11 * q1Dot ** 2 + 2 * m12 * q1Dot * q2Dot + m22 * q2Dot ** 2) - (m1 * c1 + m2 * l1) * gravity * Math.cos(q1) - m2 * c2 * gravity * Math.cos(q1 + q2);
  },
};

export const physicalModelPresets: readonly PhysicalModel[] = [springMassDamper, singleInvertedPendulumCart, doubleInvertedPendulumCart, twoLinkManipulator];
