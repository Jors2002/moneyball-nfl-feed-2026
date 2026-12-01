import copy
import math

import pandas as pd
import pytest

from moneyball8_forecast import normalize
from moneyball8_efficiency import (
    pooled_ratio, efficiency_features, paired_walk_forward,
    retrospective_report, prospective_pairs, CHALLENGER,
)


def history():
    rows = []
    for season in (2023, 2024, 2025, 2026):
        for week in range(1, 9):
            for i in range(12):
                pos = ("RB", "WR", "TE", "QB")[i % 4]
                rows.append(dict(player_id=str(i), position=pos, season=season,
                    week=week, fantasy_points_ppr=8 + i + week / 2,
                    carries=10 + i, targets=5, receptions=3,
                    rushing_yards=30 + 2 * i, receiving_yards=20 + week,
                    attempts=20, passing_yards=150 + week, interceptions=1,
                    passing_tds=1, rushing_tds=0, receiving_tds=0))
    return normalize(pd.DataFrame(rows))


def test_weighted_not_average_of_game_ratios():
    assert pooled_ratio([{"y": 34, "c": 14}, {"y": 53, "c": 13}], "y", "c") == (87/27, 27.0)


def test_missing_not_zero_and_zero_volume():
    assert math.isnan(pooled_ratio([{"y": 34, "c": 14}, {"c": 13}], "y", "c")[0])
    assert math.isnan(pooled_ratio([{"y": 1, "c": 0}], "y", "c")[0])
    value, exposure = pooled_ratio([{"y": 0, "c": 0}], "y", "c")
    assert math.isnan(value) and exposure == 0
    assert pooled_ratio([{"y": -3, "c": 1}], "y", "c") == (-3, 1)


def test_efficiency_never_uses_target_week():
    h = history()
    a = efficiency_features(h)
    h.loc[(h.season == 2026) & (h.week == 8), "rushing_yards"] = 9000
    b = efficiency_features(h)
    key = "eff_rushing_yards_per_carries"
    pd.testing.assert_series_equal(a[key], b[key])
    assert (a.feature_through_week < a.week).all()


def test_challenger_paired_and_finite():
    f = efficiency_features(history())
    result = paired_walk_forward(f, minimum_train=5)
    assert not result.empty and result[CHALLENGER].notna().all()
    assert not result.duplicated(["player_id", "season", "week"]).any()
    assert set(result.position) == {"RB", "WR", "TE", "QB"}
    assert (result.feature_through_week < result.week).all()


def test_report_does_not_promote():
    r = retrospective_report(history(), 2026, 8)
    assert r["status"] == "RETROSPECTIVE_SHADOW_NOT_PROMOTED"
    assert r["periods"]["2026"]["RB"]["n"] > 0
    assert set(r["periods"]["2026"]["RB"]["metrics"]) >= {"opportunity_ridge", CHALLENGER}
    with pytest.raises(ValueError):
        retrospective_report(history(), 2026, 9)


def case():
    return dict(season=2026, week=13, player_id="synthetic", kickoff="2026-12-06T18:00:00Z",
        actual=0.0, actual_verified=True, actual_verified_at="2026-12-07T00:00:00Z",
        scoring_id="example", forecasts={
            s: dict(points=p, issued_at="2026-12-05T18:00:00Z",
                    captured_at="2026-12-06T17:00:00Z", scoring_id="example")
            for s,p in (("internal", 12), ("market", 8))})


def test_prospective_same_cohort_includes_actual_zero():
    r = prospective_pairs([case()], ["internal", "market"], "example", minimum_pairs=1)
    assert r["paired_cases"] == 1
    assert r["metrics"]["internal"]["mae"] == 12
    assert r["metrics"]["market"]["mae"] == 8
    assert r["promotion_authorized"] is False


def test_late_capture_and_incompatible_scoring_are_not_pairs():
    a = case()
    a["forecasts"]["market"]["captured_at"] = a["kickoff"]
    b = case()
    b["player_id"] = "other"
    b["forecasts"]["market"]["scoring_id"] = "other"
    r = prospective_pairs([a, b], ["internal", "market"], "example", minimum_pairs=1)
    assert r["paired_cases"] == 0 and r["excluded"]["incomplete_pair"] == 2
    assert r["coverage"]["internal"] == 2
    assert r["metrics"]["market"]["mae"] is None


def test_duplicate_and_false_actual_rejected():
    a = case()
    with pytest.raises(ValueError):
        prospective_pairs([a, copy.deepcopy(a)], ["internal", "market"], "example")
    a["actual_verified"] = False
    assert prospective_pairs([a], ["internal", "market"], "example")["excluded"]["actual_unverified"] == 1


def test_no_naive_timestamps_or_premature_actual():
    a = case()
    a["actual_verified_at"] = "2026-12-06T17:00:00Z"
    with pytest.raises(ValueError):
        prospective_pairs([a], ["internal", "market"], "example")
    a = case()
    a["forecasts"]["market"]["issued_at"] = "2026-12-05T18:00:00"
    with pytest.raises(ValueError):
        prospective_pairs([a], ["internal", "market"], "example")
