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
