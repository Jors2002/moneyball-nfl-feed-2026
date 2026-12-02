from datetime import datetime, timezone
from urllib.error import URLError

import pytest

from moneyball_live_intelligence import assemble, decode

URL = "https://www.chiefs.com/news/week-13-injury-report-example"
AT = datetime(2026, 12, 2, 1, tzinfo=timezone.utc)
CONFIG = {
    "season":2026, "week":13, "windowStart":"2026-11-30", "windowEnd":"2026-12-07",
    "sources":[{"url":URL,"team":"KC"}],
}
REGISTRY = {"1":{"team":"KC","full_name":"Example Runner","gsis_id":"00-123"}}
HEAD = '<script>{"datePublished":"2026-12-01T18:00:00Z"}</script>'
def report(status="OUT", name="Example Runner"):
    return HEAD + f"""<h2>Kansas City Chiefs</h2><table>
    <tr><th>Player</th><th>Injury</th><th>Tue</th><th>Game Status</th></tr>
    <tr><td>RB {name}</td><td>Rest</td><td>LP</td><td>{status}</td></tr></table>"""


def parse(html, config=CONFIG, registry=REGISTRY, previous=None):
    return decode(assemble(config,registry,previous,fetch=lambda _:html,clock=lambda:AT))


def test_official_designation_binds_identity_and_context():
    r = parse(report())
    assert r["availability"]["1"]["status"] == "UNAVAILABLE"
    assert {e["kind"] for e in r["events"]} == {"DESIGNATION","PRACTICE","PRACTICE_CONTEXT"}
    assert all(e["nflId"] == "00-123" for e in r["events"])
    assert r["projectionAdjustment"] is None
    assert r["authorization"] is False


def test_duplicate_claims_keep_one_signal_and_conflict_with_new_disposition():
    original = parse(report())
    repeated = parse(report(),previous=original)
    assert len(repeated["history"]) == 3
    assert len(repeated["events"]) == 3
    conflicting = parse(report("ACTIVE"),previous=original)
    assert conflicting["availability"]["1"]["status"] == "CONFLICT"
    assert conflicting["conflicts"]


@pytest.mark.parametrize("html,registry",[
    (report(name="Other Runner"),REGISTRY),
    (report(),{"1":{**REGISTRY["1"],"team":"TEN"}}),
    (report().replace(HEAD,""),REGISTRY),
    (report().replace("2026-12-01","2026-11-24"),REGISTRY),
])
def test_unbound_or_stale_reports_do_not_become_evidence(html,registry):
    r = parse(html,registry=registry)
    assert not r["events"]
    assert r["failures"]


def test_source_failure_preserves_previous_and_rumors_cannot_drive_projection():
    original = parse(report())
    def failed(_):
        raise URLError("offline")
    config = {**CONFIG,"secondary":[{"url":"https://example.org/story","claim":"Active"}]}
    r = decode(assemble(config,REGISTRY,original,fetch=failed,clock=lambda:AT))
    assert r["events"] == original["events"]
    assert r["failures"] and r["secondary"][0]["state"] == "REVIEW_ONLY"
    assert r["availability"]["1"]["status"] == "UNAVAILABLE"
    assert r["projectionAdjustment"] is None


def test_corrupted_archive_is_rejected():
    with pytest.raises(ValueError,match="LEDGER_HASH_MISMATCH"):
        decode({"payload":"{}","sha256":"0"*64})


def test_automation_notice_isolated_from_official_medical_state():
    from copy import deepcopy
    from moneyball_live_intelligence import freeze_automation_notice

    report = {"producer":"RADAR_MONEYBALL","season":2026,"week":13,
              "created_at":"2026-12-01T18:00:00Z",
              "claims":[{"kind":"HEALTH","player_id":"42","summary":"Aún por verificar",
                         "source_url":"https://example.invalid/team/report",
                         "event_at":"2026-12-01T15:00:00Z","published_at":"2026-12-01T16:00:00Z",
                         "observed_at":"2026-12-01T17:00:00Z","official":True,"state":"OUT"}]}
    body = decode(freeze_automation_notice(report,clock=lambda:AT))
    assert body['review_only'] is True
    assert 'official' not in body['claims'][0] and 'state' not in body['claims'][0]
    alternative = deepcopy(report)
    alternative['claims'][0]['source_url'] += '?secret=value'
    with pytest.raises(ValueError,match="URL"):
        freeze_automation_notice(alternative,clock=lambda:AT)
    alternative = deepcopy(report)
    alternative['claims'][0]['observed_at'] = '2026-12-01T15:00:00Z'
    with pytest.raises(ValueError,match="CHRONOLOGY"):
        freeze_automation_notice(alternative,clock=lambda:AT)
