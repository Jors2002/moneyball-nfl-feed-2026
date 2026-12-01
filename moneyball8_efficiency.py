"""Shadow challenger: efficiency, opportunity and prospective paired evaluation.

Uses strictly earlier same-season games; no availability inference or Sleeper writes.
Revised historical NFL stats are retrospective, not point-in-time historical evidence.
Never overwrites production forecasts or promotes a model.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import math
from pathlib import Path

import numpy as np
import pandas as pd

from moneyball8_forecast import (
    POSITIONS, MODELS, adjust_scoring, feature_rows, columns, load_history,
    ridge_predict, metrics,
)

# Separate volume from conversion. No TD-per-touch feature: sparse TDs can
# dominate short samples. Existing position_ridge retains its original features.
RATIOS = {
    "QB": (("passing_yards", "attempts"), ("interceptions", "attempts"),
           ("rushing_yards", "carries")),
    "RB": (("rushing_yards", "carries"), ("receptions", "targets"),
           ("receiving_yards", "targets"), ("receiving_yards", "receptions")),
    "WR": (("receiving_yards", "targets"), ("receptions", "targets"),
           ("receiving_yards", "receptions")),
    "TE": (("receiving_yards", "targets"), ("receptions", "targets"),
           ("receiving_yards", "receptions")),
}
CHALLENGER = "efficiency_ridge"
CANDIDATES = (*MODELS, CHALLENGER)


def _observed(x):
    return isinstance(x, (int, float, np.integer, np.floating)) and not isinstance(x, (bool, np.bool_)) and math.isfinite(x)


def pooled_ratio(rows, numerator, denominator):
    """Exposure-weighted conversion; never convert a missing field to zero.

    A missing pair makes the whole window unknown. Zero-volume games with
    observed zero numerators are valid; zero total volume is not an efficiency.
    Expose the denominator to the model to distinguish small and large samples.
    """
    if not rows:
        return np.nan, np.nan
    pairs = [(r.get(numerator), r.get(denominator)) for r in rows]
    if any(not _observed(n) or not _observed(d) or d < 0 or
           (d == 0 and n != 0) for n, d in pairs):
        return np.nan, np.nan
    exposure = sum(d for _, d in pairs)
    if exposure <= 0:
        return np.nan, 0.0
    return float(sum(n for n, _ in pairs) / exposure), float(exposure)


def efficiency_features(history):
    """Attach strictly lagged conversion rates to the incumbent's same cohort."""
    base = feature_rows(history)
    if base.empty:
        return base
    additions = []
    for (player, season), group in history.groupby(["player_id", "season"], sort=False):
        prior = []
        for row in group.sort_values("week").to_dict("records"):
            if prior:
                f = {"player_id": player, "season": int(season), "week": int(row["week"])}
                for n, d in RATIOS[row["position"]]:
                    key = f"eff_{n}_per_{d}"
                    f[key], f[key + "_exposure"] = pooled_ratio(prior[-4:], n, d)
                additions.append(f)
            prior.append(row)
    return base.merge(pd.DataFrame(additions), on=["player_id", "season", "week"],
                      how="left", validate="one_to_one")


def efficiency_columns(position):
    keys = [f"eff_{n}_per_{d}" for n, d in RATIOS[position]]
    return list(dict.fromkeys(columns(position, "position_ridge") +
                              [k for key in keys for k in (key, key + "_exposure")]))


def paired_walk_forward(features, minimum_train=60):
    """Predict all comparators on identical player-weeks and train cutoffs."""
    if features.empty:
        raise ValueError("No eligible features")
    if not (features.feature_through_week < features.week).all():
        raise ValueError("Future feature leakage")
    out = []
    for (season, week), current in features.groupby(["season", "week"], sort=True):
        past = features[(features.season < season) |
                        ((features.season == season) & (features.week < week))]
        for pos, test in current.groupby("position"):
            train = past[past.position == pos]
            if len(train) < minimum_train:
                continue
            preds = {"season_mean": test.season_mean.to_numpy(),
                     "recent4": test.recent4.to_numpy()}
            for model in MODELS[2:]:
                preds[model] = ridge_predict(train, test, columns(pos, model))
            preds[CHALLENGER] = ridge_predict(train, test, efficiency_columns(pos))
            for i, row in enumerate(test.to_dict("records")):
                out.append({k: row[k] for k in ("player_id", "position", "season",
                            "week", "actual", "feature_through_week")} |
                           {k: float(v[i]) for k, v in preds.items()})
    return pd.DataFrame(out)


def retrospective_report(history, season, through, pass_int_points=-2):
    """No tuning or promotion; equal cohort, fixed model, separate years."""
    if not 1 <= through <= 18:
        raise ValueError("Invalid cutoff")
    history = adjust_scoring(history, pass_int_points)
    history = history[(history.season < season) |
                      ((history.season == season) & (history.week <= through))]
    if history.empty or not ((history.season == season) & (history.week == through)).any():
        raise ValueError("Cutoff not observed")
    features = efficiency_features(history)
    preds = paired_walk_forward(features)
    if preds.empty:
        raise ValueError("No paired predictions")
    periods = {}
    for year in (season - 2, season - 1, season):
        partition = preds[preds.season == year]
        periods[str(year)] = {}
        for pos in POSITIONS:
            p = partition[partition.position == pos]
            if p.empty:
                periods[str(year)][pos] = {"n": 0, "status": "INSUFFICIENT"}
                continue
            scores = {model: metrics(p.actual, p[model]) for model in CANDIDATES}
            delta = (p[CHALLENGER] - p.actual).abs() - (p["opportunity_ridge"] - p.actual).abs()
            periods[str(year)][pos] = {
                "n": len(p), "metrics": scores,
                "paired_mae_delta_vs_opportunity": round(float(delta.mean()), 5),
                "weeks": sorted(int(w) for w in p.week.unique()),
            }
    return {
        "schemaVersion": 1, "status": "RETROSPECTIVE_SHADOW_NOT_PROMOTED",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "season": season, "asOfWeek": through,
        "scoring": {"basis": "nflverse_ppr", "pass_int_points": pass_int_points},
        "periods": periods,
        "limitations": [
            "Recorded-game cohort only; absences and omitted players are not zero.",
            "Revised retrospective stats; source publication-time history unproven.",
            "No external market projections supplied; no market-superiority claim.",
            "No contact-adjusted skill, matchup, injury or opportunity-quality model.",
            "No production forecast changes or promotion authorization."
        ],
    }


def _time(value):
    if not isinstance(value, str):
        raise ValueError("Timestamp required")
    d = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if d.tzinfo is None:
        raise ValueError("Timestamp must include timezone")
    return d.astimezone(timezone.utc)


def prospective_pairs(rows, sources, scoring_id, minimum_pairs=30):
    """Score timestamped forecasts frozen before kickoff, matched on same cases.

    Caller supplies a complete, verified cohort (including real zero outcomes)
    and exact-scoring identity. This does not authenticate upstream evidence.
    Source rows have points, issued_at, captured_at, scoring_id. Actuals must
    be independently reconciled after kickoff; missing pairs reduce coverage.
    """
    if len(sources) < 2 or len(set(sources)) != len(sources) or not scoring_id:
        raise ValueError("At least two distinct sources and scoring identity required")
    if not isinstance(minimum_pairs, int) or minimum_pairs < 1:
        raise ValueError("Invalid minimum pairs")
    seen = set()
    arrays = {s: [] for s in sources}
    coverage = {s: 0 for s in sources}
    actuals = []
    excluded = {"actual_unverified": 0, "incomplete_pair": 0}
    for r in rows:
        key = (r["season"], r["week"], str(r["player_id"]))
        if key in seen:
            raise ValueError("Duplicate outcome case")
        seen.add(key)
        kickoff = _time(r["kickoff"])
        if r.get("actual_verified") is not True or r.get("scoring_id") != scoring_id or not _observed(r.get("actual")):
            excluded["actual_unverified"] += 1
            continue
        if _time(r["actual_verified_at"]) <= kickoff:
            raise ValueError("Actual verified before kickoff")
        valid = {}
        for src in sources:
            f = r.get("forecasts", {}).get(src, {})
            if f.get("scoring_id") != scoring_id or not _observed(f.get("points")):
                continue
            issued, captured = _time(f["issued_at"]), _time(f["captured_at"])
            if issued <= captured < kickoff:
                valid[src] = float(f["points"])
                coverage[src] += 1
        if len(valid) != len(sources):
            excluded["incomplete_pair"] += 1
            continue
        actuals.append(float(r["actual"]))
        for src in sources:
            arrays[src].append(valid[src])
    return {
        "status": "PAIRED_SAMPLE_ONLY" if len(actuals) >= minimum_pairs else "INSUFFICIENT_PAIRS",
        "eligible_cases": len(seen), "paired_cases": len(actuals),
        "coverage": coverage, "excluded": excluded,
        "metrics": {s: metrics(actuals, p) for s, p in arrays.items()},
        "promotion_authorized": False,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--history", type=Path, action="append", required=True)
    ap.add_argument("--season", type=int, required=True)
    ap.add_argument("--as-of-week", type=int, required=True)
    ap.add_argument("--pass-int-points", type=float, default=-2)
    ap.add_argument("--output", type=Path, required=True)
    args = ap.parse_args()
    report = retrospective_report(load_history(args.history), args.season,
                                  args.as_of_week, args.pass_int_points)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.output.with_suffix(args.output.suffix + ".tmp")
    tmp.write_text(json.dumps(report, allow_nan=False, indent=2) + "\n")
    tmp.replace(args.output)
    print(json.dumps(report["periods"], allow_nan=False))


if __name__ == "__main__":
    main()
