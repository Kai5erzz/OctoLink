from __future__ import annotations

import hashlib
import io
import json
import struct
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from octolab_engine.cli import main
from octolab_engine.pipeline import run_demo, run_serial_import
from octolab_engine.serial_import import read_run_bundle
from octolab_engine.serial_experiment import read_serial_experiment_manifest


class DemoPipelineTests(unittest.TestCase):
    SEEDS = (7, 19, 41)

    @staticmethod
    def _octolink_frame(var_id: int, value_type: int, payload: bytes) -> bytes:
        frame = bytearray((0xA5, 0x5A, 1, var_id & 0xFF, var_id >> 8, value_type, 0))
        frame.extend(struct.pack("<H", len(payload)))
        frame.extend(payload)
        crc = 0
        for value in frame[2:]:
            crc ^= value
        frame.append(crc)
        return bytes(frame)

    @classmethod
    def _write_physical_capture(cls, source_bundle: Path, target: Path, role: str) -> None:
        source = read_run_bundle(source_bundle)
        raw = bytearray()
        metadata_lines: list[str] = []
        for sample in source.samples:
            control_error = sample.input_command - sample.output
            raw.extend(cls._octolink_frame(230, 7, b"\x01"))
            raw.extend(cls._octolink_frame(231, 7, b"\x07"))
            raw.extend(cls._octolink_frame(235, 3, struct.pack("<f", sample.input_applied * 0.42)))
            raw.extend(cls._octolink_frame(236, 3, struct.pack("<f", sample.input_command * 1000.0)))
            raw.extend(cls._octolink_frame(240, 3, struct.pack("<f", sample.output * 1000.0)))
            raw.extend(cls._octolink_frame(242, 3, struct.pack("<f", 31.0)))
            raw.extend(cls._octolink_frame(248, 3, struct.pack("<f", control_error)))
            raw.extend(cls._octolink_frame(249, 2, struct.pack("<I", sample.index)))
            raw.extend(cls._octolink_frame(250, 2, struct.pack("<I", round(sample.time_seconds * 1_000_000))))
            metadata_lines.append(json.dumps({"type": "SERIAL_RX", "receiveSequence": sample.index + 1}))
        capture = ("\n".join(metadata_lines) + "\n").encode("utf-8")
        target.mkdir()
        (target / "telemetry.bin").write_bytes(raw)
        (target / "capture.jsonl").write_bytes(capture)
        manifest = {
            "schemaVersion": "octolab.serial-experiment/v1",
            "runId": f"physical-{role}",
            "experimentRole": role,
            "status": "finished",
            "hardwareClosedLoopTested": False,
            "pcDisconnectIsSafetyControl": False,
            "rawTelemetry": {
                "format": "octolink.serial.raw/v1", "path": "telemetry.bin",
                "sha256": hashlib.sha256(raw).hexdigest(), "byteLength": len(raw),
            },
            "captureMetadata": {
                "path": "capture.jsonl", "sha256": hashlib.sha256(capture).hexdigest(),
                "byteLength": len(capture), "droppedSequenceCount": 0,
                "outOfOrderSequenceCount": 0,
            },
        }
        (target / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    def test_three_fixed_seeds_pass_acceptance_gates(self) -> None:
        for seed in self.SEEDS:
            with self.subTest(seed=seed), tempfile.TemporaryDirectory() as temp:
                report = run_demo(temp, seed)
                recovery = report["validation"]["parameterRecovery"]
                open_loop = report["validation"]["openLoop"]

                self.assertTrue(report["passed"])
                self.assertLess(recovery["gainRelativeError"], 0.15)
                self.assertLess(recovery["tauRelativeError"], 0.15)
                self.assertLessEqual(recovery["delayErrorSamples"], 2)
                self.assertLess(open_loop["validation"]["nrmse"], 0.20)
                self.assertGreater(open_loop["validation"]["r2"], 0.90)

    def test_validation_excitation_is_independent(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            report = run_demo(temp, 7)
            plant = report["plant"]
            self.assertNotEqual(plant["trainingExcitation"], plant["validationExcitation"])
            self.assertEqual(plant["trainingExcitation"], "seeded-variable-amplitude-prbs")
            self.assertEqual(plant["validationExcitation"], "seeded-multisine")

    def test_report_and_run_bundles_are_machine_readable(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            report = run_demo(temp, 19)
            run_dir = Path(report["runDir"])
            persisted = json.loads((run_dir / "report.json").read_text(encoding="utf-8"))
            self.assertEqual(persisted, report)
            self.assertTrue((run_dir / "report.md").is_file())
            for bundle_name in ("training-run", "validation-run"):
                manifest = json.loads(
                    (run_dir / bundle_name / "manifest.json").read_text(encoding="utf-8")
                )
                self.assertEqual(manifest["schemaVersion"], "octolab.run-bundle/v1")
                self.assertGreater(manifest["sampleCount"], 100)
                self.assertEqual(len(manifest["telemetrySha256"]), 64)

    def test_report_is_identification_only(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            report = run_demo(temp, 41)
            self.assertEqual(report["schemaVersion"], "octolab.report/v2")
            self.assertNotIn("tuning", report)
            self.assertNotIn("closedLoop", report["validation"])
            self.assertEqual(
                set(report["artifacts"]),
                {"reportJson", "reportMarkdown", "trainingRun", "validationRun"},
            )
            for scenario in report["validation"]["robustness"]["scenarios"]:
                self.assertNotIn("tuning", scenario)
                self.assertNotIn("closedLoop", scenario)

    def test_preview_is_bounded_and_has_chart_ready_fields(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            preview = run_demo(temp, 7)["preview"]
            expected = {
                "independentValidation": {"timeSeconds", "input", "actual", "predicted"},
            }
            self.assertEqual(set(preview), set(expected))
            for series_name, fields in expected.items():
                series = preview[series_name]
                self.assertGreater(len(series), 1)
                self.assertLessEqual(len(series), 240)
                self.assertEqual(set(series[0]), fields)

    def test_robustness_benchmark_passes_diverse_generated_scenarios(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            report = run_demo(temp, 19)
            robustness = report["validation"]["robustness"]
            self.assertGreaterEqual(robustness["scenarioCount"], 12)
            self.assertEqual(robustness["passCount"], robustness["scenarioCount"])
            self.assertEqual(robustness["passRate"], 1.0)
            self.assertTrue(robustness["passed"])
            self.assertGreaterEqual(robustness["worstValidationR2"], 0.90)
            truths = {
                (
                    scenario["truth"]["gain"],
                    scenario["truth"]["tauSeconds"],
                    scenario["truth"]["delaySamples"],
                    scenario["truth"]["deadzone"],
                    scenario["truth"]["measurementNoiseStd"],
                )
                for scenario in robustness["scenarios"]
            }
            self.assertEqual(len(truths), robustness["scenarioCount"])
            self.assertNotIn(
                (1.65, 0.42, 4, 0.025, 0.003),
                truths,
            )

    def test_overall_pass_is_gated_by_robustness(self) -> None:
        failed_robustness = {
            "scenarioCount": 12,
            "passCount": 11,
            "passRate": 11 / 12,
            "worstGainError": 0.16,
            "worstTauError": 0.03,
            "worstDelayErrorSamples": 0,
            "worstValidationNrmse": 0.01,
            "worstValidationR2": 0.98,
            "scenarios": [],
            "passed": False,
        }
        with tempfile.TemporaryDirectory() as temp, patch(
            "octolab_engine.pipeline.run_robustness_benchmark",
            return_value=failed_robustness,
        ):
            report = run_demo(temp, 7)
        self.assertFalse(report["passed"])
        gate = next(
            check
            for check in report["validation"]["checks"]
            if check["name"] == "robustness benchmark passes all scenarios"
        )
        self.assertFalse(gate["passed"])

    def test_cli_emits_one_parseable_report_line(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            stdout = io.StringIO()
            with redirect_stdout(stdout):
                exit_code = main(["demo", "--output-dir", temp, "--seed", "7"])
            lines = stdout.getvalue().splitlines()
            self.assertEqual(exit_code, 0)
            self.assertEqual(len(lines), 1)
            emitted = json.loads(lines[0])
            persisted = json.loads(
                (Path(emitted["runDir"]) / "report.json").read_text(encoding="utf-8")
            )
            self.assertEqual(emitted, persisted)

    def test_repeated_seed_never_overwrites_an_existing_run(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            first = run_demo(temp, 7)
            first_report_path = Path(first["runDir"]) / "report.json"
            first_telemetry_path = Path(first["runDir"]) / "training-run" / "telemetry.csv"
            report_hash_before = hashlib.sha256(first_report_path.read_bytes()).hexdigest()
            telemetry_hash_before = hashlib.sha256(first_telemetry_path.read_bytes()).hexdigest()

            second = run_demo(temp, 7)

            self.assertNotEqual(first["runDir"], second["runDir"])
            self.assertNotEqual(first["runId"], second["runId"])
            self.assertEqual(report_hash_before, hashlib.sha256(first_report_path.read_bytes()).hexdigest())
            self.assertEqual(
                telemetry_hash_before,
                hashlib.sha256(first_telemetry_path.read_bytes()).hexdigest(),
            )
            self.assertEqual(
                telemetry_hash_before,
                hashlib.sha256(
                    (Path(second["runDir"]) / "training-run" / "telemetry.csv").read_bytes()
                ).hexdigest(),
            )
            self.assertEqual(
                first["validation"]["parameterRecovery"],
                second["validation"]["parameterRecovery"],
            )

    def test_serial_import_accepts_virtual_v1_bundles_and_preserves_them(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            generated = run_demo(temp, 7)
            result = run_serial_import(
                temp,
                Path(generated["runDir"]) / "training-run",
                Path(generated["runDir"]) / "validation-run",
                seed=7,
            )
            self.assertTrue(result["passed"])
            self.assertEqual(result["plant"]["id"], "serial-import-v1")
            self.assertFalse(result["import"]["hardwareClosedLoopTested"])
            self.assertNotIn("tuning", result)
            self.assertNotIn("closedLoop", result["validation"])
            self.assertEqual(set(result["preview"]), {"independentValidation"})
            run_files = {path.name for path in Path(result["runDir"]).iterdir() if path.is_file()}
            self.assertFalse(any(name.startswith("closed-loop-") for name in run_files))
            for bundle_name in ("training-run", "validation-run"):
                source = read_run_bundle(Path(generated["runDir"]) / bundle_name)
                imported = read_run_bundle(Path(result["runDir"]) / bundle_name)
                self.assertEqual(source.telemetry_sha256, imported.telemetry_sha256)

    def test_serial_import_rejects_tampered_telemetry(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            generated = run_demo(temp, 7)
            training = Path(generated["runDir"]) / "training-run"
            validation = Path(generated["runDir"]) / "validation-run"
            telemetry = training / "telemetry.csv"
            telemetry.write_text(telemetry.read_text(encoding="utf-8") + "\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "integrity"):
                run_serial_import(temp, training, validation)

    def test_serial_import_preserves_and_validates_declared_raw_wire_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            generated = run_demo(temp, 7)
            training = Path(generated["runDir"]) / "training-run"
            validation = Path(generated["runDir"]) / "validation-run"
            for bundle in (training, validation):
                # A valid OctoLink-v1-looking frame is enough here: the importer
                # verifies immutable evidence, while the desktop owns decoding.
                raw = b"\xA5\x5A\x01\xE6\x00\x07\x00\x01\x00\x01\xE0"
                (bundle / "telemetry.bin").write_bytes(raw)
                manifest_path = bundle / "manifest.json"
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                manifest["rawTelemetry"] = {
                    "format": "octolink.binary/v1",
                    "path": "telemetry.bin",
                    "sha256": hashlib.sha256(raw).hexdigest(),
                    "byteLength": len(raw),
                    "framesPerSample": 7,
                }
                manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

            result = run_serial_import(temp, training, validation, seed=7)
            imported_training = Path(result["runDir"]) / "training-run"
            self.assertEqual(
                (training / "telemetry.bin").read_bytes(),
                (imported_training / "telemetry.bin").read_bytes(),
            )
            self.assertEqual(
                result["import"]["bundles"]["training"]["rawTelemetrySha256"],
                hashlib.sha256((training / "telemetry.bin").read_bytes()).hexdigest(),
            )

            (training / "telemetry.bin").write_bytes(b"tampered")
            with self.assertRaisesRegex(ValueError, "raw telemetry integrity"):
                read_run_bundle(training)

    def test_physical_serial_capture_manifest_requires_raw_evidence_and_safe_claims(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            raw = b"raw serial bytes"
            metadata = b'{"type":"SERIAL_RX","mcuSequence":7}\n'
            (root / "telemetry.bin").write_bytes(raw)
            (root / "capture.jsonl").write_bytes(metadata)
            manifest = {
                "schemaVersion": "octolab.serial-experiment/v1",
                "status": "finished",
                "hardwareClosedLoopTested": False,
                "pcDisconnectIsSafetyControl": False,
                "rawTelemetry": {
                    "format": "octolink.serial.raw/v1", "path": "telemetry.bin",
                    "sha256": hashlib.sha256(raw).hexdigest(),
                    "byteLength": len(raw),
                },
                "captureMetadata": {
                    "path": "capture.jsonl",
                    "sha256": hashlib.sha256(metadata).hexdigest(),
                    "byteLength": len(metadata),
                },
            }
            (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            self.assertEqual(read_serial_experiment_manifest(root)["status"], "finished")
            (root / "telemetry.bin").write_bytes(b"altered")
            with self.assertRaisesRegex(ValueError, "integrity"):
                read_serial_experiment_manifest(root)

    def test_serial_import_identifies_two_simulated_physical_captures(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            generated = run_demo(temp, 20260802)
            training = Path(temp) / "physical-training"
            validation = Path(temp) / "physical-validation"
            self._write_physical_capture(
                Path(generated["runDir"]) / "training-run", training, "identification-training"
            )
            self._write_physical_capture(
                Path(generated["runDir"]) / "validation-run", validation, "independent-validation"
            )
            result = run_serial_import(temp, training, validation, seed=20260802)
            self.assertTrue(result["passed"])
            self.assertFalse(result["import"]["hardwareClosedLoopTested"])
            self.assertEqual(result["import"]["source"], "physical-serial-experiment-v1")
            self.assertEqual(result["import"]["bundles"]["training"]["sourceKind"], "physical-serial-experiment-v1")
            imported_training = Path(result["runDir"]) / "training-run"
            self.assertTrue((imported_training / "telemetry.csv").is_file())
            self.assertTrue((imported_training / "telemetry.bin").is_file())

    def test_physical_serial_import_rejects_crc_missing_frames_and_role_errors(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            generated = run_demo(temp, 7)
            training = Path(temp) / "physical-training"
            validation = Path(temp) / "physical-validation"
            self._write_physical_capture(
                Path(generated["runDir"]) / "training-run", training, "identification-training"
            )
            self._write_physical_capture(
                Path(generated["runDir"]) / "validation-run", validation, "independent-validation"
            )
            raw = bytearray((training / "telemetry.bin").read_bytes())
            raw[-1] ^= 0x01
            (training / "telemetry.bin").write_bytes(raw)
            manifest_path = training / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["rawTelemetry"]["sha256"] = hashlib.sha256(raw).hexdigest()
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "CRC"):
                run_serial_import(temp, training, validation)

            wrong_role = Path(temp) / "wrong-role"
            self._write_physical_capture(
                Path(generated["runDir"]) / "training-run", wrong_role, "wrong-role"
            )
            with self.assertRaisesRegex(ValueError, "role"):
                run_serial_import(temp, wrong_role, validation)

            incomplete = Path(temp) / "incomplete"
            self._write_physical_capture(
                Path(generated["runDir"]) / "training-run", incomplete, "identification-training"
            )
            raw = (incomplete / "telemetry.bin").read_bytes()[:-14]
            (incomplete / "telemetry.bin").write_bytes(raw)
            manifest_path = incomplete / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["rawTelemetry"]["sha256"] = hashlib.sha256(raw).hexdigest()
            manifest["rawTelemetry"]["byteLength"] = len(raw)
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "incomplete"):
                run_serial_import(temp, incomplete, validation)

            too_short = Path(temp) / "too-short"
            self._write_physical_capture(
                Path(generated["runDir"]) / "training-run", too_short, "identification-training"
            )
            raw = (too_short / "telemetry.bin").read_bytes()[:99 * 120]
            capture_lines = (too_short / "capture.jsonl").read_bytes().splitlines()[:99]
            capture = b"\n".join(capture_lines) + b"\n"
            (too_short / "telemetry.bin").write_bytes(raw)
            (too_short / "capture.jsonl").write_bytes(capture)
            manifest_path = too_short / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["rawTelemetry"].update({"sha256": hashlib.sha256(raw).hexdigest(), "byteLength": len(raw)})
            manifest["captureMetadata"].update({"sha256": hashlib.sha256(capture).hexdigest(), "byteLength": len(capture)})
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "at least 100"):
                run_serial_import(temp, too_short, validation)


if __name__ == "__main__":
    unittest.main()
