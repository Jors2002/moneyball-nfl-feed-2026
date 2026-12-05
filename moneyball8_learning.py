"""Adaptive forecast shadow: learn from completed games, never from own predictions.

This module does not alter the incumbent forecast, assert medical clearance,
or execute fantasy decisions. Retrospective and genuinely archived forecasts
are deliberately separate. Only public NFL data may enter this repository.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import json
import math
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from moneyball8_forecast import adjust_scoring, columns, load_history, metrics, ridge_predict
from moneyball8_efficiency import (
    CANDIDATES, CHALLENGER, efficiency_columns, efficiency_features, paired_walk_forward,
)

MODELS = tuple(CANDIDATES)
POLICY = {"lookback_weeks": 8, "minimum_prior_weeks": 4, "temperature_points": 2.0,
          "uniform_share": 0.25, "interval_coverage": 0.8, "minimum_interval_cases": 60}
ADAPTIVE = "adaptive_ensemble"


TARGET85 = {"goal": 0.85, "operator": "strictly_greater", "primary_tolerance": 5,
            "sensitivity_tolerances": [3, 7], "basis": "absolute_point_error",
            "status": "PROPOSED_FIXED_PROTOCOL"}

def point_accuracy(actual, predicted):
    """Matched numeric outcomes; never substitute absent observations with zero."""
    a, p = np.asarray(actual, dtype=float), np.asarray(predicted, dtype=float)
    if a.ndim != 1 or p.ndim != 1 or a.shape != p.shape:
        raise ValueError("Accuracy requires matched vectors")
    if not np.isfinite(a).all() or not np.isfinite(p).all():
        raise ValueError("Nonfinite accuracy input")
    errors = np.abs(a - p)
    hits = {str(t): int((errors <= t).sum()) for t in (3, 5, 7)}
    return {"n": len(a), "hits": hits,
            "rates": {k: v / len(a) if len(a) else None for k, v in hits.items()},
            "goal_met_on_sample": bool(hits["5"] / len(a) > TARGET85["goal"]) if len(a) else None}

def accuracy_summary(rows):
    models = (*MODELS, ADAPTIVE)
    return {m: point_accuracy(rows.actual, rows[m]) for m in models}

def target85_summary(rows):
    by = {pos: accuracy_summary(g) for pos, g in rows.groupby("position")}
    return {"byPosition": by, "micro": accuracy_summary(rows),
            "macroAdaptiveAt5": (sum(v[ADAPTIVE]["rates"]["5"] for v in by.values()) / len(by)
                                 if by else None),
            "positionsCovered": sorted(by),
            "basis": "NFLVERSE_PPR_ADJUSTED_PASS_INT_NOT_FULL_BRR"}

def _weeks(df):
    return sorted(set(zip(df.season, df.week)))


def _recent(df, count):
    if df.empty:
        return df
    keys = set(_weeks(df)[-count:])
    return df[[k in keys for k in zip(df.season, df.week)]]


def weights(past):
    """Fixed policy: equal weight across recent weekly errors, not player count.

    Blend with uniform weights to prevent overreacting to one noisy week.
    No fitting on target-week outcomes; no parameter search on the evaluation set.
    """
    past = _recent(past, POLICY["lookback_weeks"])
    n = len(MODELS)
    if len(_weeks(past)) < POLICY["minimum_prior_weeks"]:
        return dict.fromkeys(MODELS, 1 / n)
    losses = np.array([
        (past[m] - past.actual).abs().groupby([past.season, past.week]).mean().mean()
        for m in MODELS
    ])
    if not np.isfinite(losses).all():
        raise ValueError("Nonfinite prior errors")
    logits = -(losses - losses.min()) / POLICY["temperature_points"]
    p = np.exp(logits)
    p = p / p.sum()
    p = (1 - POLICY["uniform_share"]) * p + POLICY["uniform_share"] / n
    return dict(zip(MODELS, map(float, p)))


def radius(past):
    """Past adaptive residuals only; empirical coverage, not a guarantee."""
    past = _recent(past, POLICY["lookback_weeks"])
    if len(past) < POLICY["minimum_interval_cases"]:
        return None
    errors = np.sort(np.abs(past.actual.to_numpy() - past[ADAPTIVE].to_numpy()))
    rank = min(len(errors), math.ceil((len(errors) + 1) * POLICY["interval_coverage"]))
    return float(errors[rank - 1])


def replay(paired):
    """Predict each whole week before using ANY outcome from that week."""
    if paired.empty or paired.duplicated(["player_id", "season", "week"]).any():
        raise ValueError("Empty/duplicate player-week replay")
    if not (paired.feature_through_week < paired.week).all():
        raise ValueError("Feature leakage")
    if not np.isfinite(paired[["actual", *MODELS]].to_numpy(dtype=float)).all():
        raise ValueError("Nonfinite replay input")
    seen = []
    for (season, week), current in paired.groupby(["season", "week"], sort=True):
        prior = pd.concat(seen, ignore_index=True) if seen else paired.iloc[:0].assign(**{ADAPTIVE: np.nan})
        if len(prior) and not ((prior.season < season) |
                                ((prior.season == season) & (prior.week < week))).all():
            raise ValueError("Outcome leakage")
        batch = []
        for pos, rows in current.groupby("position"):
            rows = rows.copy()
            past = prior[prior.position == pos]
            w = weights(past)
            rows[ADAPTIVE] = sum(rows[m] * w[m] for m in MODELS)
            rows["radius80"] = radius(past)
            rows["priorWeeks"] = len(_weeks(past))
            for m, value in w.items():
                rows["weight_" + m] = value
            batch.append(rows)
        seen.append(pd.concat(batch, ignore_index=True))
    return pd.concat(seen, ignore_index=True)


def paired_week_bootstrap(rows, reference, seed=20261201, draws=2000):
    """Descriptive paired uncertainty, resampling weeks (not independent players)."""
    if reference not in MODELS or draws < 1:
        raise ValueError("Invalid bootstrap")
    delta = (rows[ADAPTIVE] - rows.actual).abs() - (rows[reference] - rows.actual).abs()
    weekly = pd.DataFrame({"season": rows.season, "week": rows.week, "delta": delta}).groupby(["season", "week"]).delta.agg(["sum", "count"])
    if len(weekly) < 8:
        return None
    rng = np.random.default_rng(seed)
    indices = rng.integers(0, len(weekly), size=(draws, len(weekly)))
    sums, counts = weekly["sum"].to_numpy(), weekly["count"].to_numpy()
    sample = sums[indices].sum(1) / counts[indices].sum(1)
    return {"weeks": len(weekly), "draws": draws, "seed": seed,
            "delta_mae": float(delta.mean()), "lo": float(np.quantile(sample, .025)),
            "hi": float(np.quantile(sample, .975)),
            "label": "descriptive_week_cluster_bootstrap_not_prospective_proof"}


def summarize(rows):
    result = {"n": len(rows), "weeks": len(_weeks(rows)),
              "metrics": {m: metrics(rows.actual, rows[m]) for m in (*MODELS, ADAPTIVE)}}
    r = rows[rows.radius80.notna()]
    result["interval_n"] = len(r)
    result["interval80_coverage"] = float((abs(r.actual - r[ADAPTIVE]) <= r.radius80).mean()) if len(r) else None
    result["interval80_mean_width"] = float((2 * r.radius80).mean()) if len(r) else None
    result["pointAccuracy"] = accuracy_summary(rows)
    result["paired_vs_opportunity"] = paired_week_bootstrap(rows, "opportunity_ridge")
    result["paired_vs_position"] = paired_week_bootstrap(rows, "position_ridge")
    return result


def next_forecasts(history, replayed, incumbent, crosswalk):
    season, week = incumbent["season"], incumbent["targetWeek"]
    current = history[history.season == season].copy()
    placeholder = current.sort_values("week").drop_duplicates("player_id", keep="last").copy()
    placeholder["week"] = week
    placeholder["fantasy_points_ppr"] = np.nan
    features = efficiency_features(pd.concat([history, placeholder], ignore_index=True))
    target = features[(features.season == season) & (features.week == week)]
    train = features[(features.season < season) | ((features.season == season) & (features.week < week))]
    ids = crosswalk[["gsis_id", "sleeper_id"]].dropna().copy()
    ids["sleeper_id"] = ids.sleeper_id.astype(str).str.replace(r"\.0$", "", regex=True)
    ids = ids.drop_duplicates()
    ids = ids[~ids.gsis_id.duplicated(keep=False) & ~ids.sleeper_id.duplicated(keep=False)]
    mapping = dict(zip(ids.gsis_id, ids.sleeper_id))
    players = {}
    for pos, rows in target.groupby("position"):
        fit = train[train.position == pos]
        if len(fit) < 60:
            continue
        past = replayed[replayed.position == pos]
        w = weights(past)
        rr = radius(past)
        preds = {"season_mean": rows.season_mean.to_numpy(), "recent4": rows.recent4.to_numpy()}
        for model in MODELS[2:]:
            cols = efficiency_columns(pos) if model == CHALLENGER else columns(pos, model)
            preds[model] = ridge_predict(fit, rows, cols)
        for i, row in enumerate(rows.to_dict("records")):
            sid = mapping.get(row["player_id"])
            existing = incumbent["bySleeper"].get(sid)
            if not existing or existing["position"] != pos:
                continue
            values = {m: round(float(preds[m][i]), 6) for m in MODELS}
            estimate = sum(values[m] * w[m] for m in MODELS)
            players[sid] = {"gsisId": row["player_id"], "position": pos,
                            "incumbent": existing["projection"], "components": values,
                            "adaptive": round(estimate, 4),
                            "interval80": [round(estimate - rr, 4), round(estimate + rr, 4)] if rr is not None else None,
                            "weights": w, "lastObservedWeek": row["feature_through_week"],
                            "availability": "UNVERIFIED", "decisionAuthorized": False}
    return players


def earliest_kickoff(schedule, season, week):
    g = schedule[(schedule.season == season) & (schedule.game_type == "REG")]
    if len(g) != 272 or g.game_id.duplicated().any():
        raise ValueError("Full unique regular-season schedule required")
    rows = g[g.week == week]
    if rows.empty or len(rows) > 16:
        raise ValueError("Missing target schedule")
    teams = list(rows.home_team) + list(rows.away_team)
    if len(set(teams)) != len(teams):
        raise ValueError("Duplicate team in target schedule")
    times = [datetime.strptime(f"{r.gameday} {r.gametime}", "%Y-%m-%d %H:%M").replace(
        tzinfo=ZoneInfo("America/New_York")).astimezone(timezone.utc) for r in rows.itertuples()]
    return min(times)


def stable_bytes(value):
    return (json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":")) + "\n").encode()


def archive(path, value):
    data = stable_bytes(value)
    path.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(data).hexdigest()
    target = path / f"{key}.json"
    if target.exists() and target.read_bytes() != data:
        raise ValueError("Archive content mismatch")
    if not target.exists():
        with target.open("xb") as f:
            f.write(data)
    if hashlib.sha256(target.read_bytes()).hexdigest() != key:
        raise ValueError("Archive verification failed")
    return target


def grade_archives(folder, history, season, through, scoring):
    """Grade genuine archived NFL forecasts separately, only recorded outcomes.

    Missing results are uncovered, not zero. This uses revised NFLverse stats,
    not certified private BRR results or a model for player absence.
    """
    reports = []
    for path in sorted(folder.glob("*.json")):
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != path.stem:
            raise ValueError("Archive hash mismatch")
        obj = json.loads(raw)
        if obj["season"] != season or obj["targetWeek"] > through or obj["scoring"] != scoring:
            continue
        if datetime.fromisoformat(obj["generatedAt"]) >= datetime.fromisoformat(obj["earliestKickoff"]):
            raise ValueError("Not a pregame vintage")
        rows = history[(history.season == season) & (history.week == obj["targetWeek"])].set_index("player_id")
        actual, inc, adaptive = [], [], []
        for p in obj["bySleeper"].values():
            if p["gsisId"] not in rows.index:
                continue
            y = rows.loc[p["gsisId"], "fantasy_points_ppr"]
            if not math.isfinite(float(y)):
                continue
            actual.append(float(y)); inc.append(p["incumbent"]); adaptive.append(p["adaptive"])
        reports.append({"archive": path.stem, "week": obj["targetWeek"], "eligible": len(obj["bySleeper"]),
                        "matched": len(actual), "incumbent": metrics(actual, inc),
                        "adaptive": metrics(actual, adaptive),
                        "pointAccuracy": {"incumbent": point_accuracy(actual, inc), "adaptive": point_accuracy(actual, adaptive)},
                        "basis": "RECORDED_NFL_GAMES_ONLY"})
    return reports


def archived_feedback(folder, history, schedule, season, through, scoring):
    """Use one genuinely captured candidate vintage per completed week.

    Latest eligible pre-first-kickoff snapshot per week is deterministic.
    Require archived hash and current schedule consistency. This validates
    local capture timestamps, not independently authenticated provider times.
    Do not double-count multiple refreshes of the same player/week.
    """
    chosen = {}
    for path in sorted(folder.glob("*.json")):
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != path.stem:
            raise ValueError("Archive hash mismatch")
        obj = json.loads(raw)
        if obj["season"] != season or obj["targetWeek"] > through or obj["scoring"] != scoring:
            continue
        w = obj["targetWeek"]
        generated = datetime.fromisoformat(obj["generatedAt"])
        if generated.tzinfo is None or generated >= earliest_kickoff(schedule, season, w):
            continue
        if obj.get("policy") != POLICY:
            continue
        key = (generated, path.stem)
        if w not in chosen or key > chosen[w][0]:
            chosen[w] = (key, obj)
    rows, coverage = [], []
    for w, (key, obj) in sorted(chosen.items()):
        actual = history[(history.season == season) & (history.week == w)].set_index("player_id")
        before = len(rows)
        for p in obj["bySleeper"].values():
            gid = p["gsisId"]
            if gid not in actual.index or actual.loc[gid, "position"] != p["position"]:
                continue
            y = float(actual.loc[gid, "fantasy_points_ppr"])
            if not math.isfinite(y):
                continue
            components = p.get("components", {})
            if set(components) != set(MODELS) or not all(math.isfinite(float(x)) for x in components.values()):
                raise ValueError("Incomplete archived model vector")
            rows.append({"player_id": gid, "season": season, "week": w,
                         "position": p["position"], "actual": y,
                         "feature_through_week": obj["asOfWeek"],
                         **components, ADAPTIVE: p["adaptive"]})
        coverage.append({"week": w, "archive": key[1],
                         "eligible": len(obj["bySleeper"]), "matched": len(rows) - before})
    data = pd.DataFrame(rows)
    if not data.empty and data.duplicated(["player_id", "season", "week"]).any():
        raise ValueError("Duplicate archived feedback player-week")
    return data, coverage


def combine_feedback(retrospective, archived):
    """Replace matched position-weeks with as-issued predictions, never pool duplicates.

    Keep retrospective history for earlier weeks only where no archive has
    matched outcomes. Archive coverage is reported separately; no missing
    outcome is fabricated. Do not re-evaluate the historical replay using
    later information. Used only for the next forecast's model weights.
    """
    if archived.empty:
        return retrospective
    keys = set(zip(archived.season, archived.week, archived.position))
    retained = retrospective[[k not in keys for k in zip(
        retrospective.season, retrospective.week, retrospective.position)]]
    return pd.concat([retained, archived], ignore_index=True)


def run(history, incumbent, crosswalk, schedule, output):
    season, through = incumbent["season"], incumbent["asOfWeek"]
    if incumbent["targetWeek"] != through + 1:
        raise ValueError("Wrong cutoff")
    scoring = incumbent["scoring"]["pass_int_points"]
    history = adjust_scoring(history, scoring)
    history = history[(history.season < season) | ((history.season == season) & (history.week <= through))]
    if not ((history.season == season) & (history.week == through)).any():
        raise ValueError("Unobserved cutoff")
    replayed = replay(paired_walk_forward(efficiency_features(history)))
    periods = {}
    for year in (season - 2, season - 1, season):
        periods[str(year)] = {pos: summarize(p) for pos, p in replayed[replayed.season == year].groupby("position")}
    archive_dir = output / "vintages"
    score_id = {"basis": "nflverse_ppr", "pass_int_points": scoring}
    feedback, feedback_coverage = archived_feedback(archive_dir, history, schedule, season, through, score_id)
    learning_history = combine_feedback(replayed, feedback)
    players = next_forecasts(history, learning_history, incumbent, crosswalk)
    if not players:
        raise ValueError("No mapped candidates")
    kickoff = earliest_kickoff(schedule, season, through + 1)
    now = datetime.now(timezone.utc)
    status = "ARCHIVED_PREGAME_SHADOW" if now < kickoff else "LATE_NOT_ARCHIVED"
    forecast = {"schemaVersion": 1, "season": season, "asOfWeek": through,
                "targetWeek": through + 1, "generatedAt": now.isoformat(),
                "earliestKickoff": kickoff.isoformat(), "status": status,
                "referenceVintage": incumbent["predictionVintage"], "scoring": score_id,
                "policy": POLICY, "bySleeper": players, "productionAuthorized": False}
    if now < kickoff:
        archive(archive_dir, forecast)
    report = {"schemaVersion": 1, "status": status, "generatedAt": now.isoformat(),
              "referenceVintage": incumbent["predictionVintage"], "policy": POLICY,
              "retrospective": periods,
              "prospective": grade_archives(archive_dir, history, season, through, score_id),
              "asIssuedFeedback": feedback_coverage,
              "target85": {"policy": TARGET85,
                           "retrospective": {str(year): target85_summary(replayed[replayed.season == year])
                                             for year in (season - 2, season - 1, season)},
                           "prospectiveLatestMatched": target85_summary(feedback) if not feedback.empty else None,
                           "prospectiveCoverage": feedback_coverage,
                           "limitations": ["Recorded-game cohort only; missing outcomes are not scored as hits.",
                                           "No full BRR scoring or six-position aggregate.",
                                           "Observed sample exceeding goal is not proof of future accuracy."]},
              "feedbackPolicy": "LATEST_PREGAME_VINTAGE_PER_WEEK_REPLACES_RETROSPECTIVE_POSITION_WEEK",
              "coverage": {"matched": len(players), "incumbent": len(incumbent["bySleeper"])},
              "limitations": ["Revised historical inputs; not point-in-time historical proof.",
                              "Conditional recorded-game cohort; missing/absent players not zero.",
                              "No validated injury, matchup, K/DST or private BRR model.",
                              "No matched market forecasts; superiority unproven."],
              "productionAuthorized": False}
    # Optional research view. Never changes forecast bytes, archived forecasts or optimizer.
    if status == "ARCHIVED_PREGAME_SHADOW":
        try:
            from moneyball_precision_lab import shadow_precision
            report["precisionResearch"] = shadow_precision(
                replayed.to_dict("records"), forecast, hashlib.sha256(stable_bytes(forecast)).hexdigest())
        except Exception as exc:
            report["precisionResearch"] = {"status":"UNAVAILABLE","decisionAuthorized":False}
            print("PRECISION_SHADOW_UNAVAILABLE", type(exc).__name__)
    # Keep the issued pregame pair unchanged once the week has started.
    # Late research remains available separately, never as an issued forecast.
    outputs = (("latest_forecast.json", forecast), ("latest_report.json", report)) if status == "ARCHIVED_PREGAME_SHADOW" else (("latest_late_report.json", report),)
    for name, payload in outputs:
        output.mkdir(parents=True, exist_ok=True)
        tmp = output / (name + ".tmp")
        tmp.write_bytes(stable_bytes(payload))
        tmp.replace(output / name)
    return report


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--history", type=Path, action="append", required=True)
    ap.add_argument("--incumbent", type=Path, required=True)
    ap.add_argument("--crosswalk", type=Path, required=True)
    ap.add_argument("--schedule", type=Path, required=True)
    ap.add_argument("--output", type=Path, required=True)
    a = ap.parse_args()
    with gzip.open(a.incumbent, "rt") as f:
        incumbent = json.load(f)
    from moneyball8_pipeline import validate_prediction
    validate_prediction(incumbent, incumbent["season"], incumbent["asOfWeek"])
    report = run(load_history(a.history), incumbent, pd.read_csv(a.crosswalk, low_memory=False),
                 pd.read_csv(a.schedule, low_memory=False), a.output)
    print(json.dumps(report, allow_nan=False))


if __name__ == "__main__":
    main()
