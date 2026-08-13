from __future__ import annotations

import argparse
import json
import sys

from .pipeline import run_demo, run_serial_import


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m octolab_engine")
    subparsers = parser.add_subparsers(dest="command", required=True)
    demo = subparsers.add_parser("demo", help="run deterministic simulation and verification")
    demo.add_argument("--output-dir", required=True)
    demo.add_argument("--seed", required=True, type=int)
    serial_import = subparsers.add_parser("serial-import", help="analyze checksum-verified serial V1 bundles")
    serial_import.add_argument("--output-dir", required=True)
    serial_import.add_argument("--training-bundle", required=True)
    serial_import.add_argument("--validation-bundle", required=True)
    serial_import.add_argument("--seed", type=int, default=42)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command == "demo":
        try:
            report = run_demo(args.output_dir, args.seed)
        except Exception as error:
            print(
                json.dumps(
                    {
                        "schemaVersion": "octolab.error/v1",
                        "passed": False,
                        "error": type(error).__name__,
                        "message": str(error),
                    },
                    ensure_ascii=False,
                    sort_keys=True,
                    separators=(",", ":"),
                )
            )
            return 1
        print(json.dumps(report, ensure_ascii=False, sort_keys=True, separators=(",", ":")))
        return 0 if report["passed"] else 2
    if args.command == "serial-import":
        try:
            report = run_serial_import(args.output_dir, args.training_bundle, args.validation_bundle, args.seed)
        except Exception as error:
            print(json.dumps({"schemaVersion": "octolab.error/v1", "passed": False, "error": type(error).__name__, "message": str(error)}, ensure_ascii=False, sort_keys=True, separators=(",", ":")))
            return 1
        print(json.dumps(report, ensure_ascii=False, sort_keys=True, separators=(",", ":")))
        return 0 if report["passed"] else 2
    return 1


if __name__ == "__main__":
    sys.exit(main())
