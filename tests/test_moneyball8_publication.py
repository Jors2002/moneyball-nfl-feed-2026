import copy
from datetime import datetime, timezone
from urllib.error import HTTPError
import io
import pytest
from moneyball8_cache import fetch
from moneyball8_publication import validate_pair, producer_identity

URL = "https://github.com/nflverse/nflverse-data/releases/download/stats_player/stats_player_week_2026.csv"

class Response(io.BytesIO):
    headers = {}

def test_expired_redirect_restarts_canonical_url(tmp_path):
    calls, waits = [], []
    def opener(req, **kwargs):
        calls.append(req.full_url)
        if len(calls) == 1:
            raise HTTPError(URL, 618, "jwt:expired", {}, None)
        return Response(b"player,week\na,12\n")
    result = fetch(URL, tmp_path / "stats.csv", opener=opener, sleeper=waits.append)
    assert result["cache_status"] == "DOWNLOADED"
    assert calls == [URL, URL] and waits == [1]

def test_exhausted_retry_retains_last_good(tmp_path):
    path = tmp_path / "stats.csv"
    fetch(URL, path, opener=lambda *a, **k: Response(b"player,week\na,12\n"))
    before = path.read_bytes(), (tmp_path / "stats.csv.provenance.json").read_bytes()
    calls = []
    def fail(*a, **k):
        calls.append(1)
        raise HTTPError(URL, 618, "jwt:expired", {}, None)
    with pytest.raises(HTTPError):
        fetch(URL, path, opener=fail, sleeper=lambda _: None)
    assert len(calls) == 3
    assert before == (path.read_bytes(), (tmp_path / "stats.csv.provenance.json").read_bytes())

def test_nonretryable_404(tmp_path):
    calls = []
    def fail(*a, **k):
        calls.append(1)
        raise HTTPError(URL, 404, "not found", {}, None)
    with pytest.raises(HTTPError):
        fetch(URL, tmp_path / "stats.csv", opener=fail, sleeper=lambda _: None)
    assert len(calls) == 1

def fixture():
    stamp = datetime.now(timezone.utc).isoformat()
    producer = producer_identity({"GITHUB_RUN_ID": "32", "GITHUB_RUN_ATTEMPT": "1", "GITHUB_SHA": "abc"})
    source = {"schemaVersion": 5, "season": 2026, "thruWeek": 12, "generatedAt": stamp}
    forecast = {"schemaVersion": 80, "season": 2026, "asOfWeek": 12, "targetWeek": 13,
                "generatedAt": stamp, "sourceGeneratedAt": stamp, "predictionVintage": "v",
                "producer": producer, "bySleeper": {str(i): {"position": "RB", "projection": 10,
                "interval80": {"lower": 2, "upper": 18}} for i in range(100)}}
    role = {"schemaVersion": 81, "season": 2026, "asOfWeek": 12, "targetWeek": 13,
            "forecastGeneratedAt": stamp, "forecastVintage": "v", "producer": producer,
            "quality": {"targetScheduleVerified": True},
            "bySleeper": {sid: {"originalProjection": 10, "adjustedProjection": None,
            "decisionProjection": 10, "roleEvaluation": {"decisionAllowed": True}} for sid in forecast["bySleeper"]}}
    return source, forecast, role, producer

def test_current_pair_passes():
    assert validate_pair(*fixture()) == 100

@pytest.mark.parametrize("field,value,error", [
    ("producer", {"GITHUB_RUN_ID": "31"}, "MIXED_OR_STALE_PRODUCER"),
    ("forecastGeneratedAt", "old", "STALE_ROLE_VINTAGE"),
    ("forecastVintage", "old", "Role evidence does not match"),
    ("season", 2025, "ROLE_SEASON_MISMATCH"),
    ("targetWeek", 12, "Role evidence does not match"),
    ("quality", {}, "TARGET_SCHEDULE_NOT_VERIFIED"),
])
def test_reject_stale_role(field, value, error):
    source, forecast, role, expected = fixture()
    role = copy.deepcopy(role)
    role[field] = value
    with pytest.raises(ValueError, match=error):
        validate_pair(source, forecast, role, expected)

def test_reject_stale_source():
    source, forecast, role, expected = fixture()
    source["generatedAt"] = "new"
    with pytest.raises(ValueError, match="STALE_SOURCE_VINTAGE"):
        validate_pair(source, forecast, role, expected)
