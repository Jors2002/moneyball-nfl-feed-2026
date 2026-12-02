"""Refresh an owner-supplied official source list into an append-only private ledger."""
from __future__ import annotations

import argparse
from datetime import date, datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("config","registry","directory","previous"):
        parser.add_argument("--"+name,type=Path,required=name != "previous")
    args = parser.parse_args()
    directory = args.directory.resolve()
    repository = Path(__file__).resolve().parent
    if directory == repository or repository in directory.parents:
        parser.error("Use a private directory outside the repository.")
    directory.mkdir(parents=True, mode=0o700, exist_ok=True)
    if directory.stat().st_mode & 0o077:
        parser.error("The evidence directory must have permissions 0700.")
    load = lambda path: json.loads(path.read_text())
    envelope = assemble(load(args.config),load(args.registry),decode(load(args.previous)) if args.previous else None)
    body = decode(envelope)
    target = directory / ("moneyball-live-" + envelope["sha256"] + ".json")
    with target.open("x") as file:
        json.dump(envelope,file,ensure_ascii=False)
    if decode(load(target)) != body:
        raise ValueError("LEDGER_READBACK_MISMATCH")
    print(f'MB LIVE | S{body["week"]} | {len(body["events"])} eventos | {len(body["failures"])} fuentes fallidas | {target}')


if __name__ == "__main__":
    main()
