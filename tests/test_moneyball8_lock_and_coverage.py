from test_moneyball8_decisions import roster, player
import pytest
from moneyball8_decisions import optimize_lineup
from moneyball8_role_pipeline import target_week_role_gate

def test_locked_bench_cannot_enter_lineup():
    rows=roster()+[player("locked","WR",100)]
    assert optimize_lineup(rows)["total"]==195
    r=optimize_lineup(rows,locked_bench_ids=["locked"])
    assert r["total"]==104 and "locked" not in r["assignment"].values()

def test_locked_bench_conflict():
    with pytest.raises(ValueError,match="bench and starting"):
        optimize_lineup(roster(),{"QB":"0"},locked_bench_ids=["0"])

def test_missing_latest_not_false_team_change():
    sidecar={"bySleeper":{"p":{"team":None,"decisionProjection":12,
       "roleEvaluation":{"status":"NO_CURRENT_OBSERVATION","decisionAllowed":False}}}}
    x=target_week_role_gate(sidecar,[],{"CAR"},13)["bySleeper"]["p"]
    assert x["roleEvaluation"]["status"]=="NO_CURRENT_OBSERVATION"
    assert x["roleEvaluation"]["quality"]=="LATEST_OBSERVATION_MISSING"
    assert x["decisionProjection"] is None and not x["roleEvaluation"]["decisionAllowed"]
