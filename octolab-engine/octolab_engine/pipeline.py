from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

from .domain import IdentifiedModel, PlantTruth
from .identification import identify_fopdt, predict, validate_model
from .robustness import run_robustness_benchmark
from .run_bundle import write_run_bundle
from .serial_import import copy_run_bundle, read_serial_source
from .simulation import (
    simulate_open_loop,
    training_commands,
    validation_commands,
)


SCHEMA_VERSION = "octolab.report/v2"
PREVIEW_LIMIT = 240


def _stable_run_id(seed: int) -> str:
    digest = hashlib.sha256(f"octolab-v1:{seed}".encode("ascii")).hexdigest()[:10]
    return f"demo-seed-{seed:06d}-{digest}"


def _allocate_run_directory(output_root: Path, seed: int) -> tuple[str, Path]:
    """Atomically allocate a new immutable run directory without overwriting history."""
    base_id = _stable_run_id(seed)
    for sequence in range(1, 10_000):
        run_id = base_id if sequence == 1 else f"{base_id}-r{sequence:03d}"
        run_dir = output_root / run_id
        try:
            run_dir.mkdir(parents=True, exist_ok=False)
            return run_id, run_dir
        except FileExistsError:
            continue
    raise RuntimeError(f"could not allocate run directory for {base_id}")


def _model_dict(model: IdentifiedModel) -> dict[str, object]:
    return {
        "method": "FOPDT discrete least-squares with delay grid search",
        "inputSignal": "recorded input_applied",
        "gain": model.gain,
        "tauSeconds": model.tau_seconds,
        "delaySeconds": model.delay_seconds,
        "delaySamples": model.delay_samples,
        "intercept": model.intercept,
        "discreteA": model.discrete_a,
        "discreteB": model.discrete_b,
        "training": {"nrmse": model.training_nrmse, "r2": model.training_r2},
    }


def _check(name: str, actual: float | int, operator: str, limit: float | int) -> dict[str, object]:
    comparisons = {
        "<": actual < limit,
        "<=": actual <= limit,
        ">=": actual >= limit,
        "==": actual == limit,
    }
    return {
        "name": name,
        "passed": comparisons[operator],
        "actual": actual,
        "operator": operator,
        "limit": limit,
    }


def _preview_indices(count: int, limit: int = PREVIEW_LIMIT) -> list[int]:
    if count <= limit:
        return list(range(count))
    return [round(position * (count - 1) / (limit - 1)) for position in range(limit)]


def _build_preview(
    validation_samples: list,
    validation_prediction: list[float],
) -> dict[str, list[dict[str, float]]]:
    independent = [
        {
            "timeSeconds": validation_samples[index].time_seconds,
            "input": validation_samples[index].input_applied,
            "actual": validation_samples[index].output,
            "predicted": validation_prediction[index],
        }
        for index in _preview_indices(len(validation_samples))
    ]

    return {"independentValidation": independent}


def _markdown_report(report: dict[str, object]) -> str:
    identification = report["identification"]
    validation = report["validation"]
    assert isinstance(identification, dict)
    assert isinstance(validation, dict)
    open_loop = validation["openLoop"]
    assert isinstance(open_loop, dict)
    validation_fit = open_loop["validation"]
    assert isinstance(validation_fit, dict)
    imported = "import" in report
    lines = [
        "# OctoLab system-identification report",
        "",
        f"- Run: `{report['runId']}`",
        f"- Overall: **{'PASS' if report['passed'] else 'FAIL'}**",
        f"- Data source: `{'verified serial bundles' if imported else 'deterministic simulation'}`",
        "",
        "## Identification",
        "",
        f"- Transfer function: `G(s) = {identification['gain']:.6f} * exp(-{identification['delaySeconds']:.6f}s) / ({identification['tauSeconds']:.6f}s + 1)`",
        f"- Method: `{identification['method']}`",
        f"- Training fit: NRMSE `{identification['training']['nrmse']:.4f}`, R2 `{identification['training']['r2']:.4f}`",
        f"- Independent validation fit: NRMSE `{validation_fit['nrmse']:.4f}`, R2 `{validation_fit['r2']:.4f}`",
        "",
        "## Acceptance checks",
        "",
    ]
    for check in validation["checks"]:
        lines.append(
            f"- {'PASS' if check['passed'] else 'FAIL'} - {check['name']}: "
            f"`{check['actual']}` {check['operator']} `{check['limit']}`"
        )
    lines.extend(["", "OctoLab outputs an identified transfer function and independent-validation metrics. All hardware data paths remain read-only.", ""])
    return "\n".join(lines)


def run_demo(output_dir: str | Path, seed: int) -> dict[str, object]:
    output_root = Path(output_dir).expanduser().resolve()
    output_root.mkdir(parents=True, exist_ok=True)
    run_id, run_dir = _allocate_run_directory(output_root, seed)
    created_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    truth = PlantTruth()
    dt = truth.sample_period_seconds
    train_count = round(34.0 / dt)
    validation_count = round(28.0 / dt)
    training = simulate_open_loop(training_commands(seed, train_count, dt), truth, seed + 101)
    validation_samples = simulate_open_loop(
        validation_commands(seed, validation_count, dt), truth, seed + 202
    )

    write_run_bundle(
        run_dir / "training-run",
        f"{run_id}-train",
        "identification-training",
        "seeded-variable-amplitude-prbs",
        seed,
        dt,
        training,
    )
    write_run_bundle(
        run_dir / "validation-run",
        f"{run_id}-validate",
        "independent-validation",
        "seeded-multisine",
        seed,
        dt,
        validation_samples,
    )

    model = identify_fopdt(training, dt)
    validation_fit = validate_model(validation_samples, model)
    validation_prediction = predict(validation_samples, model)
    robustness = run_robustness_benchmark(seed)

    gain_error = abs(model.gain - truth.gain) / truth.gain
    tau_error = abs(model.tau_seconds - truth.tau_seconds) / truth.tau_seconds
    delay_error_samples = abs(model.delay_samples - truth.delay_samples)
    thresholds: dict[str, float | int] = {
        "gainRelativeErrorMax": 0.15,
        "tauRelativeErrorMax": 0.15,
        "delayErrorSamplesMax": 2,
        "validationNrmseMax": 0.20,
        "validationR2Min": 0.90,
    }
    checks = [
        _check("gain relative error", gain_error, "<", thresholds["gainRelativeErrorMax"]),
        _check("time-constant relative error", tau_error, "<", thresholds["tauRelativeErrorMax"]),
        _check("delay error in samples", delay_error_samples, "<=", thresholds["delayErrorSamplesMax"]),
        _check("independent validation NRMSE", validation_fit["nrmse"], "<", thresholds["validationNrmseMax"]),
        _check("independent validation R2", validation_fit["r2"], ">=", thresholds["validationR2Min"]),
        _check("robustness benchmark passes all scenarios", int(bool(robustness["passed"])), "==", 1),
    ]

    report: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "runId": run_id,
        "runDir": str(run_dir),
        "createdAt": created_at,
        "seed": seed,
        "plant": {
            "id": "jc4310-fopdt-sim-v1",
            "name": "JC4310-like delayed actuator simulator",
            "samplePeriodSeconds": dt,
            "trainingExcitation": "seeded-variable-amplitude-prbs",
            "validationExcitation": "seeded-multisine",
        },
        "truth": truth.to_dict(),
        "identification": {**_model_dict(model), "validation": validation_fit},
        "validation": {
            "thresholds": thresholds,
            "parameterRecovery": {
                "gainRelativeError": gain_error,
                "tauRelativeError": tau_error,
                "delayErrorSamples": delay_error_samples,
            },
            "openLoop": {
                "training": {"nrmse": model.training_nrmse, "r2": model.training_r2},
                "validation": validation_fit,
            },
            "checks": checks,
            "robustness": robustness,
        },
        "preview": _build_preview(validation_samples, validation_prediction),
        "artifacts": {
            "reportJson": "report.json",
            "reportMarkdown": "report.md",
            "trainingRun": "training-run",
            "validationRun": "validation-run",
        },
        "passed": all(bool(check["passed"]) for check in checks),
    }
    (run_dir / "report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    (run_dir / "report.md").write_text(_markdown_report(report), encoding="utf-8")
    return report


def run_serial_import(
    output_dir: str | Path, training_bundle: str | Path, validation_bundle: str | Path, seed: int = 42
) -> dict[str, object]:
    """Identify an input-output model using two independently captured V1 bundles.

    The imported signal is never silently regenerated or repaired.  Both source
    bundles are checksum-verified before an immutable analysis record is made.
    """
    training_source = read_serial_source(training_bundle)
    validation_source = read_serial_source(validation_bundle)
    if training_source.manifest.get("role") != "identification-training":
        raise ValueError("training bundle role must be identification-training")
    if validation_source.manifest.get("role") != "independent-validation":
        raise ValueError("validation bundle role must be independent-validation")
    dt = float(training_source.manifest.get("samplePeriodSeconds", 0.0))
    validation_dt = float(validation_source.manifest.get("samplePeriodSeconds", 0.0))
    if not (0.001 <= dt <= 1.0) or abs(dt - validation_dt) > 1e-9:
        raise ValueError("training and validation sample periods must match")

    output_root = Path(output_dir).expanduser().resolve()
    output_root.mkdir(parents=True, exist_ok=True)
    run_id, run_dir = _allocate_run_directory(output_root, seed)
    created_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    imported = {
        "training": copy_run_bundle(training_source, run_dir / "training-run"),
        "validation": copy_run_bundle(validation_source, run_dir / "validation-run"),
    }
    source_kinds = {training_source.source_kind, validation_source.source_kind}
    import_source = (
        "physical-serial-experiment-v1"
        if source_kinds == {"physical-serial-experiment-v1"}
        else "serial-run-bundle-v1"
        if source_kinds == {"run-bundle-v1"}
        else "mixed-serial-source-v1"
    )
    model = identify_fopdt(training_source.samples, dt)
    validation_fit = validate_model(validation_source.samples, model)
    prediction = predict(validation_source.samples, model)
    thresholds = {"validationNrmseMax": 0.20, "validationR2Min": 0.90}
    checks = [
        _check("independent validation NRMSE", validation_fit["nrmse"], "<", thresholds["validationNrmseMax"]),
        _check("independent validation R2", validation_fit["r2"], ">=", thresholds["validationR2Min"]),
    ]
    report: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION, "runId": run_id, "runDir": str(run_dir),
        "createdAt": created_at, "seed": seed,
        "plant": {"id": "serial-import-v1", "name": "Imported serial telemetry", "samplePeriodSeconds": dt,
                  "trainingExcitation": training_source.manifest.get("excitation"), "validationExcitation": validation_source.manifest.get("excitation")},
        "identification": {**_model_dict(model), "validation": validation_fit},
        "validation": {"thresholds": thresholds, "openLoop": {"training": {"nrmse": model.training_nrmse, "r2": model.training_r2}, "validation": validation_fit},
                       "checks": checks},
        "preview": _build_preview(validation_source.samples, prediction),
        "artifacts": {"reportJson": "report.json", "reportMarkdown": "report.md", "trainingRun": "training-run", "validationRun": "validation-run"},
        "import": {"source": import_source, "bundles": imported, "hardwareClosedLoopTested": False},
        "passed": all(bool(check["passed"]) for check in checks),
    }
    (run_dir / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    (run_dir / "report.md").write_text(_markdown_report(report), encoding="utf-8")
    return report
