from __future__ import annotations

import random

from .domain import PlantTruth
from .identification import identify_fopdt, validate_model
from .simulation import (
    simulate_open_loop,
    training_commands,
    validation_commands,
)


SCENARIO_COUNT = 12


def _scenario_truths(seed: int, count: int = SCENARIO_COUNT) -> list[PlantTruth]:
    """Generate reproducible plants from ranges, independent of the demo base truth."""
    rng = random.Random(seed ^ 0x5CE4A710)
    truths: list[PlantTruth] = []
    for _ in range(count):
        dt = 0.02
        truths.append(
            PlantTruth(
                gain=rng.uniform(1.10, 2.25),
                tau_seconds=rng.uniform(0.24, 0.78),
                delay_seconds=rng.randint(1, 7) * dt,
                sample_period_seconds=dt,
                deadzone=rng.uniform(0.010, 0.070),
                actuator_limit=1.0,
                measurement_noise_std=rng.uniform(0.0015, 0.0080),
                output_hard_limit=1.35,
            )
        )
    return truths


def _scenario_check(name: str, actual: float | int, operator: str, limit: float | int) -> dict[str, object]:
    if operator == "<":
        passed = actual < limit
    elif operator == "<=":
        passed = actual <= limit
    elif operator == ">=":
        passed = actual >= limit
    elif operator == "==":
        passed = actual == limit
    else:
        raise ValueError(f"unsupported operator: {operator}")
    return {"name": name, "actual": actual, "operator": operator, "limit": limit, "passed": passed}


def run_robustness_benchmark(seed: int) -> dict[str, object]:
    scenarios: list[dict[str, object]] = []
    for index, truth in enumerate(_scenario_truths(seed), start=1):
        scenario_seed = seed * 1009 + index * 9176
        dt = truth.sample_period_seconds
        train_count = round(24.0 / dt)
        validation_count = round(20.0 / dt)
        training = simulate_open_loop(
            training_commands(scenario_seed, train_count, dt), truth, scenario_seed + 101
        )
        validation_samples = simulate_open_loop(
            validation_commands(scenario_seed, validation_count, dt), truth, scenario_seed + 202
        )
        model = identify_fopdt(training, dt)
        validation_fit = validate_model(validation_samples, model)

        gain_error = abs(model.gain - truth.gain) / truth.gain
        tau_error = abs(model.tau_seconds - truth.tau_seconds) / truth.tau_seconds
        delay_error = abs(model.delay_samples - truth.delay_samples)
        checks = [
            _scenario_check("gain relative error", gain_error, "<", 0.15),
            _scenario_check("time-constant relative error", tau_error, "<", 0.15),
            _scenario_check("delay error in samples", delay_error, "<=", 2),
            _scenario_check("independent validation NRMSE", validation_fit["nrmse"], "<", 0.20),
            _scenario_check("independent validation R2", validation_fit["r2"], ">=", 0.90),
        ]
        scenarios.append(
            {
                "scenarioId": f"robust-{index:02d}",
                "truth": truth.to_dict(),
                "identification": {
                    "gain": model.gain,
                    "tauSeconds": model.tau_seconds,
                    "delaySeconds": model.delay_seconds,
                    "delaySamples": model.delay_samples,
                    "validationNrmse": validation_fit["nrmse"],
                    "validationR2": validation_fit["r2"],
                },
                "validation": {
                    "gainRelativeError": gain_error,
                    "tauRelativeError": tau_error,
                    "delayErrorSamples": delay_error,
                    "nrmse": validation_fit["nrmse"],
                    "r2": validation_fit["r2"],
                },
                "checks": checks,
                "passed": all(bool(check["passed"]) for check in checks),
            }
        )

    pass_count = sum(1 for scenario in scenarios if scenario["passed"])
    summary: dict[str, object] = {
        "scenarioCount": len(scenarios),
        "passCount": pass_count,
        "passRate": pass_count / len(scenarios),
        "worstGainError": max(float(item["validation"]["gainRelativeError"]) for item in scenarios),
        "worstTauError": max(float(item["validation"]["tauRelativeError"]) for item in scenarios),
        "worstDelayErrorSamples": max(int(item["validation"]["delayErrorSamples"]) for item in scenarios),
        "worstValidationNrmse": max(float(item["validation"]["nrmse"]) for item in scenarios),
        "worstValidationR2": min(float(item["validation"]["r2"]) for item in scenarios),
        "scenarios": scenarios,
    }
    summary["passed"] = pass_count == len(scenarios)
    return summary
