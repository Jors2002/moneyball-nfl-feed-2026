"""Ownership and active-player evidence are different layers.

Caller supplies a dated, verified NFL roster map and a complete league ownership
snapshot. Missing/ambiguous identities are retained for inspection but not
promoted to actionable candidates. No waiver lock or IR eligibility is inferred.
"""
from datetime import datetime,timezone
from moneyball8_evidence import timestamp

TEAMS=set("ARI ATL BAL BUF CAR CHI CIN CLE DAL DEN DET GB HOU IND JAX KC LAC LAR LV MIA MIN NE NO NYG NYJ PHI PIT SEA SF TB TEN WAS".split())
ALIASES={"JAC":"JAX","LA":"LAR","WSH":"WAS"}
POSITIONS={"QB","RB","WR","TE","K"}
def norm(team):
    return ALIASES.get(team,team)
def reconcile_catalog(catalog, rosters, verified_players, now, official_hosts=(), max_age_hours=72):
    from urllib.parse import urlsplit
    if now.tzinfo is None or len(rosters)!=10:
        raise ValueError("Ten teams and aware cutoff required")
    if len({r["roster_id"] for r in rosters})!=10:
        raise ValueError("Duplicate roster IDs")
    ownership={}
    for r in rosters:
        # Sleeper reserve/taxi may be repeated in players or supplied separately.
        if not isinstance(r.get("players"), list): raise ValueError("Missing roster ownership list")
        ids = set()
        for field in ("players", "reserve", "taxi"):
            values = r.get(field)
            if values is None: continue
            if not isinstance(values, list): raise ValueError("Invalid roster ownership list")
            for raw in values:
                if raw is None or not str(raw): raise ValueError("Invalid ownership ID")
                sid=str(raw); ids.add(norm(sid) if norm(sid) in TEAMS else sid)
        for sid in ids:
            if sid in ownership: raise ValueError("Duplicate ownership")
            ownership[sid]=r["roster_id"]
    identities={}
    for sid, rec in verified_players.items():
        ident=rec.get("stable_id")
        if ident: identities.setdefault(ident,[]).append(str(sid))
    duplicates={sid for ids in identities.values() if len(ids)>1 for sid in ids}
    rows=[]
    for sid,p in catalog.items():
        sid=str(sid)
        if norm(sid) in TEAMS or p.get("position") in ("DEF","DST"):continue
        rec=verified_players.get(sid)
        quality="UNVERIFIED_IDENTITY_OR_STATUS"
        if sid in duplicates:quality="DUPLICATE_STABLE_ID"
        elif rec:
            try:
                event,published,fetched=(timestamp(rec[k]) for k in ("event_at","published_at","fetched_at"))
                url=urlsplit(rec.get("source_url",""))
                fresh=event<=published<=fetched<=now and (now-event).total_seconds()<=max_age_hours*3600
                valid=rec.get("content_verified") is True and url.scheme=="https" and url.hostname in official_hosts and bool(rec.get("stable_id"))
                if fresh and valid and rec.get("status") in ("ACTIVE","IR","PUP","SUSPENDED","PRACTICE_SQUAD","RETIRED","FREE_AGENT_NFL"):
                    if rec["status"] in ("RETIRED","FREE_AGENT_NFL"):
                        quality=rec["status"]
                    elif norm(rec.get("team")) in TEAMS and rec.get("position") in POSITIONS:
                        quality=rec["status"] if norm(p.get("team"))==norm(rec["team"]) and p.get("position")==rec["position"] else "PROVIDER_CONFLICT"
            except (KeyError,ValueError,TypeError):
                pass
        rows.append({"id":sid,"position":p.get("position"),"catalog_team":p.get("team"),
                     "owner":ownership.get(sid),"nfl_status":quality,
                     "claimability":"UNKNOWN",
                     "scout_candidate":ownership.get(sid) is None and quality=="ACTIVE",
                     "stash_candidate":ownership.get(sid) is None and quality in ("IR","PUP")})
    for team in sorted(TEAMS):
        rows.append({"id":team,"position":"DEF","catalog_team":team,"owner":ownership.get(team),
                     "nfl_status":"NFL_FRANCHISE","claimability":"UNKNOWN",
                     "scout_candidate":team not in ownership,"stash_candidate":False})
    return rows
