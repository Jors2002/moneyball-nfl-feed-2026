import json
import math

import pandas as pd
import pytest

from moneyball8_learning import (
    MODELS, ADAPTIVE, replay, weights, archive, grade_archives,
    paired_week_bootstrap, earliest_kickoff, stable_bytes,
)


def sample():
    return pd.DataFrame([
        {"player_id": str(i), "position": "RB", "season": 2026,
         "week": w, "feature_through_week": w-1, "actual": 10 + i,
         **{m: 10 + i + j for j, m in enumerate(MODELS)}}
        for w in range(4, 13) for i in range(10)
    ])


def test_feedback_only_after_whole_week():
    a = sample()
    x = replay(a)
    a.loc[a.week == 9, "actual"] = 99
    y = replay(a)
    cols = [ADAPTIVE, "radius80"] + ["weight_" + m for m in MODELS]
    pd.testing.assert_frame_equal(x.loc[x.week <= 9, cols], y.loc[y.week <= 9, cols])
    assert x.loc[x.week == 10, "weight_" + MODELS[0]].iloc[0] != y.loc[y.week == 10, "weight_" + MODELS[0]].iloc[0]


def test_weights_normalized_and_regularized():
    w = weights(sample())
    assert sum(w.values()) == pytest.approx(1)
    assert w[MODELS[0]] > w[MODELS[-1]]
    assert min(w.values()) > 0
    assert len(set(weights(sample().iloc[:10]).values())) == 1


def test_replay_rejects_future_and_duplicate():
    a = sample()
    a.loc[0, "feature_through_week"] = a.loc[0, "week"]
    with pytest.raises(ValueError):
        replay(a)
    a = sample()
    with pytest.raises(ValueError):
        replay(pd.concat([a, a]))


def test_week_cluster_bootstrap_reproducible():
    a = replay(sample())
    assert paired_week_bootstrap(a, MODELS[0]) == paired_week_bootstrap(a, MODELS[0])
    assert paired_week_bootstrap(a, MODELS[0])["weeks"] == 9
    assert paired_week_bootstrap(a[a.week < 8], MODELS[0]) is None


def test_archive_integrity_and_true_zero(tmp_path):
    scoring = {"basis": "nflverse_ppr", "pass_int_points": -1}
    v = dict(season=2026, targetWeek=12, scoring=scoring,
             generatedAt="2026-11-20T00:00:00+00:00",
             earliestKickoff="2026-11-21T00:00:00+00:00",
             bySleeper={"1": {"gsisId": "a", "incumbent": 10, "adaptive": 5},
                        "2": {"gsisId": "b", "incumbent": 20, "adaptive": 15}})
    p = archive(tmp_path, v)
    assert archive(tmp_path, v) == p
    assert p.read_bytes() == stable_bytes(v)
    h = pd.DataFrame([dict(season=2026, week=12, player_id="a", fantasy_points_ppr=0.0)])
    r = grade_archives(tmp_path, h, 2026, 12, scoring)[0]
    assert r["eligible"] == 2 and r["matched"] == 1
    assert r["incumbent"]["mae"] == 10 and r["adaptive"]["mae"] == 5
    p.write_text("{}")
    with pytest.raises(ValueError):
        grade_archives(tmp_path, h, 2026, 12, scoring)


def test_no_grading_postkickoff_or_future(tmp_path):
    s = {"basis": "nflverse_ppr", "pass_int_points": -1}
    v = dict(season=2026, targetWeek=13, scoring=s,
             generatedAt="2026-12-07T00:00:00+00:00",
             earliestKickoff="2026-12-06T00:00:00+00:00", bySleeper={})
    archive(tmp_path, v)
    assert grade_archives(tmp_path, pd.DataFrame(), 2026, 12, s) == []
    with pytest.raises(ValueError):
        grade_archives(tmp_path, pd.DataFrame(), 2026, 13, s)


def test_schedule_rejects_partial():
    d = pd.DataFrame([dict(season=2026, game_type="REG", game_id="x", week=13)])
    with pytest.raises(ValueError):
        earliest_kickoff(d, 2026, 13)


def test_archive_feedback_uses_latest_pre_kickoff_and_no_double_count(tmp_path, monkeypatch):
    import moneyball8_learning as learning
    from datetime import datetime, timezone
    monkeypatch.setattr(learning, "earliest_kickoff",
                        lambda *args: datetime(2026, 11, 22, tzinfo=timezone.utc))
    scoring = {"basis": "nflverse_ppr", "pass_int_points": -1}
    def vintage(day, point):
        return dict(season=2026, asOfWeek=11, targetWeek=12, scoring=scoring,
                    policy=learning.POLICY,
                    generatedAt=f"2026-11-{day}T00:00:00+00:00",
                    bySleeper={"1": {"gsisId": "0", "position": "RB",
                                      "components": dict.fromkeys(MODELS, point),
                                      "adaptive": point}})
    archive(tmp_path, vintage(19, 9))
    chosen = archive(tmp_path, vintage(20, 8))
    archive(tmp_path, vintage(23, 1))  # late: never feeds back
    h = pd.DataFrame([dict(season=2026, week=12, player_id="0",
                           position="RB", fantasy_points_ppr=0.0)])
    feedback, coverage = learning.archived_feedback(tmp_path, h, None, 2026, 12, scoring)
    assert coverage == [{"week": 12, "archive": chosen.stem, "eligible": 1, "matched": 1}]
    assert feedback.iloc[0].actual == 0 and feedback.iloc[0][ADAPTIVE] == 8
    combined = learning.combine_feedback(replay(sample()), feedback)
    assert len(combined[combined.week == 12]) == 1
    assert len(combined[combined.week < 12]) == 80


def test_target85_fixed_tolerance_counts_zero_and_outlier():
    from moneyball8_learning import point_accuracy
    r = point_accuracy([0, 10, 20, -2, 50], [5, 13, 27, 0, 1])
    assert r["hits"] == {"3": 2, "5": 3, "7": 4}
    assert r["rates"]["5"] == .6
    assert r["goal_met_on_sample"] is False
    assert point_accuracy([], [])["rates"]["5"] is None
    assert point_accuracy([0]*20, [0]*17+[20]*3)["goal_met_on_sample"] is False
    assert point_accuracy([0]*20, [0]*18+[20]*2)["goal_met_on_sample"] is True
    for a, p in (([1], []), ([float("nan")], [1]), ([1], [float("inf")])):
        with pytest.raises(ValueError):
            point_accuracy(a, p)


def test_target85_micro_macro_and_no_mixed_basis():
    from moneyball8_learning import target85_summary
    r = replay(sample())
    r.loc[r.index[:10], "position"] = "WR"
    r.loc[r.position == "WR", ADAPTIVE] = r.loc[r.position == "WR", "actual"] + 10
    r.loc[r.position == "RB", ADAPTIVE] = r.loc[r.position == "RB", "actual"]
    x = target85_summary(r)
    assert x["micro"][ADAPTIVE]["rates"]["5"] == pytest.approx(80/90)
    assert x["macroAdaptiveAt5"] == .5
    assert x["positionsCovered"] == ["RB", "WR"]
    assert x["basis"].endswith("NOT_FULL_BRR")
