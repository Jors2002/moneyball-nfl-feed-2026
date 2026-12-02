"""Refresh an owner-supplied official source list into an append-only private ledger."""
from __future__ import annotations

import argparse
from datetime import date, datetime, timedelta, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import urlsplit
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from moneyball8_evidence import timestamp
from moneyball_live_events import authority, digest, normalize, parse_practice_article
from moneyball_live_sources import official_events

MAX_ARTICLE = 3 * 1024 * 1024


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch_official(url):
    with build_opener(NoRedirect()).open(Request(url, headers={"User-Agent": "Moneyball/Live"}), timeout=12) as response:
        data = response.read(MAX_ARTICLE + 1)
    if not data or len(data) > MAX_ARTICLE:
        raise ValueError("SOURCE_SIZE_OUTSIDE_LIMIT")
    return data.decode("utf-8", errors="strict")


def assemble(config, registry, previous=None, *, fetch=fetch_official, clock=None):
    """An allowlisted hostname is not enough, claims are extracted from the source bytes."""
    clock = clock or (lambda: datetime.now(timezone.utc))
    season, week = config["season"], config["week"]
    start, end = map(date.fromisoformat, (config["windowStart"], config["windowEnd"]))
    if (end - start).days not in range(1, 9):
        raise ValueError("INVALID_WEEK_WINDOW")
    prior = previous or {}
    same_week = (prior.get("season"), prior.get("week")) == (season, week)
    history = list(prior.get("history", ())) if same_week else []
    captures, failures = [], []
    for source in config["sources"]:
        url, team = source["url"], source["team"]
        if not authority(url, team):
            failures.append({"url": url, "reason": "TEAM_AUTHORITY_UNVERIFIED"})
            continue
        try:
            html = fetch(url)
            acquired = clock().isoformat()
            args = dict(url=url, acquired_at=acquired, team=team, season=season, week=week, registry=registry)
            try:
                result = official_events(html, **args)
            except ValueError:
                if not source.get("heading"):
                    raise
                result = parse_practice_article(html, heading=source["heading"], event_date=source["eventDate"], **args)
            events = [event for event in result["events"]
                      if start <= date.fromisoformat(event["eventDate"]) <= end
                      and start <= timestamp(event["publishedAt"]).date() <= end]
            if not events:
                raise ValueError("EVENT_OUTSIDE_WEEK")
            captures.append({"url": url, "acquiredAt": acquired, "eventCount": len(events),
                             "sha256": sha256(html.encode()).hexdigest(), "exclusions": result["exclusions"]})
            history.extend(events)
        except (URLError, OSError, ValueError, KeyError) as exc:
            failures.append({"url": url, "reason": str(exc)})
    now = clock().isoformat()
    # Original publication/consultation dates survive a failed refresh. Revised
    # bytes are retained for provenance but identical fact readings collapse.
    archived = {}
    for item in history:
        archived.setdefault(digest({k:v for k,v in item.items() if k != "acquiredAt"}), item)
    history = list(archived.values())
    result = normalize(history, registry, decision_at=now, kickoff=None, season=season, week=week)
    secondary = [{**item,"state":"REVIEW_ONLY"} for item in config.get("secondary", [])]
    body = {"schemaVersion":1,"season":season,"week":week,"generatedAt":now,
            "history":history,"events":result["usable"],"conflicts":result["conflicts"],
            "availability":result["availability"],"rejected":result["rejected"],
            "captures":captures,"failures":failures,"secondary":secondary,
            "projectionAdjustment":None,"authorization":False}
    payload = json.dumps(body, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return {"payload":payload,"sha256":sha256(payload.encode()).hexdigest()}


def decode(document):
    payload = document["payload"]
    if sha256(payload.encode()).hexdigest() != document["sha256"]:
        raise ValueError("LEDGER_HASH_MISMATCH")
    return json.loads(payload)


NOTICE_PRODUCERS = {"RADAR_MONEYBALL", "MONEYBALL_PREKICKOFF"}
NOTICE_KINDS = {"HEALTH", "LINEUP", "WAIVERS", "CALENDAR", "ROLE"}


def freeze_automation_notice(report, *, clock=None):
    """Create an untrusted review packet, separate from parsed official evidence."""
    now = (clock or (lambda: datetime.now(timezone.utc)))()
    created = timestamp(report["created_at"])
    if not now - timedelta(hours=24) <= created <= now:
        raise ValueError("AUTOMATION_NOTICE_DATE_OUTSIDE_WINDOW")
    if report["producer"] not in NOTICE_PRODUCERS:
        raise ValueError("UNKNOWN_AUTOMATION_PRODUCER")
    season, week = report["season"], report["week"]
    if type(season) is not int or season < 2026 or type(week) is not int or not 1 <= week <= 18:
        raise ValueError("INVALID_NOTICE_SCOPE")
    if not 1 <= len(report["claims"]) <= 20:
        raise ValueError("INVALID_NOTICE_SIZE")
    claims = []
    for claim in report["claims"]:
        kind, player = claim["kind"], claim["player_id"]
        label = claim["summary"].strip()
        url = urlsplit(claim["source_url"])
        if not re.fullmatch(r"https://[a-z0-9.-]+(?:/[^\s?#]*)?", claim["source_url"], re.I) or not url.hostname:
            raise ValueError("INVALID_NOTICE_URL")
        if kind not in NOTICE_KINDS or not re.fullmatch(r"[A-Z0-9]{1,12}", player) or not 1 <= len(label) <= 320:
            raise ValueError("INVALID_NOTICE_CLAIM")
        published, observed = map(timestamp, (claim["published_at"], claim["observed_at"]))
        event = timestamp(claim["event_at"])
        if not event <= published <= observed <= created:
            raise ValueError("INVALID_NOTICE_CHRONOLOGY")
        claims.append({"kind":kind,"player_id":player,"summary":label,
                       "source_url":claim["source_url"],"event_at":event.isoformat(),
                       "published_at":published.isoformat(),"observed_at":observed.isoformat()})
    body = {"schemaVersion":1,"channel":"AUTOMATION_REVIEW","producer":report["producer"],
            "season":season,"week":week,"created_at":created.isoformat(),
            "review_only":True,"claims":claims}
    payload = json.dumps(body,ensure_ascii=False,separators=(",",":"),allow_nan=False)
    return {"payload":payload,"sha256":sha256(payload.encode()).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--config",type=Path)
    mode.add_argument("--notice",type=Path)
    parser.add_argument("--directory",type=Path,required=True)
    parser.add_argument("--registry",type=Path)
    parser.add_argument("--previous",type=Path)
    args = parser.parse_args()
    directory = args.directory.resolve()
    repository = Path(__file__).resolve().parent
    if directory == repository or repository in directory.parents:
        parser.error("Use a private directory outside the repository.")
    directory.mkdir(parents=True, mode=0o700, exist_ok=True)
    if directory.stat().st_mode & 0o077:
        parser.error("The evidence directory must have permissions 0700.")
    load = lambda path: json.loads(path.read_text())
    if args.notice:
        if args.registry or args.previous:
            parser.error("The review inbox does not use a registry or prior official ledger.")
        envelope = freeze_automation_notice(load(args.notice))
        prefix = "_MBCC_NOTICE_"
    else:
        if not args.registry:
            parser.error("--config requires --registry.")
        prior = decode(load(args.previous)) if args.previous else None
        envelope = assemble(load(args.config),load(args.registry),prior)
        prefix = "moneyball-live-"
    body = decode(envelope)
    target = directory / (prefix + envelope["sha256"] + ".json")
    raw = json.dumps(envelope,ensure_ascii=False).encode("utf-8")
    if args.notice and len(raw) > 32768:
        parser.error("The notice exceeds the private inbox byte limit.")
    # Publish only fully written bytes, even if two workers process the same notice.
    with tempfile.NamedTemporaryFile(dir=directory) as staging:
        staging.write(raw)
        staging.flush()
        os.fsync(staging.fileno())
        try:
            os.link(staging.name,target)
        except FileExistsError:
            pass
    if decode(load(target)) != body:
        raise ValueError("LEDGER_READBACK_MISMATCH")
    if args.notice:
        print(f'MB NOTICE | S{body["week"]} | {len(body["claims"])} | REVIEW_ONLY | {target}')
    else:
        print(f'MB LIVE | S{body["week"]} | {len(body["events"])} eventos | {len(body["failures"])} fuentes fallidas | {target}')


if __name__ == "__main__":
    main()
