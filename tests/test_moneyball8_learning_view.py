from copy import deepcopy
from datetime import datetime, timezone
import pytest
from moneyball8_learning_view import build_view
from moneyball8_learning import MODELS

NOW = datetime(2026, 12, 1, 18, tzinfo=timezone.utc)


def data():
    base = {"name": "Synthetic", "position": "WR", "projection": 12.0}
    f = dict(season=2026, asOfWeek=12, targetWeek=13, predictionVintage="fixture",
             generatedAt="2026-12-01T10:00:00Z", scoring={"pass_int_points": -1},
             bySleeper={str(i): deepcopy(base) for i in range(1, 5)})
    player = dict(position="WR", incumbent=12.0, adaptive=10.0,
                  decisionAuthorized=False, availability="UNVERIFIED",
                  components=dict.fromkeys(MODELS, 10.0),
                  weights=dict.fromkeys(MODELS, 1/len(MODELS)), interval80=[2, 18])
    s = dict(schemaVersion=1, status="ARCHIVED_PREGAME_SHADOW", productionAuthorized=False,
             season=2026, asOfWeek=12, targetWeek=13, referenceVintage="fixture",
             scoring={"basis": "nflverse_ppr", "pass_int_points": -1},
             generatedAt="2026-12-01T11:00:00Z", earliestKickoff="2026-12-03T20:00:00Z",
             bySleeper={str(i): deepcopy(player) for i in range(1, 4)})
    r = {"bySleeper": {str(i): {
        "roleEvaluation": {"decisionAllowed": i != 3, "status": "TEST"},
        "targetWeekSchedule": {"status": "BYE" if i == 2 else "SCHEDULED",
                               "week": 13, "team": "TEST"}}
        for i in range(1, 5)}}
    return f, r, s


def test_view_masks_bye_review_missing():
    f, r, s = data()
    out = build_view(f, r, s, NOW)
    assert out["counts"] == {"CONDITIONAL_REFERENCE_ONLY": 1, "EXCLUDED_BYE": 1,
                              "ROLE_REVIEW_REQUIRED": 1, "SHADOW_MISSING": 1}
    assert out["bySleeper"]["1"]["adaptiveReference"] == 10
    for sid in ("2", "3", "4"):
        assert out["bySleeper"][sid]["adaptiveReference"] is None
        assert out["bySleeper"][sid]["incumbentReference"] is None
    assert all(p["decisionAuthorized"] is False for p in out["bySleeper"].values())
    assert s["bySleeper"]["2"]["adaptive"] == 10


@pytest.mark.parametrize("key,value", [("referenceVintage", "stale"), ("targetWeek", 12),
                                      ("productionAuthorized", True),
                                      ("generatedAt", "2026-12-03T21:00:00Z"),
                                      ("generatedAt", "2026-12-01T09:00:00Z")])
def test_reject_incompatible_shadow(key, value):
    f, r, s = data()
    s[key] = value
    with pytest.raises(ValueError):
        build_view(f, r, s, NOW)


def test_reject_corrupt_weighted_prediction():
    f, r, s = data()
    s["bySleeper"]["1"]["adaptive"] = 11
    with pytest.raises(ValueError):
        build_view(f, r, s, NOW)


def test_late_view_never_claims_actionable():
    f, r, s = data()
    out = build_view(f, r, s, datetime(2026, 12, 4, tzinfo=timezone.utc))
    assert out["bySleeper"]["1"]["state"] == "PREGAME_WINDOW_ENDED_RECHECK_LOCKS"
    assert out["bySleeper"]["1"]["adaptiveReference"] is None
