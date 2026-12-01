from datetime import datetime,timezone
from test_moneyball8_decisions import roster,player
from moneyball8_waiver import enumerate_waivers
from moneyball8_catalog import reconcile_catalog
import pytest

def test_all_possible_drops_and_no_move():
    rows=roster()+[player("add","RB",20)]
    ids=[str(i) for i in range(9)]
    r=enumerate_waivers(ids,["add"],{13:rows},{"current":[13]},capacity=9,protected_ids=["1"])
    assert r["evaluated_count"]==9 and r["no_move"]["weeks"][13]["delta"]==0
    assert any(x["drops"]==["1"] and x["protected_review"]==["1"] for x in r["alternatives"])
    assert not r["authorization"]
    assert any(x["comparison"]["weeks"][13]["delta"]==11 for x in r["alternatives"])

def test_missing_te_is_coverage_improvement_not_fake_points():
    rows=roster();rows[5]["bye"]=True
    rows.append(player("te","TE",7))
    r=enumerate_waivers([str(i) for i in range(9)],["te"],{14:rows},{"current":[14]},capacity=9)
    alt=next(x for x in r["alternatives"] if x["drops"]==["5"])
    assert alt["coverage"][14]["before_missing"]==["TE"]
    assert alt["coverage"][14]["after_missing"]==[] and alt["coverage"][14]["delta"] is None

def test_lock_blocked_and_two_acquisitions():
    rows=roster()+[player("a","RB",20),player("b","WR",20)]
    r=enumerate_waivers([str(i) for i in range(9)],["a","b"],{13:rows},{"current":[13]},capacity=9,max_adds=2,locked_by_week={13:{"QB":"0"}})
    assert any(x["adds"]==["a","b"] and x["drops"]==["0","1"] and x["status"]=="BLOCKED_LOCKED_PLAYER" for x in r["alternatives"])
    assert any(x["adds"]==["a","b"] and x["comparison"] and x["comparison"]["weeks"][13]["delta"] is not None for x in r["alternatives"])

def test_catalog_does_not_promote_retired_duplicate_or_conflict_and_has_all_dst():
    now=datetime(2026,11,30,23,tzinfo=timezone.utc)
    stamp="2026-11-30T21:00:00Z"
    def rec(id,status="ACTIVE",team="CAR"):
        return dict(stable_id=id,status=status,team=team,position="WR",event_at=stamp,published_at=stamp,
                    fetched_at=stamp,content_verified=True,source_url="https://www.nfl.com/roster")
    c={id:{"team":"CAR","position":"WR"} for id in ["active","old","dup1","dup2","conflict","unknown"]}
    verified={"active":rec("a"),"old":rec("o","RETIRED"),"dup1":rec("d"),"dup2":rec("d"),"conflict":rec("c",team="TB")}
    rosters=[{"roster_id":i,"players":["JAC"] if i==1 else []} for i in range(1,11)]
    rows=reconcile_catalog(c,rosters,verified,now,["www.nfl.com"])
    idx={r["id"]:r for r in rows}
    assert idx["active"]["scout_candidate"] and idx["active"]["claimability"]=="UNKNOWN"
    assert not any(idx[k]["scout_candidate"] for k in ["old","dup1","dup2","conflict","unknown"])
    assert idx["JAX"]["owner"]==1
    assert sum(r["position"]=="DEF" for r in rows)==32


def test_reserve_ownership_not_mistaken_for_available_free_agent():
    now=datetime(2026,11,30,23,tzinfo=timezone.utc)
    stamp="2026-11-30T21:00:00Z"
    catalog={"reserve":{"team":"CAR","position":"WR"}}
    verified={"reserve":dict(stable_id="stable",status="IR",team="CAR",position="WR",
        event_at=stamp,published_at=stamp,fetched_at=stamp,content_verified=True,source_url="https://www.nfl.com/roster")}
    rosters=[{"roster_id":i,"players":[]} for i in range(1,11)]
    rosters[0]["reserve"]=["reserve"]
    row=next(r for r in reconcile_catalog(catalog,rosters,verified,now,["www.nfl.com"]) if r["id"]=="reserve")
    assert row["owner"]==1 and not row["stash_candidate"] and not row["scout_candidate"]
    rosters[0]["players"]=["reserve"]
    assert next(r for r in reconcile_catalog(catalog,rosters,verified,now,["www.nfl.com"]) if r["id"]=="reserve")["owner"]==1
    rosters[1]["players"]=["reserve"]
    with pytest.raises(ValueError,match="Duplicate ownership"):
        reconcile_catalog(catalog,rosters,verified,now,["www.nfl.com"])
