"""Validation for capture-only physical serial experiment evidence bundles."""
from __future__ import annotations

import hashlib
import json
import math
import struct
from dataclasses import dataclass
from pathlib import Path


SCHEMA_VERSION = "octolab.serial-experiment/v1"
# Fixed physical-MCU mapping (no inference): 236/240 are RPM scaled to the
# normalized command/output domain, 235 is torque with a fixed 0.42 conversion,
# 248 is added to output to reconstruct reference, and 249/250 are mandatory
# u32 sequence/timestamp-us frames that define the captured time axis.
OCTOLINK_V1_RAW_FORMAT = "octolink.serial.raw/v1"
FIXED_SIGNAL_MAP = {
    "sampleStart": 230,
    "motorId": 231,
    "inputAppliedTorque": 235,
    "inputCommandRpm": 236,
    "outputRpm": 240,
    "temperature": 242,
    "controlError": 248,
    "sampleSequence": 249,
    "mcuTimestampUs": 250,
}


@dataclass(frozen=True)
class PhysicalExperimentEvidence:
    directory: Path
    manifest: dict[str, object]
    raw_bytes: bytes
    capture_bytes: bytes
    capture_records: list[dict[str, object]]


def read_serial_experiment_manifest(directory: str | Path) -> dict[str, object]:
    return read_serial_experiment_evidence(directory).manifest


def read_serial_experiment_evidence(directory: str | Path) -> PhysicalExperimentEvidence:
    """Reject altered or unsafe claims before a captured run is consumed.

    This does not identify a plant or perform a hardware closed-loop test.  It
    only validates the immutable raw-capture evidence produced by desktop.
    """
    root = Path(directory).expanduser().resolve()
    manifest_path = root / "manifest.json"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except FileNotFoundError as error:
        raise ValueError("serial experiment manifest is missing") from error
    except json.JSONDecodeError as error:
        raise ValueError(f"invalid serial experiment manifest: {error.msg}") from error
    if manifest.get("schemaVersion") != SCHEMA_VERSION:
        raise ValueError("unsupported serial experiment schema")
    if manifest.get("hardwareClosedLoopTested") is not False:
        raise ValueError("serial capture must not claim a hardware closed-loop test")
    if manifest.get("pcDisconnectIsSafetyControl") is not False:
        raise ValueError("PC disconnect cannot be declared a safety control")
    if manifest.get("status") not in {"finished", "aborted"}:
        raise ValueError("serial experiment is not finalized")
    raw = _validate_attachment(root, manifest.get("rawTelemetry"), "telemetry.bin")
    capture = _validate_attachment(root, manifest.get("captureMetadata"), "capture.jsonl")
    raw_entry = manifest["rawTelemetry"]
    assert isinstance(raw_entry, dict)
    if raw_entry.get("format") != OCTOLINK_V1_RAW_FORMAT:
        raise ValueError("unsupported physical serial raw telemetry format")
    try:
        capture_records = [json.loads(line) for line in capture.decode("utf-8").splitlines() if line]
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError("capture metadata is not valid JSON lines") from error
    if not all(isinstance(record, dict) for record in capture_records):
        raise ValueError("capture metadata records must be objects")
    return PhysicalExperimentEvidence(root, manifest, raw, capture, capture_records)


def _validate_attachment(root: Path, entry: object, expected_name: str) -> bytes:
    if not isinstance(entry, dict):
        raise ValueError(f"{expected_name} manifest entry is missing")
    if entry.get("path") != expected_name:
        raise ValueError(f"unexpected {expected_name} path")
    expected_hash, expected_length = entry.get("sha256"), entry.get("byteLength")
    if not isinstance(expected_hash, str) or len(expected_hash) != 64:
        raise ValueError(f"invalid {expected_name} checksum")
    if not isinstance(expected_length, int) or expected_length < 0:
        raise ValueError(f"invalid {expected_name} length")
    data = (root / expected_name).read_bytes()
    if len(data) != expected_length or hashlib.sha256(data).hexdigest() != expected_hash:
        raise ValueError(f"{expected_name} integrity check failed")
    return data


def decode_fixed_octolink_samples(evidence: PhysicalExperimentEvidence) -> list[tuple[int, float, float, float, float, float | None]]:
    """Decode the fixed physical-MCU mapping into canonical control samples.

    Each sample must be a complete 230/231/235/236/240/242/248/249/250 frame
    group. Frame 249 carries the sequence and frame 250 the MCU timestamp in
    microseconds. capture.jsonl is PC-chunk evidence only.
    """
    role = evidence.manifest.get("experimentRole")
    if role not in {"identification-training", "independent-validation"}:
        raise ValueError("physical serial experiment role is missing or invalid")
    groups = _group_frames(_decode_frames(evidence.raw_bytes))
    result: list[tuple[int, float, float, float, float, float | None]] = []
    previous_time = -math.inf
    previous_sequence: int | None = None
    for index, group in enumerate(groups):
        timestamp_us = group[FIXED_SIGNAL_MAP["mcuTimestampUs"]]
        sequence = group[FIXED_SIGNAL_MAP["sampleSequence"]]
        if timestamp_us <= previous_time * 1_000_000.0:
            raise ValueError("physical MCU timestamps must be strictly increasing")
        if previous_sequence is not None and sequence != previous_sequence + 1:
            raise ValueError("physical MCU sequence has a gap")
        previous_time = timestamp_us / 1_000_000.0
        previous_sequence = sequence
        command = group[FIXED_SIGNAL_MAP["inputCommandRpm"]] / 1000.0
        applied = group[FIXED_SIGNAL_MAP["inputAppliedTorque"]] / 0.42
        output = group[FIXED_SIGNAL_MAP["outputRpm"]] / 1000.0
        reference = output + group[FIXED_SIGNAL_MAP["controlError"]]
        if not all(math.isfinite(value) for value in (command, applied, output, reference)):
            raise ValueError("physical serial sample contains a non-finite mapped value")
        result.append((index, previous_time, command, applied, output, reference))
    if len(result) < 100:
        raise ValueError("at least 100 physical serial samples are required")
    return result


def _decode_frames(data: bytes) -> list[tuple[int, float]]:
    frames: list[tuple[int, float]] = []
    cursor = 0
    while cursor < len(data):
        if len(data) - cursor < 10 or data[cursor:cursor + 2] != b"\xA5\x5A":
            raise ValueError("invalid or incomplete OctoLink binary frame")
        if data[cursor + 2] != 1:
            raise ValueError("unsupported OctoLink binary frame version")
        var_id = data[cursor + 3] | (data[cursor + 4] << 8)
        value_type, shape_len = data[cursor + 5], data[cursor + 6]
        if shape_len != 0:
            raise ValueError("fixed physical signal map only accepts scalar frames")
        payload_length_offset = cursor + 7
        payload_length = data[payload_length_offset] | (data[payload_length_offset + 1] << 8)
        payload_start = payload_length_offset + 2
        crc_index = payload_start + payload_length
        if crc_index >= len(data):
            raise ValueError("incomplete OctoLink binary payload")
        crc = 0
        for value in data[cursor + 2:crc_index]:
            crc ^= value
        if crc != data[crc_index]:
            raise ValueError("OctoLink binary CRC check failed")
        payload = data[payload_start:crc_index]
        if value_type == 3 and len(payload) == 4:
            value = struct.unpack("<f", payload)[0]
        elif value_type == 2 and len(payload) == 4:
            value = float(struct.unpack("<I", payload)[0])
        elif value_type == 7 and len(payload) == 1:
            value = float(payload[0])
        else:
            raise ValueError("unsupported OctoLink binary value in physical signal map")
        if not math.isfinite(value):
            raise ValueError("non-finite OctoLink binary value")
        frames.append((var_id, value))
        cursor = crc_index + 1
    return frames


def _group_frames(frames: list[tuple[int, float]]) -> list[dict[int, float]]:
    required = set(FIXED_SIGNAL_MAP.values())
    groups: list[dict[int, float]] = []
    current: dict[int, float] | None = None
    for var_id, value in frames:
        if var_id == FIXED_SIGNAL_MAP["sampleStart"]:
            if current is not None:
                if set(current) != required:
                    raise ValueError("incomplete physical binary sample frame group")
                groups.append(current)
            current = {var_id: value}
            continue
        if current is None:
            raise ValueError("physical binary stream starts without a sample frame")
        if var_id in current:
            raise ValueError("duplicate frame in physical binary sample group")
        current[var_id] = value
    if current is None or set(current) != required:
        raise ValueError("incomplete physical binary sample frame group")
    groups.append(current)
    return groups
