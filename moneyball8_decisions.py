"""Exact legal-lineup and marginal roster scenarios; never executes Sleeper moves.

All projections must already use the same league scoring and target week.
``available=True`` is a caller assertion, NOT a medical clearance. Unknown
availability/projection makes the result incomplete rather than a numeric zero.
Private roster IDs are inputs only: this module does not persist or publish them.
"""
from __future__ import annotations

import math

SLOTS = ("QB", "RB1", "RB2", "WR1", "WR2", "TE", "WRRB_FLEX", "K", "DEF")
ELIGIBLE = ({"QB"}, {"RB"}, {"RB"}, {"WR"}, {"WR"}, {"TE"}, {"RB", "WR"}, {"K"}, {"DEF"})


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _ids(values, name):
    values = [str(v) for v in values]
    if len(values) != len(set(values)) or any(not v for v in values):
        raise ValueError(f"Duplicate/empty ID in {name}")
    return values


def _optimize(players, locked_slots=None, slots=SLOTS, eligible_positions=ELIGIBLE, locked_bench_ids=()):
    """Maximize expected points in nine legal slots via exact bitmask DP.

    Player schema: id, positions (list), projection, available (bool), bye
    (bool, default False), reserve (bool, default False). DEF also accepts DST.
    locked_slots maps exact slot names to player IDs and cannot be reassigned.
    Deterministic ties use sorted player IDs. Missing candidates are reported
    even if the remaining known candidates fill every slot. In that case total
    is None; known_candidate_total is inspection-only, conditional on excluding
    unknown candidates, and must not be consumed as the global optimum.
    """
    SLOTS, ELIGIBLE = slots, eligible_positions
    locked_slots = {k: str(v) for k, v in (locked_slots or {}).items()}
    if set(locked_slots) - set(SLOTS):
        raise ValueError("Unknown locked slot")
    _ids(locked_slots.values(), "locked slots")
    locked_bench = set(_ids(locked_bench_ids, "locked bench"))
    if locked_bench.intersection(locked_slots.values()):
        raise ValueError("Player cannot be locked on bench and starting")
    records, missing, excluded = {}, [], []
    for raw in players:
        p = dict(raw)
        sid = str(p.get("id", ""))
        if not sid or sid in records:
            raise ValueError("Duplicate/empty player ID")
        pos = p.get("positions")
        if not isinstance(pos, (list, tuple, set)) or not pos:
            raise ValueError(f"Invalid positions for {sid}")
        p["positions"] = {"DEF" if q == "DST" else q for q in pos}
        for flag in ("bye", "reserve"):
            if flag in p and not isinstance(p[flag], bool):
                raise ValueError(f"{flag} requires a boolean")
        if p.get("available") is not None and type(p.get("available")) is not bool:
            raise ValueError("available requires bool or None")
        records[sid] = p
    if not locked_bench <= set(records):
        raise ValueError("Locked bench player absent from roster")
    for sid, p in records.items():
        if sid in locked_bench or p.get("bye") or p.get("reserve") or p.get("available") is False:
            excluded.append(sid)
        elif p.get('roleDecisionAllowed') is False:
            missing.append({'id':sid,'reason':'ROLE_REVIEW_REQUIRED'})
        elif p.get("available") is not True or not _number(p.get("projection")):
            missing.append({"id": sid, "reason": "AVAILABILITY_UNKNOWN" if p.get("available") is not True else "PROJECTION_MISSING"})
    usable = {sid: p for sid, p in records.items() if sid not in excluded and not any(x["id"] == sid for x in missing)}
    initial_mask, initial_score, initial_assignment = 0, 0.0, {}
    for slot, sid in locked_slots.items():
        if sid not in records:
            raise ValueError("Locked player absent from roster")
        i = SLOTS.index(slot)
        if not records[sid]["positions"] & ELIGIBLE[i]:
            raise ValueError("Illegal locked position")
        if sid not in usable:
            return {"status": "INSUFFICIENT_DATA", "assignment": {}, "total": None,
                    "missing": missing + [{"id": sid, "reason": "LOCKED_PLAYER_UNUSABLE"}],
                    "missing_slots": list(SLOTS), "excluded": excluded}
        initial_mask |= 1 << i
        initial_score += usable[sid]["projection"]
        initial_assignment[slot] = sid
    dp = {initial_mask: (initial_score, initial_assignment)}
    for sid in sorted(usable):
        if sid in locked_slots.values():
            continue
        p = usable[sid]
        # Snapshot is essential: one player can fill at most one slot.
        for mask, (score, assignment) in list(dp.items()):
            for i, eligible in enumerate(ELIGIBLE):
                if mask & (1 << i) or not p["positions"] & eligible:
                    continue
                next_mask, next_score = mask | (1 << i), score + p["projection"]
                if next_mask not in dp or next_score > dp[next_mask][0]:
                    dp[next_mask] = (next_score, {**assignment, SLOTS[i]: sid})
    complete = (1 << len(SLOTS)) - 1
    best_mask = complete if complete in dp else max(dp, key=lambda m: (m.bit_count(), dp[m][0]))
    score, assignment = dp[best_mask]
    return {"status": "OK" if best_mask == complete and not missing else "INSUFFICIENT_DATA",
            "assignment": assignment, "total": round(score, 6) if best_mask == complete and not missing else None,
            "known_candidate_total": round(score, 6) if best_mask == complete else None,
            "missing": missing, "missing_slots": [s for s in SLOTS if s not in assignment],
            "excluded": excluded,
            "interpretation": "Expected-points optimum conditional on supplied scoring, week, availability and locks; no win probability."}


def optimize_lineup(players, locked_slots=None, locked_bench_ids=()):
    """Optimize all nine legal starting slots, requiring K and DEF projections."""
    result = _optimize(players, locked_slots, locked_bench_ids=locked_bench_ids)
    return {**result, "scope": "NINE_STARTERS", "slots_count": 9}


def optimize_offense_conditional(players, locked_slots=None, locked_bench_ids=()):
    """Seven offensive slots ONLY; cannot certify a complete fantasy lineup.

    K/DEF scores are explicitly excluded. An offensive-only transaction leaves
    their projected scores unchanged, so their terms cancel in a point delta
    IF their ownership, lineup choices and availability truly remain identical.
    Supplied availability assertions remain assumptions, not medical evidence.
    """
    result = _optimize(players, locked_slots, SLOTS[:7], ELIGIBLE[:7], locked_bench_ids)
    return {**result, "scope": "SEVEN_OFFENSIVE_STARTERS_ONLY", "slots_count": 7,
            "complete_fantasy_lineup_verified": False,
            "excluded_slots": ["K", "DEF"],
            "interpretation": "Conditional seven-slot offensive scenario; K/DEF unscored and full-lineup legality unverified. Availability, health and schedule require separate verification."}


def evaluate_transaction(roster_ids, add_ids, drop_ids, players_by_week, horizons, capacity=14, locked_by_week=None, locked_bench_by_week=None):
    """Compare complete lineups before/after an explicit add/drop across weeks.

    ``players_by_week`` maps int weeks to candidate lists using optimize schema.
    Availability/IR eligibility, actual waiver entitlement and deadlines must be
    verified externally; public roster absence does not prove a legal claim.
    Horizons map labels to explicit week lists; never silently average missing.
    """
    roster, adds, drops = (_ids(v, k) for v, k in ((roster_ids, "roster"), (add_ids, "adds"), (drop_ids, "drops")))
    if set(drops) - set(roster) or set(adds) & set(roster) or set(adds) & set(drops):
        raise ValueError("Invalid add/drop ownership")
    after = [sid for sid in roster if sid not in drops] + adds
    if len(after) > capacity:
        raise ValueError("Roster over capacity: specify an explicit cut")
    results = {}
    weeks = sorted({w for ws in horizons.values() for w in ws})
    if not weeks or any(type(w) is not int or not 1 <= w <= 18 for w in weeks):
        raise ValueError("Explicit valid weeks required")
    for week in weeks:
        rows = players_by_week.get(week, [])
        lookup = {str(p["id"]): p for p in rows}
        if len(lookup) != len(rows):
            raise ValueError("Duplicate player in weekly pool")
        missing_ids = sorted((set(roster) | set(after)) - set(lookup))
        locks = (locked_by_week or {}).get(week)
        bench_locks = (locked_bench_by_week or {}).get(week, ())
        before = optimize_lineup([lookup[sid] for sid in roster if sid in lookup], locks, bench_locks)
        post = optimize_lineup([lookup[sid] for sid in after if sid in lookup], locks, bench_locks)
        valid = not missing_ids and before["status"] == post["status"] == "OK"
        results[week] = {"status": "OK" if valid else "INSUFFICIENT_DATA", "before": before, "after": post,
                         "missing_ids": missing_ids,
                         "delta": round(post["total"] - before["total"], 6) if valid else None}
    aggregate = {}
    for label, ws in horizons.items():
        if not ws or len(ws) != len(set(ws)):
            raise ValueError("Empty/duplicate horizon weeks")
        good = all(results[w]["delta"] is not None for w in ws)
        aggregate[label] = {"weeks": list(ws), "status": "OK" if good else "INSUFFICIENT_DATA",
                            "total_delta": round(sum(results[w]["delta"] for w in ws), 6) if good else None,
                            "mean_delta": round(sum(results[w]["delta"] for w in ws) / len(ws), 6) if good else None}
    return {"status": "OK" if all(r["status"] == "OK" for r in results.values()) else "INSUFFICIENT_DATA",
            "weeks": results, "horizons": aggregate,
            "transaction_verified": False, "championship_probability_delta": None,
            "limitations": ["No waiver entitlement, transaction deadline or IR eligibility verified.",
                            "Missing projections/availability prevent marginal-value claims.",
                            "Expected-points changes are not championship probability changes."]}


def evaluate_trade(roster_a, roster_b, give_a, give_b, players_by_week, horizons, cuts_a=(), cuts_b=(), capacity=14):
    """Bilateral marginal lineups with verified ownership in supplied snapshot."""
    a, b, ga, gb, ca, cb = (_ids(v, name) for v, name in ((roster_a, "A"), (roster_b, "B"), (give_a, "give A"), (give_b, "give B"), (cuts_a, "cuts A"), (cuts_b, "cuts B")))
    if set(a) & set(b) or set(ga) - set(a) or set(gb) - set(b) or set(ga) & set(ca) or set(gb) & set(cb):
        raise ValueError("Trade ownership conflict")
    if not ga or not gb:
        raise ValueError("Both trade sides must be explicit")
    ours = evaluate_transaction(a, gb, ga + ca, players_by_week, horizons, capacity)
    theirs = evaluate_transaction(b, ga, gb + cb, players_by_week, horizons, capacity)
    return {"status": "OK" if ours["status"] == theirs["status"] == "OK" else "INSUFFICIENT_DATA",
            "a": ours, "b": theirs, "executed": False,
            "recommendation": "SCENARIO_ONLY" if ours["status"] == theirs["status"] == "OK" else "DATOS_INSUFICIENTES",
            "championship_probability_delta": None}


def compare_lineup_scenarios(players, scenarios, locked_slots=None, locked_bench_ids=()):
    """Enumerate every distinct legal nine-player selection, then score each
    fixed lineup under the SAME named scenarios. No scenario probabilities.

    Central comes from the existing projection. Other scenarios are explicit
    mappings from player ID to finite points (including an explicit zero for
    an absence, if modeling a fixed lineup with no late swap). Missing values
    remain unknown; neither a central optimum nor a robust winner is certified
    when relevant candidates or scenario scores are missing. Caller must
    verify scoring, availability, locks and evidence for all supplied inputs.
    """
    if not isinstance(scenarios, dict) or not {"conservative", "favorable"} <= set(scenarios) or "central" in scenarios:
        raise ValueError("Explicit conservative and favorable scenarios required; central uses projection")
    if any(not isinstance(k, str) or not k or not isinstance(v, dict) for k, v in scenarios.items()):
        raise ValueError("Invalid scenario mapping")
    players = list(players)
    if len(players) > 15:
        raise ValueError("Expected BRR roster of at most 15 including IR")
    baseline = optimize_lineup(players, locked_slots, locked_bench_ids)
    records = {str(p["id"]): p for p in players}
    unknown_ids = {m["id"] for m in baseline["missing"]}
    excluded = set(baseline["excluded"])
    eligible = {}
    for slot, positions in zip(SLOTS, ELIGIBLE):
        eligible[slot] = sorted(sid for sid, p in records.items()
            if sid not in unknown_ids and sid not in excluded and
            {("DEF" if x == "DST" else x) for x in p["positions"]} & positions)
    locks = {k: str(v) for k,v in (locked_slots or {}).items()}
    # Most constrained slots first. Deduplicate RB1/RB2, WR1/WR2 and FLEX
    # permutations by selection; exact locked positions remain immutable.
    order = sorted(SLOTS, key=lambda s: (s not in locks, len(eligible[s]), SLOTS.index(s)))
    selected = {}
    def visit(i, assignment, used):
        if i == len(order):
            key = tuple(sorted(used))
            if key not in selected:
                selected[key] = {s: assignment[s] for s in SLOTS}
            return
        slot = order[i]
        choices = [locks[slot]] if slot in locks else eligible[slot]
        for sid in choices:
            if sid in used or sid not in eligible[slot] or (slot not in locks and sid in locks.values()):
                continue
            visit(i+1, {**assignment, slot: sid}, used | {sid})
    visit(0, {}, set())
    relevant = set().union(*(set(k) for k in selected)) if selected else set()
    missing_scores = []
    for name, values in scenarios.items():
        if set(values) - set(records):
            raise ValueError("Scenario contains player outside roster")
        for sid in sorted(relevant):
            if not _number(values.get(sid)):
                missing_scores.append({"scenario": name, "id": sid})
    rows = []
    for ids, assignment in sorted(selected.items()):
        totals = {"central": round(sum(records[sid]["projection"] for sid in ids), 6)}
        for name, values in scenarios.items():
            totals[name] = round(sum(values[sid] for sid in ids), 6) if all(_number(values.get(sid)) for sid in ids) else None
        rows.append({"ids": list(ids), "assignment": assignment, "totals": totals})
    names = ["central", *scenarios]
    complete = baseline["status"] == "OK" and bool(rows) and not missing_scores
    # When coverage is incomplete, named winners are explicitly conditional
    # on the subset of scoreable candidates. Never authorize them.
    best = {}
    for name in names:
        available = [r for r in rows if r["totals"][name] is not None]
        best[name] = max(available, key=lambda r: r["totals"][name]) if available else None
    if complete and abs(best["central"]["totals"]["central"] - baseline["total"]) > 1e-5:
        raise AssertionError("Exhaustive lineup enumeration disagrees with exact optimizer")
    for r in rows:
        vals = r["totals"]
        r["worst_case"] = min(vals.values()) if all(v is not None for v in vals.values()) else None
        r["max_regret"] = (round(max(best[n]["totals"][n]-vals[n] for n in names), 6)
            if complete else None)
    maximin = max(rows, key=lambda r: (r["worst_case"], r["totals"]["central"])) if complete else None
    minimax_regret = min(rows, key=lambda r: (r["max_regret"], -r["totals"]["central"])) if complete else None
    considered = sorted(relevant)
    # Some eligible players cannot fit any complete legal nine-slot lineup;
    # surface that separately, rather than silently losing them.
    no_complete_lineup = sorted(set(records) - excluded - unknown_ids - relevant)
    return {"status": "OK" if complete else "INSUFFICIENT_DATA",
            "lineup_count": len(rows), "lineups": rows, "best_by_scenario": best,
            "maximin": maximin, "minimax_regret": minimax_regret,
            "conditional_candidates_only": not complete,
            "coverage": {"considered": considered, "excluded": sorted(excluded),
                         "unknown_candidates": baseline["missing"], "missing_scenario_scores": missing_scores,
                         "cannot_fit_complete_lineup": no_complete_lineup},
            "authorization": False, "championship_probability": None,
            "interpretation": "Fixed-lineup scenarios; maximin and minimax regret are sensitivity criteria, not probabilities or medical clearance. Recheck exact slots and late swaps before kickoff."}


def compare_live_matchup(players, current, scenarios, *, own_observed, rival_observed,
                         rival_remaining, locked_remaining, locked_slots=None,
                         locked_bench_ids=()):
    """Compare legal lineups against the same rival and joint scenarios.

    Player projections and scenario entries represent points remaining.
    A started player's archived pregame forecast must not be used as their
    remaining score. Callers supply an explicit remainder per locked player
    (e.g. zero after a final) and include their observed points in the base.
    """
    players = [dict(player) for player in players]
    names = {"central", *scenarios}
    locks = {slot: str(pid) for slot, pid in (locked_slots or {}).items()}
    if not all(_number(x) for x in (own_observed, rival_observed)):
        raise ValueError("Both observed matchup scores are required")
    if set(rival_remaining) != names or not all(_number(x) for x in rival_remaining.values()):
        raise ValueError("Rival remainder is required for each joint scenario")
    if set(locked_remaining) != names or any(
        set(points) != set(locks.values()) or not all(_number(x) for x in points.values())
        for points in locked_remaining.values()
    ):
        raise ValueError("Each locked starter needs an explicit live remainder")
    if set(current) != set(SLOTS):
        raise ValueError("Current lineup must name all nine slots")
    if any(str(current[slot]) != pid for slot, pid in locks.items()):
        raise ValueError("Current lineup disagrees with verified locks")
    records = {str(player["id"]): player for player in players}
    occupied = [str(pid) for pid in current.values() if pid not in (None, "0")]
    if len(occupied) != len(set(occupied)) or set(occupied) - records.keys():
        raise ValueError("Current lineup has inconsistent player identities")
    for slot, allowed in zip(SLOTS, ELIGIBLE):
        pid = current[slot]
        if pid not in (None, "0") and not {
            "DEF" if p == "DST" else p for p in records[str(pid)]["positions"]
        } & allowed:
            raise ValueError("Current lineup has an illegal slot")

    for pid, value in locked_remaining["central"].items():
        if pid not in records:
            raise ValueError("Locked starter missing from roster")
        records[pid].update(projection=value, available=True, bye=False, reserve=False,
                            roleDecisionAllowed=True)
    scored_scenarios = {
        name: {**values, **locked_remaining[name]} for name, values in scenarios.items()
    }
    comparison = compare_lineup_scenarios(players, scored_scenarios, locks, locked_bench_ids)
    def margins(totals):
        return {
            name: round(own_observed + score - rival_observed - rival_remaining[name], 6)
            if score is not None else None for name, score in totals.items()
        }
    by_id = {str(p["id"]): p.get("projection") for p in players}
    current_row = next((row for row in comparison["lineups"] if set(row["ids"]) == set(occupied)), None)
    current_totals = current_row and current_row["totals"]
    for row in comparison["lineups"]:
        row["margins"] = margins(row["totals"])
        row["worst_margin"] = (min(row["margins"].values())
                               if None not in row["margins"].values() else None)
        row["central_gain"] = (round(row["totals"]["central"] - current_totals["central"], 6)
                               if current_totals else None)
    robust_margin = None
    if comparison["status"] == "OK":
        robust_margin = max(comparison["lineups"], key=lambda row: (
            row["worst_margin"], row["totals"]["central"]))
    return {
        **comparison, "observed": {"own": own_observed, "rival": rival_observed},
        "rival_remaining": dict(rival_remaining), "current": dict(current),
        "current_margins": margins(current_totals) if current_totals else None,
        "current_references": {slot: by_id.get(str(pid)) for slot, pid in current.items()},
        "maximin_margin": robust_margin, "win_probability": None,
        "decision_basis": "JOINT_SCENARIOS_WITHOUT_WEIGHTS",
        "counterargument": "La alineación de mayor referencia puede quedar abajo en el escenario adverso.",
        "invalidate_on": ["nuevo inactivo o restricción", "cambio del rival o del marcador",
                          "cambio de roster, kickoff o bloqueo"],
    }
