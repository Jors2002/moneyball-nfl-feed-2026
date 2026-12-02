import copy
import pytest
from moneyball8_results import capture_week, compare_standings, score_components, save_private_snapshot
from moneyball8_league import STARTERS

STAMP="2026-11-30T23:00:00-06:00"
def inputs():
    league={"season":"2026","roster_positions":STARTERS+["BN"]*5,"scoring_settings":{"rec":1,"fum_lost":-2}}
    rosters=[]; matches=[]
    for i in range(1,11):
        ids=[f"{i}_{j}" for j in range(9)]
        rosters.append({"roster_id":i,"settings":{"wins":6,"losses":5,"ties":0,"fpts":1000,
                          "fpts_decimal":0,"fpts_against":1000,"fpts_against_decimal":0}})
        matches.append({"roster_id":i,"matchup_id":(i+1)//2,"starters":ids,"players":ids,
                        "points":9*i,"players_points":{p:i for p in ids},"starters_points":[i]*9,
                        "custom_points":None})
    return league,rosters,matches,{"season":"2026","week":13}

def final():
    return {"week":12,"status":"CONFIRMED_FINAL","source":"synthetic fixture","observed_at":STAMP}

def test_week_rollover_preserves_previous_result_without_inventing_closure():
    r=capture_week(*inputs(),12,STAMP)
    assert r["nfl_week"]==13 and r["week"]==12
    assert r["closure_status"]=="PROVISIONAL" and r["standings_coverage"]=="DIFFERENT_OR_MIXED_WEEK"
    assert r["matchups"][1][0]["individual_status"]=="MATCH"

def test_manual_override_and_missing_individual_points():
    l,r,m,n=inputs()
    m[0]["custom_points"]=100
    m[0].pop("players_points"); m[0].pop("starters_points")
    x=capture_week(l,r,m,n,12,STAMP,final())["matchups"][1][0]
    assert x["api_points"]==9 and x["effective_points"]==100
    assert x["individual_status"]=="INCOMPLETE" and x["starter_sum_delta"] is None

def test_stale_standings_derived_not_overwritten():
    l,r,m,n=inputs()
    old=capture_week(l,r,m,n,11,STAMP)
    new=capture_week(l,r,m,n,12,STAMP,final())
    x=compare_standings(old,new)
    assert x["status"]=="DISCREPANCY"
    assert x["official_standings"][0]["wins"]==6
    assert x["derived_standings"][0]["losses"]==6
    assert x["derived_standings"][1]["wins"]==7

def test_invalid_closure_or_pair():
    l,r,m,n=inputs()
    with pytest.raises(ValueError,match="Closure"): capture_week(l,r,m,n,12,STAMP,dict(final(),week=13))
    m[0]["matchup_id"]=99
    with pytest.raises(ValueError,match="five"): capture_week(l,r,m,n,12,STAMP)

def test_scoring_fumble_and_missing_components():
    s={"rec":1,"rec_yd":.1,"rush_yd":.1,"fum_lost":-2}
    c={"rec":2,"rec_yd":19,"rush_yd":50,"fum_lost":1}
    assert score_components(s,c,6.9)["status"]=="MATCH"
    assert score_components(s,c,8.9)["status"]=="DISCREPANCY"
    c.pop("fum_lost")
    assert score_components(s,c)["calculated"] is None

def test_scoring_def_and_k_unknown_rules_block():
    assert score_components({"sack":1,"def_td":6,"pts_allow_7_13":4},
          {"sack":3,"def_td":2},19)["status"]=="INCOMPLETE"
    assert score_components({"fgm_50p":5,"xpm":1},{"fgm_50p":1,"xpm":3},8)["status"]=="MATCH"

def test_immutable_vintages(tmp_path,monkeypatch):
    import moneyball8_results
    fake_repo=tmp_path/"repo"; fake_repo.mkdir()
    monkeypatch.setattr(moneyball8_results,"__file__",str(fake_repo/"moneyball8_results.py"))
    x=capture_week(*inputs(),12,STAMP,final())
    with pytest.raises(ValueError): save_private_snapshot(fake_repo,x)
    folder=tmp_path/"private"
    a=save_private_snapshot(folder,x); assert save_private_snapshot(folder,x)==a
    y=copy.deepcopy(x); y["matchups"][1][0]["api_points"]=10
    b=save_private_snapshot(folder,y); assert a!=b and a.exists()


@pytest.mark.parametrize("settings", [{}, {"rec":0, "fum_lost":0}])
def test_scoring_unknown_configuration_cannot_validate_zero(settings):
    r=score_components(settings,{},0)
    assert r["status"]=="INCOMPLETE" and r["calculated"] is None
    assert r["missing"]==["ACTIVE_SCORING_SETTINGS"]

def test_observed_zero_with_real_rules_remains_valid():
    assert score_components({"rec":1},{"rec":0},0)["status"]=="MATCH"


def test_brr_white_fumble_and_pittsburgh_turnovers():
    from moneyball8_results import reconcile_position

    rules = {'rec':1,'rec_yd':.1,'rush_yd':.1,'fum_lost':-2,
             'sack':1,'int':2,'fum_rec':2,'def_td':6,'pts_allow_1_6':7}
    white = {'rec':2,'rec_yd':41,'rush_yd':28,'fum_lost':1,'pts_ppr':500}
    result = reconcile_position(rules,'RB',white,6.9)
    assert result['status'] == 'MATCH'
    assert result['known_contributions']['fum_lost'] == -2
    dst = {'sack':3,'int':2,'fum_rec':1,'def_td':2,'pts_allow':3}
    assert reconcile_position(rules,'DEF',dst,28)['calculated'] == 28
    assert reconcile_position(rules,'DEF',dst,27)['delta'] == 1
    assert reconcile_position(rules,'DEF',{**dst,'pts_allow_1_6':0},28)['source_conflicts']


def test_brr_sparse_counter_and_unknown_bonus_never_settle():
    from moneyball8_results import reconcile_position

    stats = {'sack':3,'pts_allow':3}
    result = reconcile_position({'sack':1,'ff':1,'pts_allow_1_6':7},'DEF',stats,10)
    assert result['status'] == 'INCOMPLETE'
    assert result['known_subtotal'] == 10
    assert result['unexplained_balance'] == 0
    assert result['missing'] == ['ff']
    result = reconcile_position({'sack':1,'custom_combo_bonus':5},'DEF',stats,3)
    assert result['status'] == 'INCOMPLETE'
    assert result['unsupported_rules'] == ['custom_combo_bonus']
