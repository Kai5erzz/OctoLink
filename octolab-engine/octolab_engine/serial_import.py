"""Validated import for telemetry captured from a serial source.

The desktop process owns serial I/O.  This module intentionally consumes the
immutable Run Bundle it writes, so analysis is reproducible and can also be
run without a connected device.
"""
from __future__ import annotations

import csv
import hashlib
import json
import math
from dataclasses import dataclass
from pathlib import Path

from .domain import Sample
from .serial_experiment import decode_fixed_octolink_samples, read_serial_experiment_evidence


SCHEMA_VERSION = "octolab.run-bundle/v1"
RAW_TELEMETRY_FORMAT = "octolink.binary/v1"
TELEMETRY_COLUMNS = (
    "sample_index", "mcu_time_s", "input_command", "input_applied", "output", "reference",
)


@dataclass(frozen=True)
class ImportedBundle:
    directory: Path
    manifest: dict[str, object]
    samples: list[Sample]
    telemetry_sha256: str
    raw_telemetry_sha256: str | None
    source_kind: str = "run-bundle-v1"
    telemetry_bytes: bytes | None = None
    capture_bytes: bytes | None = None
    source_manifest: dict[str, object] | None = None


def read_run_bundle(directory: str | Path) -> ImportedBundle:
    """Read a V1 bundle and reject incomplete, altered, or malformed telemetry."""
    root = Path(directory).expanduser().resolve()
    manifest_path, telemetry_path = root / "manifest.json", root / "telemetry.csv"
    if not manifest_path.is_file() or not telemetry_path.is_file():
        raise ValueError("run bundle must contain manifest.json and telemetry.csv")
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise ValueError(f"invalid run bundle manifest: {error.msg}") from error
    if manifest.get("schemaVersion") != SCHEMA_VERSION:
        raise ValueError("unsupported run bundle schema")
    digest = hashlib.sha256(telemetry_path.read_bytes()).hexdigest()
    if manifest.get("telemetry") != "telemetry.csv" or manifest.get("telemetrySha256") != digest:
        raise ValueError("telemetry integrity check failed")
    try:
        with telemetry_path.open("r", encoding="utf-8", newline="") as handle:
            rows = list(csv.DictReader(handle))
    except csv.Error as error:
        raise ValueError(f"invalid telemetry CSV: {error}") from error
    if not rows or tuple(rows[0]) != TELEMETRY_COLUMNS:
        raise ValueError("telemetry CSV does not have the required V1 columns")
    samples: list[Sample] = []
    last_time = -math.inf
    for expected_index, row in enumerate(rows):
        try:
            index = int(row["sample_index"])
            values = [float(row[key]) for key in TELEMETRY_COLUMNS[1:5]]
            reference = None if row["reference"] == "" else float(row["reference"])
        except (TypeError, ValueError) as error:
            raise ValueError(f"invalid telemetry row {expected_index + 2}") from error
        if index != expected_index or not all(math.isfinite(value) for value in values):
            raise ValueError(f"invalid telemetry sequence at row {expected_index + 2}")
        if reference is not None and not math.isfinite(reference):
            raise ValueError(f"invalid reference at row {expected_index + 2}")
        if values[0] <= last_time:
            raise ValueError("mcu_time_s must be strictly increasing")
        last_time = values[0]
        samples.append(Sample(index, *values, reference))
    if manifest.get("sampleCount") != len(samples):
        raise ValueError("manifest sample count does not match telemetry")
    if len(samples) < 100:
        raise ValueError("at least 100 serial telemetry samples are required")
    raw_telemetry_sha256 = _validate_raw_telemetry(root, manifest)
    return ImportedBundle(root, manifest, samples, digest, raw_telemetry_sha256)


def read_serial_source(directory: str | Path) -> ImportedBundle:
    """Accept either a normalized V1 bundle or finalized physical evidence."""
    root = Path(directory).expanduser().resolve()
    try:
        manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    except FileNotFoundError as error:
        raise ValueError("serial source manifest is missing") from error
    except json.JSONDecodeError as error:
        raise ValueError(f"invalid serial source manifest: {error.msg}") from error
    if manifest.get("schemaVersion") == SCHEMA_VERSION:
        return read_run_bundle(root)
    if manifest.get("schemaVersion") != "octolab.serial-experiment/v1":
        raise ValueError("unsupported serial source schema")
    evidence = read_serial_experiment_evidence(root)
    rows = decode_fixed_octolink_samples(evidence)
    role = evidence.manifest.get("experimentRole")
    assert isinstance(role, str)
    samples = [Sample(*row) for row in rows]
    telemetry_bytes = _encode_telemetry_csv(samples)
    telemetry_sha256 = hashlib.sha256(telemetry_bytes).hexdigest()
    timestamps = [sample.time_seconds for sample in samples]
    dt = sum(right - left for left, right in zip(timestamps, timestamps[1:])) / (len(timestamps) - 1)
    if not (0.001 <= dt <= 1.0):
        raise ValueError("physical serial sample period is outside the supported range")
    converted_manifest: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "runId": evidence.manifest.get("runId"),
        "role": role,
        "excitation": "physical-serial-capture",
        "samplePeriodSeconds": dt,
        "sampleCount": len(samples),
        "signals": ["input_command", "input_applied", "output", "reference"],
        "telemetry": "telemetry.csv",
        "telemetrySha256": telemetry_sha256,
        "rawTelemetry": evidence.manifest["rawTelemetry"],
        "hardwareClosedLoopTested": False,
        "sourceSchemaVersion": "octolab.serial-experiment/v1",
    }
    raw = converted_manifest["rawTelemetry"]
    assert isinstance(raw, dict)
    raw_sha256 = raw.get("sha256")
    assert isinstance(raw_sha256, str)
    return ImportedBundle(
        root, converted_manifest, samples, telemetry_sha256, raw_sha256,
        source_kind="physical-serial-experiment-v1", telemetry_bytes=telemetry_bytes,
        capture_bytes=evidence.capture_bytes, source_manifest=evidence.manifest,
    )


def _validate_raw_telemetry(root: Path, manifest: dict[str, object]) -> str | None:
    """Validate the optional raw-wire evidence emitted by the virtual MCU.

    The existing V1 CSV contract remains sufficient for legacy and real-device
    imports.  When a bundle declares raw evidence, however, it is integrity
    checked and carried forward exactly rather than silently ignored.
    """
    raw = manifest.get("rawTelemetry")
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("raw telemetry manifest entry must be an object")
    if raw.get("format") not in {RAW_TELEMETRY_FORMAT, "octolink.serial.raw/v1"} or raw.get("path") != "telemetry.bin":
        raise ValueError("unsupported raw telemetry evidence")
    expected_sha256 = raw.get("sha256")
    expected_length = raw.get("byteLength")
    if not isinstance(expected_sha256, str) or len(expected_sha256) != 64:
        raise ValueError("raw telemetry checksum is invalid")
    if not isinstance(expected_length, int) or expected_length < 1:
        raise ValueError("raw telemetry byte length is invalid")
    binary_path = root / "telemetry.bin"
    if not binary_path.is_file():
        raise ValueError("declared raw telemetry is missing")
    data = binary_path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if len(data) != expected_length or digest != expected_sha256:
        raise ValueError("raw telemetry integrity check failed")
    return digest


def copy_run_bundle(source: ImportedBundle, target: Path) -> dict[str, object]:
    """Copy exact source bytes to the analysis run, retaining its V1 checksum."""
    target.mkdir(parents=True, exist_ok=False)
    if source.telemetry_bytes is not None:
        (target / "telemetry.csv").write_bytes(source.telemetry_bytes)
        (target / "manifest.json").write_text(
            json.dumps(source.manifest, sort_keys=True, separators=(",", ":")) + "\n", encoding="utf-8"
        )
        if source.capture_bytes is not None:
            (target / "capture.jsonl").write_bytes(source.capture_bytes)
        if source.source_manifest is not None:
            (target / "physical-source-manifest.json").write_text(
                json.dumps(source.source_manifest, sort_keys=True, separators=(",", ":")) + "\n", encoding="utf-8"
            )
    else:
        for name in ("manifest.json", "telemetry.csv", "events.jsonl"):
            source_path = source.directory / name
            if source_path.is_file():
                (target / name).write_bytes(source_path.read_bytes())
    if source.raw_telemetry_sha256 is not None:
        source_path = source.directory / "telemetry.bin"
        (target / "telemetry.bin").write_bytes(source_path.read_bytes())
    return {
        "sourcePath": str(source.directory),
        "telemetrySha256": source.telemetry_sha256,
        "rawTelemetrySha256": source.raw_telemetry_sha256,
        "runId": source.manifest.get("runId"),
        "sourceKind": source.source_kind,
    }


def _encode_telemetry_csv(samples: list[Sample]) -> bytes:
    lines = [",".join(TELEMETRY_COLUMNS)]
    for sample in samples:
        lines.append(
            f"{sample.index},{sample.time_seconds:.9f},{sample.input_command:.12g},"
            f"{sample.input_applied:.12g},{sample.output:.12g},"
            f"{'' if sample.reference is None else format(sample.reference, '.12g')}"
        )
    return ("\n".join(lines) + "\n").encode("utf-8")
