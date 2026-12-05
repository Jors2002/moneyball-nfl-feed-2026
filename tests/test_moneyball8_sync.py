from datetime import datetime, timezone
import json
import pytest
from moneyball8_learning_view import archive_receipt, preserve_frozen, digest

NOW = datetime(2026, 12, 5, tzinfo=timezone.utc)

def fixture(tmp_path, week=13, year=2026):
    meta = dict(season=year, targetWeek=week, asOfWeek=week-1)
    r = dict(meta, schemaVersion=1, status='SUCCESS', forecastVintage='prior', players=1)
    rr = json.dumps(r).encode()
    sha = archive_receipt(tmp_path, rr)
    s = dict(meta, schemaVersion=1, status='ARCHIVED_PREGAME_SHADOW', productionAuthorized=False,
             referenceVintage='prior', generatedAt='2026-12-02T10:00:00Z',
             earliestKickoff='2026-12-04T01:15:00Z', scoring={'basis':'nflverse_ppr','pass_int_points':-1})
    raw = json.dumps(s).encode()
    v = dict(meta, schemaVersion=1, status='CONDITIONAL_RESEARCH_VIEW', decisionAuthorized=False,
             referenceVintage='prior', generatedAt='2026-12-02T11:00:00Z', shadowGeneratedAt=s['generatedAt'],
             earliestKickoff=s['earliestKickoff'], scoring=s['scoring'], coreReceiptSha256=sha,
             shadowSha256=digest(raw), bySleeper={'1':{}})
    p = tmp_path/'decision_view.json'
    p.write_text(json.dumps(v))
    return s,raw,v,dict(meta,forecastVintage='live'),p


def test_preserves_issued_pair_across_live_updates(tmp_path):
    s,raw,v,current,p=fixture(tmp_path)
    before=p.read_bytes()
    for i in range(5):
        assert preserve_frozen(tmp_path,s,raw,dict(current,forecastVintage=str(i)),NOW)==v
    assert p.read_bytes()==before


@pytest.mark.parametrize('field,value',[('season',2027),('targetWeek',14),('asOfWeek',13)])
def test_no_cross_scope(tmp_path,field,value):
    s,raw,v,current,p=fixture(tmp_path)
    with pytest.raises(ValueError): preserve_frozen(tmp_path,s,raw,dict(current,**{field:value}),NOW)


@pytest.mark.parametrize('field,value',[('decisionAuthorized',True),('generatedAt','2026-12-05T00:00:00Z'),('referenceVintage','wrong'),('shadowSha256','wrong'),('coreReceiptSha256','../wrong'),('scoring',{})])
def test_reject_bad_view(tmp_path,field,value):
    s,raw,v,current,p=fixture(tmp_path)
    p.write_text(json.dumps(dict(v,**{field:value})))
    with pytest.raises(ValueError): preserve_frozen(tmp_path,s,raw,current,NOW)


def test_no_mutation_or_repair_of_corrupt_receipt(tmp_path):
    s,raw,v,current,p=fixture(tmp_path)
    receipt=tmp_path/'receipts'/(v['coreReceiptSha256']+'.json')
    original=receipt.read_bytes()
    receipt.write_bytes(b'{}')
    with pytest.raises(ValueError): preserve_frozen(tmp_path,s,raw,current,NOW)
    with pytest.raises(ValueError): archive_receipt(tmp_path,original)
    assert receipt.read_bytes()==b'{}'


def test_archive_idempotent(tmp_path):
    raw=b'{"receipt":1}\n'
    sha=archive_receipt(tmp_path,raw)
    assert archive_receipt(tmp_path,raw)==sha
    assert (tmp_path/'receipts'/(sha+'.json')).read_bytes()==raw
