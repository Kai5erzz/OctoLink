# OctoLab Identification Engine

This directory contains a deterministic, dependency-free reference pipeline for a
JC4310-like actuator. It simulates a nonlinear delayed plant, writes immutable-style
training and validation Run Bundles, identifies an FOPDT transfer function from the
training data, and checks that model against an independent validation dataset.

Each report also contains chart-ready previews (at most 240 points per series) and a
12-scenario deterministic robustness benchmark spanning plant gain, time constant,
delay, deadzone, and noise. Every scenario repeats identification and independent
validation; the overall `passed` result is gated by the whole batch.

The engine outputs only an identified transfer function and independent-validation
metrics. Hardware data paths remain read-only.

Run a demo from this directory:

```powershell
python -m octolab_engine demo --output-dir .\out --seed 7
```

The final and only stdout line is the same JSON object stored at
`<runDir>/report.json`. Exit code `0` means every acceptance check passed; exit code
`2` means the pipeline ran but one or more checks failed.

Run the regression suite:

```powershell
python -m unittest discover -s tests -v
```

The engine uses only the Python standard library.
