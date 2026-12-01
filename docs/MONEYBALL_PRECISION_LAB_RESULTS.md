# Precision Lab — results, 2026-12-01

This supersedes the initial investigation status in MONEYBALL_PRECISION_LAB.md. Research only; no production promotion or player transaction authorized.

## Reproducible evidence
- Actions 46769657465: baseline symmetric, signed and conditional calibrators, retrospective walk-forward recorded-game NFLverse data 2023–2026 (evaluation 2024–2026).
- Actions 46770250707: personal/role proxy calibration, paired week-cluster bootstrap (2,000 resamples).
- Actions 46772370605: real offensive snap-share group and local methods, 12 tests passed, evaluation complete. All methods compared on the same positional cohorts; fallback and feature use reported.
- Actions 46771893778: optional research display integrated in shadow; 162 valid references, 12 schedule-unverified, 13 role-review, 24 bye exclusions. Actions 46771893733: UI/KDEF contract tests passed.

## 2026 WIS (lower is better)
|Position|n|Symmetric|Conditional|Snap group|Snap local|
|---|---:|---:|---:|---:|---:|
|QB|228|3.3351|3.3665|3.3681|3.3819|
|RB|371|3.5111|3.4010|3.4397|3.4133|
|WR|576|3.2270|3.1538|3.1616|3.1520|
|TE|270|2.6967|2.5959|2.6035|2.5723|

The conditional model outperforms symmetric for RB/WR/TE in each evaluated season. Snap-local does not consistently beat conditional across seasons, despite small 2026 WR and TE gains. Retain symmetric QB, conditional RB/WR/TE as **shadow display candidates**, not production optimizers. Nominal central 80% coverage in 2026: QB symmetric 81.58%, RB conditional 80.59%, WR conditional 79.34%, TE conditional 79.26%. Display 50% and 80% as descriptive predictive intervals, not action probabilities.

## Boundaries
- Offensive recorded-game adjusted PPR is not fully reconciled private league scoring or unconditional availability. No calibrated medical probabilities; dated injury/inactive outcomes needed. Missing rows must not be coded as zero. Snap features are lagged, not same-week.
- Point forecasts and optimizer unchanged; no new scheduled triggers or API calls in display path. Research object guarded by exact vintage/hash/date and valid forecast eligibility; OUT/IR, bye, stale and unverified rows excluded as applicable.
- K/DEF historical calibration diagnostic is implemented in private Apps Script and requires an actual private execution; no private league data is stored in this repository. K and DEF point models unchanged. Do not reconstruct DEF outcomes from incomplete aggregate event fields.
- Championship odds require verified bracket, schedules, legal lineups, scoring and calibrated joint future distributions; no odds authorized by these experiments.
- No merge or live deployment until explicit review. Rollback: leave existing production unchanged, or revert research changes if separately promoted.
