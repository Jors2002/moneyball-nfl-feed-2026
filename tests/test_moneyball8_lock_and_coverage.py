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


from moneyball8_decisions import compare_lineup_scenarios, SLOTS
import copy

def _scenarios(rows):
    return {n:{p["id"]:p["projection"] for p in rows} for n in ("conservative","favorable")}

def test_scenario_engine_covers_all_legal_flex_candidates_and_different_optima():
    # Generic regression for overlooked returning WR and fragile RB.
    rows=roster()+[player("returning_wr","WR",10),player("fragile_rb","RB",18),
                    player("extra_wr","WR",8),player("extra_te","TE",40)]
    scenarios=_scenarios(rows)
    scenarios["conservative"]["fragile_rb"]=0
    scenarios["favorable"]["fragile_rb"]=30
    before=copy.deepcopy(rows)
    r=compare_lineup_scenarios(rows,scenarios)
    assert r["status"]=="OK" and r["lineup_count"]>1
    assert set(r["coverage"]["considered"])=={p["id"] for p in rows}
    assert "fragile_rb" in r["best_by_scenario"]["central"]["ids"]
    assert "fragile_rb" not in r["maximin"]["ids"]
    assert "returning_wr" in r["maximin"]["ids"]
    assert r["best_by_scenario"]["central"]["totals"]["central"]==optimize_lineup(rows)["total"]
    assert all(set(x["assignment"])==set(SLOTS) and len(x["ids"])==9 for x in r["lineups"])
    assert all(x["assignment"]["WRRB_FLEX"] not in {"5","extra_te"} for x in r["lineups"])
    assert len({tuple(x["ids"]) for x in r["lineups"]})==r["lineup_count"]
    assert rows==before and not r["authorization"] and r["championship_probability"] is None

def test_scenarios_missing_candidate_and_missing_score_fail_closed():
    rows=roster()+[player("unverified","WR",None)]
    scenarios=_scenarios(rows)
    del scenarios["conservative"]["1"]
    r=compare_lineup_scenarios(rows,scenarios)
    assert r["status"]=="INSUFFICIENT_DATA" and r["maximin"] is None and r["minimax_regret"] is None
    assert r["coverage"]["unknown_candidates"]==[{"id":"unverified","reason":"PROJECTION_MISSING"}]
    assert {"scenario":"conservative","id":"1"} in r["coverage"]["missing_scenario_scores"]

def test_scenarios_locked_bench_locked_starter_and_bye():
    rows=roster()+[player("locked","WR",99),player("bye","RB",99,bye=True),player("replacement","QB",99)]
    r=compare_lineup_scenarios(rows,_scenarios(rows),{"QB":"0"},["locked"])
    assert r["status"]=="OK"
    assert all(x["assignment"]["QB"]=="0" and "locked" not in x["ids"] and "bye" not in x["ids"] for x in r["lineups"])
    assert "replacement" in r["coverage"]["cannot_fit_complete_lineup"]

def test_scenarios_missing_legal_slot_does_not_certify_winner():
    rows=roster()
    rows[5]["bye"]=True
    r=compare_lineup_scenarios(rows,_scenarios(rows))
    assert r["status"]=="INSUFFICIENT_DATA" and r["lineup_count"]==0 and r["maximin"] is None
