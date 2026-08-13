from __future__ import annotations

import csv
import hashlib
import json
from pathlib import Path

from .domain import Sample


def _json_bytes(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def write_samples(path: Path, samples: list[Sample]) -> None:
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(
            ["sample_index", "mcu_time_s", "input_command", "input_applied", "output", "reference"]
        )
        for sample in samples:
            writer.writerow(
                [
                    sample.index,
                    f"{sample.time_seconds:.9f}",
                    f"{sample.input_command:.12g}",
                    f"{sample.input_applied:.12g}",
                    f"{sample.output:.12g}",
                    "" if sample.reference is None else f"{sample.reference:.12g}",
                ]
            )


def write_run_bundle(
    directory: Path,
    run_id: str,
    role: str,
    excitation: str,
    seed: int,
    sample_period_seconds: float,
    samples: list[Sample],
) -> dict[str, object]:
    directory.mkdir(parents=True, exist_ok=True)
    telemetry_path = directory / "telemetry.csv"
    write_samples(telemetry_path, samples)
    telemetry_sha256 = hashlib.sha256(telemetry_path.read_bytes()).hexdigest()
    manifest: dict[str, object] = {
        "schemaVersion": "octolab.run-bundle/v1",
        "runId": run_id,
        "role": role,
        "excitation": excitation,
        "seed": seed,
        "samplePeriodSeconds": sample_period_seconds,
        "sampleCount": len(samples),
        "signals": ["input_command", "input_applied", "output"],
        "telemetry": "telemetry.csv",
        "telemetrySha256": telemetry_sha256,
    }
    (directory / "manifest.json").write_bytes(_json_bytes(manifest) + b"\n")
    (directory / "events.jsonl").write_text(
        json.dumps({"type": "RUN_FINISHED", "sampleCount": len(samples)}, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return manifest

