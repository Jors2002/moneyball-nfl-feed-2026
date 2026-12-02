from copy import deepcopy

import pytest

from moneyball8_market_benchmark import freeze_market, grade_market


def examples():
    common = {'season':2026,'week':13,'first_kickoff':'2026-12-04T01:15:00Z',
              'scoring':{'rec':1,'pass_int':-1},'issued_at':'2026-12-02T13:00:00Z',
              'storage_permitted':True,'source_verified':True,'source_receipt':'source-example',
              'source_url':'https://example.invalid/analysis','provider':'Example'}
    ext = {**common,'rows':[{'id':'x','position':'RB','points':12.}]}
    model = {**common,'rows':[{'id':'x','position':'RB','points':15.},
                               {'id':'missing','position':'RB','points':18.}]}
    result = {**common,'status':'FINAL','closed_at':'2026-12-08T04:22:00Z',
              'captured_at':'2026-12-08T12:00:00Z','rows':[{'id':'x','position':'RB','points':0.}]}
    return ext,model,result


def test_market_pairs_preserve_actual_zero_and_exclude_missing_players():
    a,b,y = examples()
    when = '2026-12-03T13:00:00Z'
    a,b = [freeze_market(x,when) for x in (a,b)]
    grade = grade_market(a,b,y,expected_scoring=y['scoring'])
    assert grade['point_metrics']['incumbent'] == {'n':1,'mae':15.,'rmse':15.,'bias':15.}
    assert grade['point_metrics']['market']['mae'] == 12.
    assert grade['distribution_metrics']['market']['wis'] is None
    assert grade['competitive'] is None
    assert grade['promotion_authorized'] is False
    tampered = deepcopy(a)
    tampered['body']['rows'][0]['points'] = 0.
    with pytest.raises(ValueError,match='hash mismatch'):
        grade_market(tampered,b,y,expected_scoring=y['scoring'])


def test_market_blocks_late_capture_unauthorized_source_and_wrong_scoring():
    a,b,y = examples()
    when = '2026-12-03T13:00:00Z'
    with pytest.raises(ValueError,match='before kickoff'):
        freeze_market(a,a['first_kickoff'])
    with pytest.raises(ValueError,match='permission'):
        freeze_market({**a,'storage_permitted':False},when)
    with pytest.raises(ValueError,match='scoring mismatch'):
        grade_market(freeze_market(a,when),freeze_market(b,when),y,expected_scoring={'rec':.5})
    with pytest.raises(ValueError,match='closure evidence'):
        grade_market(freeze_market(a,when),freeze_market(b,when),{**y,'status':'PROVISIONAL'},
                     expected_scoring=y['scoring'])


def test_market_reports_paired_wis_and_legal_lineup_regret_from_frozen_roster():
    from moneyball_live_events import digest
    from moneyball_precision_lab import LEVELS

    a,b,y = examples()
    positions = ['QB','RB','RB','WR','WR','TE','RB','K','DEF','RB']
    roster = [{'id':str(i),'positions':[p],'available':True} for i,p in enumerate(positions)]
    for capture in (a,b):
        capture['roster_sha256'] = digest(roster)

    def rows(scores, intervals):
        return [dict(id=str(i),position=pos,points=score,**(
            {'median':score,'intervals':{str(level):[score-level/10,score+level/10] for level in LEVELS}}
            if intervals else {})) for i,(pos,score) in enumerate(zip(positions,scores))]

    a['rows'] = rows([12.]*9+[5.],True)
    b['rows'] = rows([12.]*9+[15.],True)
    y['rows'] = rows([12.]*9+[5.],False)
    f,g = [freeze_market(x,'2026-12-03T13:00:00Z') for x in (a,b)]
    grade = grade_market(f,g,y,expected_scoring=y['scoring'],roster=roster)
    assert grade['distribution_metrics']['market']['wis'] < grade['distribution_metrics']['incumbent']['wis']
    assert grade['distribution_metrics']['market']['interval_coverage'][80]==1.
    assert grade['competitive']['market']['regret']==0.
    assert grade['competitive']['incumbent']['regret']==7.
    assert grade['competitive']['market_minus_incumbent']==7.
    with pytest.raises(ValueError, match='not bound'):
        grade_market(f,g,y,expected_scoring=y['scoring'],roster=roster[:-1])
