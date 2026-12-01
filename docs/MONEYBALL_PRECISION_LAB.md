# Positional uncertainty lab — research only

Base: 7ee35dbd2464ca792d1864f8f5991b6b7c4a2aa6. No production changes.

## Evidence and first experiment

The existing learning report (2026-12-01 UTC) shows 1,445 retrospective 2026 matched recorded-game cases. Adaptive MAE: 5.801048. Selecting the lowest sample-weighted MAE model per position using 2024–2025 aggregates gives 5.770272 on the already available 2026 aggregates (0.53% reduction). QB and TE select adaptive, RB position ridge, WR efficiency ridge. This is exploratory, not a new independent holdout or a promotion. The 211 week-13 forecasts have identical interval widths within positions to rounding. The three learning archives all target week 13 and have no matched completed outcomes yet.

## Experiment

Reuse the existing paired walk-forward and adaptive replay, then calibrate each whole target week using previous weeks only. Compare symmetric absolute-error intervals, signed equal-tail empirical intervals, and signed intervals stratified by the median prior point forecast for that position. Conditional groups with fewer than 60 cases fall back to the pooled position. Evaluate common 40/50/60/65/70/75/80/85/90/95 coverage levels and WIS. The conditional stratifier is a simple first challenger, not a validated role or medical model. No K/DEF training is implemented.

From the repository root with the same compatible historical CSVs used by the existing learning pipeline:

```sh
python -m pytest -q tests/test_moneyball_precision_lab.py
python moneyball_precision_lab.py --history /path/to/stats_2023.csv --history /path/to/stats_2024.csv --history /path/to/stats_2025.csv --history /path/to/stats_2026.csv --pass-int-points -1 --season 2026 --through 12 --output /tmp/precision_report.json
```

Use the actual scoring parameter of the corresponding historical research baseline; the example is not certified full league scoring. Historical datasets and CSV paths are inputs, not bundled here.

Seven synthetic unit tests and local syntax checks passed; the branch files were verified against the locally tested Git blob hashes. The historical row-level run was not executed in the chat runtime because the CSV inputs were not mounted and the runtime cannot resolve GitHub. Existing aggregate results were read through the connector. No new empirical coverage results, CRPS, calibrated availability probabilities, game correlation, or championship odds are claimed.

## Promotion and rollback

Do not merge or deploy this draft as a production upgrade. Compare paired WIS and coverage at fixed levels, report calibration by position and cohort, then add dated role/availability features, K/DEF and scoring reconciliation. Freeze a selection policy before a genuinely untouched test and grade prospective archives. Do not choose nominal coverage based on raw width or observed coverage alone. No triggers or production file writes. Discard the research branch to revert; production remains unchanged. No private league data is included.
