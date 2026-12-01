# OMEGA efficiency challenger (shadow)

The deployed model can select an opportunity-only ridge by position. This is a
testable candidate, not a claim that recent production proves or disproves
talent. It adds exposure-weighted lagged efficiency ratios to position ridge,
keeps zero volume distinct from missing observations, and compares all models
on the identical chronological player-week cohort. No model weights were tuned
to a particular player. The original production models and publication
contracts are unchanged.

Run with the same licensed NFLverse historical inputs already used by
moneyball8_pipeline.py (2023 through the current season):

```sh
python moneyball8_efficiency.py \
  --history .cache/moneyball8/stats_player_week_2023.csv \
  --history .cache/moneyball8/stats_player_week_2024.csv \
  --history .cache/moneyball8/stats_player_week_2025.csv \
  --history .cache/moneyball8/stats_player_week_2026.csv \
  --season 2026 --as-of-week 12 --pass-int-points -1 \
  --output /tmp/moneyball-efficiency-shadow.json
```

For future runs set the cutoff from the validated published feed. Never read
unobserved future outcomes. Retrospective revised data does not establish
publication-time validity or availability, and missing players are not zero.

## Evaluation against external services

Publicly described capabilities as of 2026-12-01:
- FantasyPros My Playbook: league sync and start/sit consensus
  https://www.fantasypros.com/nfl/myplaybook/intro.php
- Fantasy Life: role, routes, targets and utilization score
  https://www.fantasylife.com/nfl/utilization-report/season-stats
- Fantasy Points Data Suite: contextual play-level usage and expected points
  https://fantasypointsdata.com/whats-new
- Draft Sharks: weekly projections, injury context, floor and ceiling
  https://www.draftsharks.com/kb/team-dashboard

These are feature references, not measured accuracy. Do not scrape restricted
data or present a rank as a projection. Collect permitted pre-kickoff point
forecasts with issued_at, captured_at, source, player identity, exact scoring
identity, kickoff, and immutable vintage in private storage; after the game
append independently verified actuals, including true zero outcomes. The
prospective_pairs function reports coverage and MAE/RMSE/bias on a common
cohort, rejects post-kickoff forecasts and mismatched scoring, and never
authorizes promotion. A separate evaluator must assess lineup regret,
availability, uncertainty calibration, and game-week clustered sensitivity.
If comparative data are missing, superiority is not established.

## Release policy

- Treat efficiency as predictive evidence, not a direct talent score.
- Separate volume, conversion, opportunity quality, role, injury and matchup.
  Contact-adjusted efficiency, routes, red-zone chances, tracking and injury
  evidence need additional trustworthy inputs; never invent them.
- Run retrospective comparison and record failures; freeze model and inputs,
  then prospectively compare against incumbent and independent market sources.
- No production replacement on synthetic tests or two games. Require a
  meaningful prospective cohort, coverage and position-level uncertainty
  checks, decision-level comparison, and documented rollback.
- Private roster, decision registry, credentials, and outcomes must remain
  outside this public repository. No Sleeper writes. Private integration is
  separate; this branch does not install an Apps Script consumer.
