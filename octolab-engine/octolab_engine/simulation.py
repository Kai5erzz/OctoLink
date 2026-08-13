from __future__ import annotations

import math
import random

from .domain import PlantTruth, Sample


def _clip(value: float, lower: float, upper: float) -> float:
    return min(upper, max(lower, value))


def apply_actuator_nonlinearity(command: float, truth: PlantTruth) -> float:
    limited = _clip(command, -truth.actuator_limit, truth.actuator_limit)
    if abs(limited) <= truth.deadzone:
        return 0.0
    return math.copysign(abs(limited) - truth.deadzone, limited)


def training_commands(seed: int, count: int, dt: float) -> list[float]:
    """Persistently exciting seeded PRBS with amplitude variation and saturation probes."""
    rng = random.Random(seed ^ 0xA17C0)
    commands: list[float] = []
    warmup = round(1.0 / dt)
    commands.extend([0.0] * min(warmup, count))
    levels = (-1.15, -0.82, -0.52, 0.52, 0.82, 1.15)
    previous = 0.0
    while len(commands) < count:
        choices = [level for level in levels if level * previous <= 0.0 or abs(level - previous) > 0.5]
        level = rng.choice(choices)
        hold = rng.randint(round(0.18 / dt), round(0.48 / dt))
        commands.extend([level] * min(hold, count - len(commands)))
        previous = level
    return commands


def validation_commands(seed: int, count: int, dt: float) -> list[float]:
    """Independent multisine signal; intentionally not the training PRBS family."""
    rng = random.Random(seed ^ 0xB41D8)
    phase_a = rng.uniform(-math.pi, math.pi)
    phase_b = rng.uniform(-math.pi, math.pi)
    result: list[float] = []
    for index in range(count):
        t = index * dt
        warm = min(1.0, max(0.0, (t - 0.5) / 0.8))
        command = warm * (
            0.66 * math.sin(2.0 * math.pi * 0.19 * t + phase_a)
            + 0.31 * math.sin(2.0 * math.pi * 0.047 * t + phase_b)
        )
        result.append(_clip(command, -1.08, 1.08))
    return result


def simulate_open_loop(commands: list[float], truth: PlantTruth, seed: int) -> list[Sample]:
    rng = random.Random(seed)
    dt = truth.sample_period_seconds
    a = math.exp(-dt / truth.tau_seconds)
    state = 0.0
    delay_line = [0.0] * truth.delay_samples
    samples: list[Sample] = []

    for index, command in enumerate(commands):
        applied = apply_actuator_nonlinearity(command, truth)
        measured = state + rng.gauss(0.0, truth.measurement_noise_std)
        samples.append(Sample(index, index * dt, command, applied, measured))
        if delay_line:
            delayed = delay_line.pop(0)
            delay_line.append(applied)
        else:
            delayed = applied
        state = a * state + truth.gain * (1.0 - a) * delayed
    return samples
