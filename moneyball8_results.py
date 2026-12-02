"""Private Sleeper snapshots. Pure functions; no league identifiers or data in repo.

Closure must be provided by a dated external observation, not inferred from NFL
week rollover. Official matchup totals are preserved even if individual points
are absent. Never equate component reconciliation with validation of all rules.
"""
from __future__ import annotations
from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import json
import math
import os
from pathlib import Path
import tempfile
from moneyball8_league import STARTERS, score_decimal

def _instant(v):
    d = datetime.fromisoformat(v.replace("Z", "+00:00"))
    if d.tzinfo is None:
        raise ValueError("Timezone required")
    return d.astimezone(timezone.utc)

def _decimal(v):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError("Nonfinite/missing points")
    return Decimal(str(v))

def capture_week(league, rosters, matchups, nfl, week, observed_at, closure=None, transactions=None):
    observed = _instant(observed_at)
    if type(week) is not int or not 1 <= week <= 14:
        raise ValueError("Regular fantasy season week required")
    if str(league.get("season")) != str(nfl.get("season")):
        raise ValueError("Season mismatch")
    if [s for s in league.get("roster_positions", []) if s != "BN"] != STARTERS:
        raise ValueError("Invalid lineup contract")
    if len(rosters) != 10 or len(matchups) != 10:
        raise ValueError("Expected ten teams")
    ids = {r["roster_id"] for r in rosters}
    if len(ids) != 10 or {m["roster_id"] for m in matchups} != ids:
        raise ValueError("Roster/matchup identity mismatch")
    if len({m["roster_id"] for m in matchups}) != 10:
        raise ValueError("Duplicate matchup team")
    if closure is not None:
        if (closure.get("week") != week or not closure.get("source") or
            closure.get("status") != "CONFIRMED_FINAL" or
            _instant(closure["observed_at"]) > observed):
            raise ValueError("Closure evidence invalid")
    pairs = defaultdict(list)
    for m in matchups:
        if type(m.get("matchup_id")) is not int:
            raise ValueError("Missing matchup ID")
        starters, players = m.get("starters"), m.get("players")
        if not isinstance(starters, list) or len(starters) != 9 or not isinstance(players, list):
            raise ValueError("Invalid historical lineup")
        filled = [p for p in starters if p not in (None, "0")]
        if len(set(filled)) != len(filled) or not set(filled) <= set(players):
            raise ValueError("Historical starter membership mismatch")
        total = _decimal(m["points"])
        custom = None if m.get("custom_points") is None else _decimal(m["custom_points"])
        supplied = m.get("players_points")
        if supplied is not None and not isinstance(supplied, dict):
            raise ValueError("Invalid individual points map")
        vector = m.get("starters_points")
        if vector is not None and (not isinstance(vector, list) or len(vector) != 9):
            raise ValueError("Invalid starter points vector")
        individual = {}
        for p in players:
            raw = (supplied or {}).get(p)
            individual[p] = None if raw is None else float(_decimal(raw))
        points = []
        discrepancies = []
        for i,p in enumerate(starters):
            raw = vector[i] if vector is not None else individual.get(p)
            value = None if raw is None else _decimal(raw)
            if p in individual and individual[p] is not None and value is not None:
                if abs(_decimal(individual[p]) - value) > Decimal("0.005"):
                    discrepancies.append(p)
            points.append(value)
        complete = all(p is not None for p in points) and not discrepancies
        delta = sum(points, Decimal(0)) - total if complete else None
        pairs[m["matchup_id"]].append({
            "roster_id": m["roster_id"], "api_points": float(total),
            "custom_points": None if custom is None else float(custom),
            "effective_points": float(custom if custom is not None else total),
            "starters": list(starters), "players": list(players),
            "individual_points": individual,
            "starter_points": [None if v is None else float(v) for v in points],
            "starter_sum_delta": None if delta is None else float(delta),
            "individual_disagreements": discrepancies,
            "individual_status": "MATCH" if delta is not None and abs(delta) <= Decimal("0.005")
                else "DISCREPANCY" if delta is not None or discrepancies else "INCOMPLETE",
        })
    if len(pairs) != 5 or any(len(pair) != 2 for pair in pairs.values()):
        raise ValueError("Expected five head-to-head matchups")
    table = []
    for r in rosters:
        s = r["settings"]
        for k in ("wins","losses"):
            if type(s[k]) is not int or s[k] < 0: raise ValueError("Invalid standings")
        ties = s.get("ties", 0)
        if type(ties) is not int or ties < 0: raise ValueError("Invalid ties")
        table.append({"roster_id": r["roster_id"], "wins": s["wins"], "losses": s["losses"], "ties": ties,
            "pf": score_decimal(s,"fpts","fpts_decimal") if all(k in s for k in ("fpts","fpts_decimal")) else None,
            "pa": score_decimal(s,"fpts_against","fpts_against_decimal") if all(k in s for k in ("fpts_against","fpts_against_decimal")) else None,
            "waiver_position": s.get("waiver_position"), "games_counted": s["wins"]+s["losses"]+ties})
    return {"schemaVersion": 1, "season": int(league["season"]), "week": week,
            "observed_at": observed.isoformat(), "nfl_week": nfl.get("week"),
            "closure_status": "FINAL_ASSERTED_BY_CALLER" if closure else "PROVISIONAL",
            "closure_evidence": closure, "matchups": dict(pairs),
            "official_standings": table,
            "standings_coverage": "ALL_AT_REQUESTED_WEEK" if all(r["games_counted"] == week for r in table)
                else "DIFFERENT_OR_MIXED_WEEK",
            "scoring_settings": league.get("scoring_settings"),
            "league_settings": league.get("settings"),
            "transactions": transactions,
            "limitations": ["Caller must verify closure and source authenticity.", "No authenticated waiver locks or private offers."]}

def compare_standings(previous, current):
    """Require consecutive snapshots, closed current result, aligned prior standings."""
    if previous["season"] != current["season"] or previous["week"] + 1 != current["week"]:
        raise ValueError("Consecutive snapshots required")
    if previous["standings_coverage"] != "ALL_AT_REQUESTED_WEEK" or current["closure_status"] != "FINAL_ASSERTED_BY_CALLER":
        return {"status": "INSUFFICIENT_DATA", "differences": None}
    expected = {r["roster_id"]: dict(r) for r in previous["official_standings"]}
    actual = {r["roster_id"]: r for r in current["official_standings"]}
    if set(expected) != set(actual):
        raise ValueError("Roster IDs changed")
    if any(r.get(k) is None for r in list(expected.values())+list(actual.values()) for k in ("pf","pa")):
        return {"status": "INSUFFICIENT_DATA", "differences": None}
    for pair in current["matchups"].values():
        for a,b in (pair, pair[::-1]):
            r = expected[a["roster_id"]]
            x,y = _decimal(a["effective_points"]), _decimal(b["effective_points"])
            r["pf"] = float(_decimal(r["pf"])+x)
            r["pa"] = float(_decimal(r["pa"])+y)
            r["wins" if x > y else "losses" if x < y else "ties"] += 1
    differences = []
    for rid,r in expected.items():
        for k in ("wins","losses","ties","pf","pa"):
            if abs(_decimal(r[k])-_decimal(actual[rid][k])) > Decimal("0.005"):
                differences.append({"roster_id": rid, "field": k, "expected": r[k], "api": actual[rid][k]})
    return {"status": "MATCH" if not differences else "DISCREPANCY", "differences": differences,
            "derived_standings": list(expected.values()), "official_standings": list(actual.values())}

def score_components(settings, components, observed_points=None):
    """Only exact Sleeper-key counts supplied by verified source; no inferred zeros."""
    if not isinstance(settings, dict) or not isinstance(components, dict):
        raise ValueError("Expected scoring objects")
    # An absent or disabled configuration must never reconcile a zero score.
    if not settings or not any(_decimal(v) != 0 for v in settings.values()):
        return {"status":"INCOMPLETE","missing":["ACTIVE_SCORING_SETTINGS"],"calculated":None,"delta":None}
    missing = []
    total = Decimal(0)
    for k, coefficient in settings.items():
        c = _decimal(coefficient)
        if c == 0: continue
        if k not in components or components[k] is None:
            missing.append(k)
        else:
            total += c * _decimal(components[k])
    if missing:
        return {"status":"INCOMPLETE","missing":sorted(missing),"calculated":None,"delta":None}
    delta = total - _decimal(observed_points) if observed_points is not None else None
    return {"status":"CALCULATED_ONLY" if delta is None else "MATCH" if abs(delta)<=Decimal("0.005") else "DISCREPANCY",
            "missing":[],"calculated":float(total),"delta":None if delta is None else float(delta)}

# These are attributable Sleeper metrics, kept separate from the nflverse PPR
# formula. A future nonzero league rule outside this mapping blocks settlement.
OFFENSIVE_RULES = frozenset("""
    pass_yd pass_td pass_int pass_2pt rush_yd rush_td rush_2pt rec rec_yd rec_td
    rec_2pt fum fum_lost fum_rec_td st_td st_ff st_fum_rec
""".split())
KICKING_RULES = frozenset("""
    fgm_0_19 fgm_20_29 fgm_30_39 fgm_40_49 fgm_50_59 fgm_60p fgmiss xpm xpmiss
""".split())
DEFENSIVE_RULES = frozenset("""
    sack int fum_rec safe blk_kick ff def_td def_st_td def_st_ff def_st_fum_rec
""".split())
POINTS_ALLOWED = (
    ('pts_allow_0', 0, 0), ('pts_allow_1_6', 1, 6),
    ('pts_allow_7_13', 7, 13), ('pts_allow_14_20', 14, 20),
    ('pts_allow_21_27', 21, 27), ('pts_allow_28_34', 28, 34),
    ('pts_allow_35p', 35, None),
)


def reconcile_position(scoring, position, stats, observed=None):
    """Explain the observed BRR score without filling omitted source counts.

    The points-allowed thresholds are mutually exclusive and derivable from
    verified DST points allowed. Final opponent scoreboard points are not the
    same statistic. Do not use generic fantasy totals as either input.
    """
    if position not in ('QB', 'RB', 'WR', 'TE', 'K', 'DEF'):
        raise ValueError('Unsupported position for BRR scoring')
    if not isinstance(scoring, dict) or not isinstance(stats, dict):
        raise ValueError('Scoring and stats must be objects')
    bands = {key for key, _, _ in POINTS_ALLOWED}
    supported = OFFENSIVE_RULES | KICKING_RULES | DEFENSIVE_RULES | bands
    active = {key: value for key, value in scoring.items() if _decimal(value) != 0}
    required = DEFENSIVE_RULES | bands if position == 'DEF' else OFFENSIVE_RULES
    if position == 'K':
        required |= KICKING_RULES
    relevant = {key: value for key, value in active.items() if key in required}
    components = {key: stats[key] for key in relevant if stats.get(key) is not None}
    issues = []
    if position == 'DEF' and stats.get('pts_allow') is not None:
        points = _decimal(stats['pts_allow'])
        if points < 0 or points != points.to_integral_value():
            raise ValueError('Invalid DST points allowed')
        for key, lo, hi in POINTS_ALLOWED:
            if key not in relevant:
                continue
            count = int(points >= lo and (hi is None or points <= hi))
            if key in components and _decimal(components[key]) != count:
                issues.append('POINTS_ALLOWED_CONFLICT:' + key)
            else:
                components[key] = count
    contributions = {
        key: float(_decimal(count) * _decimal(relevant[key]))
        for key, count in sorted(components.items())
    }
    subtotal = sum((_decimal(points) for points in contributions.values()), Decimal(0))
    result = score_components(relevant, components, observed)
    unsupported = sorted(set(active) - supported)
    if unsupported or issues:
        result.update(status='INCOMPLETE', calculated=None, delta=None)
    return {**result, 'position':position, 'observed':observed,
            'known_contributions':contributions, 'known_subtotal':float(subtotal),
            'unexplained_balance':float(_decimal(observed) - subtotal) if observed is not None else None,
            'unsupported_rules':unsupported, 'source_conflicts':issues}


def save_private_snapshot(folder, snapshot):
    folder = Path(folder).resolve()
    repo = Path(__file__).resolve().parent
    if folder == repo or repo in folder.parents:
        raise ValueError("Private results cannot be stored in public repository")
    folder.mkdir(parents=True, exist_ok=True)
    payload = (json.dumps(snapshot, sort_keys=True, ensure_ascii=False, allow_nan=False)+"\n").encode()
    digest = hashlib.sha256(payload).hexdigest()
    path = folder / f"week_{snapshot['season']}_{snapshot['week']:02d}_{digest}.json"
    if path.exists():
        if path.read_bytes() != payload: raise ValueError("Snapshot hash collision/corruption")
        return path
    fd,name = tempfile.mkstemp(dir=folder)
    try:
        with os.fdopen(fd,"wb") as f:
            f.write(payload)
        try:
            os.link(name,path)  # Atomic create, never overwrite a correction vintage.
        except FileExistsError:
            if path.read_bytes()!=payload: raise ValueError("Snapshot hash collision/corruption")
    finally:
        os.unlink(name)
    return path
