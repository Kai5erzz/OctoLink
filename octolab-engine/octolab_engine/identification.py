from __future__ import annotations

import math

from .domain import IdentifiedModel, Sample


def _solve_three_by_three(matrix: list[list[float]], vector: list[float]) -> tuple[float, float, float]:
    augmented = [row[:] + [rhs] for row, rhs in zip(matrix, vector)]
    for column in range(3):
        pivot = max(range(column, 3), key=lambda row: abs(augmented[row][column]))
        if abs(augmented[pivot][column]) < 1e-12:
            raise ValueError("singular identification matrix")
        augmented[column], augmented[pivot] = augmented[pivot], augmented[column]
        divisor = augmented[column][column]
        augmented[column] = [value / divisor for value in augmented[column]]
        for row in range(3):
            if row == column:
                continue
            factor = augmented[row][column]
            augmented[row] = [
                augmented[row][item] - factor * augmented[column][item] for item in range(4)
            ]
    return augmented[0][3], augmented[1][3], augmented[2][3]


def _fit_discrete(samples: list[Sample], delay_samples: int) -> tuple[float, float, float]:
    # y[k+1] = a*y[k] + b*u_applied[k-delay] + c
    rows: list[tuple[float, float, float, float]] = []
    for k in range(delay_samples, len(samples) - 1):
        applied = samples[k - delay_samples].input_applied
        rows.append((samples[k].output, applied, 1.0, samples[k + 1].output))

    xtx = [[0.0] * 3 for _ in range(3)]
    xty = [0.0] * 3
    for x0, x1, x2, target in rows:
        x = (x0, x1, x2)
        for i in range(3):
            xty[i] += x[i] * target
            for j in range(3):
                xtx[i][j] += x[i] * x[j]
    return _solve_three_by_three(xtx, xty)


def predict(samples: list[Sample], model: IdentifiedModel) -> list[float]:
    if not samples:
        return []
    predicted = [samples[0].output]
    for k in range(len(samples) - 1):
        input_index = k - model.delay_samples
        applied = samples[input_index].input_applied if input_index >= 0 else 0.0
        predicted.append(
            model.discrete_a * predicted[-1] + model.discrete_b * applied + model.intercept
        )
    return predicted


def fit_metrics(actual: list[float], predicted: list[float], discard: int = 0) -> dict[str, float]:
    actual = actual[discard:]
    predicted = predicted[discard:]
    if not actual or len(actual) != len(predicted):
        raise ValueError("metric inputs must have the same non-zero length")
    errors = [observed - estimate for observed, estimate in zip(actual, predicted)]
    mse = sum(error * error for error in errors) / len(errors)
    rmse = math.sqrt(mse)
    span = max(actual) - min(actual)
    nrmse = rmse / span if span > 1e-12 else math.inf
    mean = sum(actual) / len(actual)
    total = sum((value - mean) ** 2 for value in actual)
    residual = sum(error * error for error in errors)
    r2 = 1.0 - residual / total if total > 1e-12 else -math.inf
    return {"rmse": rmse, "nrmse": nrmse, "r2": r2}


def identify_fopdt(samples: list[Sample], dt: float, max_delay_samples: int = 12) -> IdentifiedModel:
    if len(samples) < 100:
        raise ValueError("at least 100 samples are required for identification")
    best: tuple[float, IdentifiedModel] | None = None
    for delay in range(max_delay_samples + 1):
        try:
            a, b, intercept = _fit_discrete(samples, delay)
        except ValueError:
            continue
        if not (0.0 < a < 0.9999) or b <= 0.0:
            continue
        tau = -dt / math.log(a)
        gain = b / (1.0 - a)
        if not (0.02 <= tau <= 10.0 and 0.05 <= gain <= 20.0):
            continue
        provisional = IdentifiedModel(
            gain=gain,
            tau_seconds=tau,
            delay_seconds=delay * dt,
            delay_samples=delay,
            sample_period_seconds=dt,
            intercept=intercept,
            discrete_a=a,
            discrete_b=b,
            training_nrmse=math.inf,
            training_r2=-math.inf,
        )
        metrics = fit_metrics(
            [sample.output for sample in samples],
            predict(samples, provisional),
            discard=max_delay_samples + 2,
        )
        candidate = IdentifiedModel(
            **{
                **provisional.__dict__,
                "training_nrmse": metrics["nrmse"],
                "training_r2": metrics["r2"],
            }
        )
        if best is None or metrics["nrmse"] < best[0]:
            best = (metrics["nrmse"], candidate)
    if best is None:
        raise ValueError("no physically valid FOPDT model could be identified")
    return best[1]


def validate_model(samples: list[Sample], model: IdentifiedModel) -> dict[str, float]:
    return fit_metrics(
        [sample.output for sample in samples],
        predict(samples, model),
        discard=model.delay_samples + 2,
    )

