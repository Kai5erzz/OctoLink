from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class PlantTruth:
    gain: float = 1.65
    tau_seconds: float = 0.42
    delay_seconds: float = 0.08
    sample_period_seconds: float = 0.02
    deadzone: float = 0.025
    actuator_limit: float = 1.0
    measurement_noise_std: float = 0.003
    output_hard_limit: float = 1.35

    @property
    def delay_samples(self) -> int:
        return round(self.delay_seconds / self.sample_period_seconds)

    def to_dict(self) -> dict[str, float | int]:
        return {
            "gain": self.gain,
            "tauSeconds": self.tau_seconds,
            "delaySeconds": self.delay_seconds,
            "delaySamples": self.delay_samples,
            "samplePeriodSeconds": self.sample_period_seconds,
            "deadzone": self.deadzone,
            "actuatorLimit": self.actuator_limit,
            "measurementNoiseStd": self.measurement_noise_std,
            "outputHardLimit": self.output_hard_limit,
        }


@dataclass(frozen=True)
class Sample:
    index: int
    time_seconds: float
    input_command: float
    input_applied: float
    output: float
    reference: float | None = None


@dataclass(frozen=True)
class IdentifiedModel:
    gain: float
    tau_seconds: float
    delay_seconds: float
    delay_samples: int
    sample_period_seconds: float
    intercept: float
    discrete_a: float
    discrete_b: float
    training_nrmse: float
    training_r2: float
