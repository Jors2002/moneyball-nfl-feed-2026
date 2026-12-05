"""Read-only decision-support view of the adaptive NFL forecast.

This is not a lineup authorization, availability model, or BRR scoring model.
Keep research vintages unchanged, never pass bye/role-restricted estimates to
the decision view. Verify the core publication receipt and the exact shadow
archive before constructing the view.
"""
from __future__ import annotations
import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import json
import math
from pathlib import Path

from moneyball8_publication import validate_pair
from moneyball8_learning import MODELS, stable_bytes

NAMES = ("_MONEYBALL_FEED_2026.json.gz", "_MONEYBALL8_FORECAST_2026.json.gz",
         "_MONEYBALL8_ROLE_2026.json.gz")


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def time(value):
    d = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if d.tzinfo is None:
        raise ValueError("Timezone required")
    return d.astimezone(timezone.utc)


def check_shadow(forecast, shadow, now):
    if (shadow.get("schemaVersion") != 1 or
            shadow.get("status") != "ARCHIVED_PREGAME_SHADOW" or
            shadow.get("productionAuthorized") is not False):
        raise ValueError("Not an archived, non-authorizing shadow forecast")
    for k in ("season", "asOfWeek", "targetWeek"):
        if shadow.get(k) != forecast.get(k):
            raise ValueError("Shadow cutoff mismatch")
    if shadow.get("referenceVintage") != forecast.get("predictionVintage"):
        raise ValueError("Shadow vintage mismatch")
    if shadow.get("scoring") != {"basis": "nflverse_ppr",
                                 "pass_int_points": forecast["scoring"]["pass_int_points"]}:
        raise ValueError("Scoring mismatch")
    generated = time(shadow["generatedAt"])
    if (generated < time(forecast["generatedAt"]) or
            generated >= time(shadow["earliestKickoff"]) or generated > now):
        raise ValueError("Shadow capture timing invalid")
    if not isinstance(shadow.get("bySleeper"), dict) or set(shadow["bySleeper"]) - set(forecast["bySleeper"]):
        raise ValueError("Unexpected shadow IDs")


def check_player(base, player):
    if (player.get("position") != base["position"] or
            player.get("incumbent") != base["projection"] or
            player.get("decisionAuthorized") is not False or
            player.get("availability") != "UNVERIFIED" or
            not number(player.get("adaptive"))):
        raise ValueError("Shadow player contract mismatch")
    values, weights = player["components"], player["weights"]
    if set(values) != set(MODELS) or set(weights) != set(MODELS):
        raise ValueError("Incomplete model vector")
    if not all(number(v) for v in values.values()) or not all(number(w) and w >= 0 for w in weights.values()):
        raise ValueError("Nonfinite model vector")
    if not math.isclose(sum(weights.values()), 1, abs_tol=1e-8):
        raise ValueError("Weights not normalized")
    if not math.isclose(sum(values[m] * weights[m] for m in MODELS), player["adaptive"], rel_tol=0, abs_tol=0.00011):
        raise ValueError("Weighted prediction mismatch")
    bounds = player.get("interval80")
    if bounds is not None and (not isinstance(bounds, list) or len(bounds) != 2 or
                               not all(number(x) for x in bounds) or not bounds[0] <= player["adaptive"] <= bounds[1]):
        raise ValueError("Invalid interval")


def build_view(forecast, role, shadow, now=None):
    now = now or datetime.now(timezone.utc)
    check_shadow(forecast, shadow, now)
    rows = {}
    for sid, base in forecast["bySleeper"].items():
        context = role["bySleeper"][sid]
        r, sched = context["roleEvaluation"], context["targetWeekSchedule"]
        if sched.get("week") != forecast["targetWeek"]:
            raise ValueError("Schedule week mismatch")
        player = shadow["bySleeper"].get(sid)
        if player is not None:
            check_player(base, player)
        if sched.get("status") == "BYE" or r.get("status") == "TARGET_WEEK_BYE":
            state = "EXCLUDED_BYE"
        elif sched.get("status") != "SCHEDULED":
            state = "SCHEDULE_UNVERIFIED"
        elif r.get("decisionAllowed") is not True:
            state = "ROLE_REVIEW_REQUIRED"
        elif player is None:
            state = "SHADOW_MISSING"
        elif now >= time(shadow["earliestKickoff"]):
            state = "PREGAME_WINDOW_ENDED_RECHECK_LOCKS"
        else:
            state = "CONDITIONAL_REFERENCE_ONLY"
        usable = state == "CONDITIONAL_REFERENCE_ONLY"
        rows[sid] = {"name": base["name"], "position": base["position"],
                     "team": sched.get("team"), "state": state,
                     "roleStatus": r.get("status"), "roleSignals": r.get("signals", []),
                     "causeEvidence": r.get("causeEvidence", []),
                     "incumbentReference": base["projection"] if usable else None,
                     "adaptiveReference": player["adaptive"] if usable else None,
                     "adaptiveInterval80": player.get("interval80") if usable else None,
                     "modelSpread": round(max(player["components"].values()) -
                                          min(player["components"].values()), 4) if usable else None,
                     "availability": "UNVERIFIED", "decisionAuthorized": False}
    from collections import Counter
    return {"schemaVersion": 1, "status": "CONDITIONAL_RESEARCH_VIEW",
            "season": forecast["season"], "asOfWeek": forecast["asOfWeek"],
            "targetWeek": forecast["targetWeek"], "generatedAt": now.isoformat(),
            "referenceVintage": forecast["predictionVintage"],
            "shadowGeneratedAt": shadow["generatedAt"],
            "earliestKickoff": shadow["earliestKickoff"], "scoring": shadow["scoring"],
            "counts": dict(Counter(r["state"] for r in rows.values())),
            "bySleeper": rows, "decisionAuthorized": False,
            "limitations": ["Availability and actual role must be checked independently.",
                            "NFLverse scoring basis, not full private league scoring.",
                            "Model spread is disagreement, not a calibrated interval.",
                            "Never treat a null or a bye as a numeric fantasy estimate.",
                            "After first kickoff, check player-specific locks and use only independently frozen references."]}


def attach_precision(view, shadow, report, shadow_sha):
    """Attach only exact-vintage, non-authorizing display ranges. Fail closed."""
    p=report.get("precisionResearch", {})
    if not isinstance(p,dict) or p.get("schemaVersion")!=1 or p.get("status")!="EXPERIMENTAL_DISPLAY_ONLY" or p.get("decisionAuthorized") is not False:
        return 0
    if (p.get("referenceVintage")!=shadow["referenceVintage"] or p.get("shadowSha256")!=shadow_sha or
            p.get("targetWeek")!=shadow["targetWeek"] or p.get("generatedAt")!=shadow["generatedAt"] or
            p.get("basis")!="RECORDED_GAME_CONDITIONAL_NOT_FULL_BRR"):
        return 0
    candidates=p.get("bySleeper")
    if not isinstance(candidates,dict):
        return 0
    approved={}
    for sid,row in view["bySleeper"].items():
        if row["state"]!="CONDITIONAL_REFERENCE_ONLY" or sid not in candidates:
            continue
        x=candidates[sid]
        if not isinstance(x,dict):
            continue
        method="symmetric" if row["position"]=="QB" else "conditional"
        if (row["position"] not in ("QB","RB","WR","TE") or x.get("position")!=row["position"] or
                x.get("decisionAuthorized") is not False or x.get("method")!=method or
                not number(x.get("points")) or x["points"]!=row["adaptiveReference"] or
                type(x.get("calibrationN")) is not int or x["calibrationN"]<60):
            continue
        a,b=x.get("interval50"),x.get("interval80")
        if not all(isinstance(v,list) and len(v)==2 and all(number(z) for z in v) for v in (a,b)):
            continue
        if not b[0]<=a[0]<=a[1]<=b[1]:
            continue
        approved[sid]={k:x[k] for k in ("position","points","method","interval50","interval80","calibrationN","decisionAuthorized")}
    for sid,x in approved.items():
        view["bySleeper"][sid]["precisionResearch"]=x
    if approved:
        view["precisionResearchStatus"]="EXPERIMENTAL_DISPLAY_ONLY"
    return len(approved)


def archive_receipt(learning, raw):
    """Content-addressed receipt, written before publishing its decision view."""
    sha = digest(raw)
    path = learning / "receipts" / (sha + ".json")
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if path.read_bytes() != raw:
            raise ValueError("Corrupt immutable receipt")
    else:
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(raw)
        tmp.replace(path)
    if path.read_bytes() != raw:
        raise ValueError("Receipt readback mismatch")
    return sha


def preserve_frozen(learning, shadow, raw, current, now):
    """Validate the old issued triplet, not today's live receipt.
    Never advance a week or change scoring using a prior-week archive.
    """
    view = json.loads((learning / "decision_view.json").read_bytes())
    sha = view["coreReceiptSha256"]
    if not isinstance(sha, str) or len(sha) != 64 or any(c not in "0123456789abcdef" for c in sha):
        raise ValueError("Invalid frozen receipt identifier")
    receipt_raw = (learning / "receipts" / (sha + ".json")).read_bytes()
    receipt = json.loads(receipt_raw)
    if digest(receipt_raw) != sha or view["shadowSha256"] != digest(raw):
        raise ValueError("Frozen pair hash mismatch")
    if (shadow.get("schemaVersion") != 1 or view.get("schemaVersion") != 1 or
            shadow.get("status") != "ARCHIVED_PREGAME_SHADOW" or shadow.get("productionAuthorized") is not False or
            view.get("status") != "CONDITIONAL_RESEARCH_VIEW" or view.get("decisionAuthorized") is not False or
            receipt.get("status") not in ("SUCCESS", "PARTIAL") or receipt.get("schemaVersion") != 1):
        raise ValueError("Invalid frozen contract")
    for k in ("season", "targetWeek", "asOfWeek"):
        if not shadow[k] == view[k] == receipt[k] == current[k]:
            raise ValueError("No frozen reference for current week")
    if (not shadow["referenceVintage"] == view["referenceVintage"] == receipt["forecastVintage"] or
            view["scoring"] != shadow["scoring"] or view["shadowGeneratedAt"] != shadow["generatedAt"] or
            view["earliestKickoff"] != shadow["earliestKickoff"] or
            not time(shadow["generatedAt"]) <= time(view["generatedAt"]) < time(shadow["earliestKickoff"]) <= now or
            len(view["bySleeper"]) != receipt["players"]):
        raise ValueError("Frozen reference metadata mismatch")
    print("OMEGA_PREGAME_PRESERVED", view["targetWeek"], sha)
    return view


def run(data_dir):
    receipt_path = data_dir / "_MONEYBALL8_PUBLICATION.json"
    receipt = json.loads(receipt_path.read_text())
    if receipt.get("status") not in ("SUCCESS", "PARTIAL") or set(receipt.get("sha256", {})) != set(NAMES):
        raise ValueError("Invalid receipt")
    for name in NAMES:
        if digest((data_dir / name).read_bytes()) != receipt["sha256"][name]:
            raise ValueError("Receipt hash mismatch")
    source, forecast, role = (json.loads(gzip.decompress((data_dir / name).read_bytes())) for name in NAMES)
    n = validate_pair(source, forecast, role, receipt["producer"])
    if (receipt["forecastVintage"] != forecast["predictionVintage"] or
            receipt["targetWeek"] != forecast["targetWeek"] or receipt["players"] != n):
        raise ValueError("Receipt metadata mismatch")
    learning = data_dir / "learning"
    raw = (learning / "latest_forecast.json").read_bytes()
    shadow = json.loads(raw)
    if (learning / "vintages" / (digest(raw) + ".json")).read_bytes() != raw:
        raise ValueError("Missing exact shadow archive")
    now = datetime.now(timezone.utc)
    if now >= time(shadow["earliestKickoff"]):
        if shadow.get("scoring") != {"basis": "nflverse_ppr", "pass_int_points": forecast["scoring"]["pass_int_points"]}:
            raise ValueError("Frozen scoring differs from current forecast")
        return preserve_frozen(learning, shadow, raw, receipt, now)
    view = build_view(forecast, role, shadow, now)
    view["shadowSha256"] = digest(raw)
    view["coreReceiptSha256"] = archive_receipt(learning, receipt_path.read_bytes())
    try:
        report=json.loads((learning / "latest_report.json").read_text())
        print("PRECISION_DISPLAY_ROWS",attach_precision(view,shadow,report,digest(raw)))
    except (OSError,ValueError,TypeError,KeyError):
        print("PRECISION_DISPLAY_UNAVAILABLE")
    out = learning / "decision_view.json"
    tmp = out.with_suffix(".tmp")
    tmp.write_bytes(stable_bytes(view))
    tmp.replace(out)
    print("OMEGA_LEARNING_VIEW_OK", view["targetWeek"], view["counts"])
    return view


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data-dir", type=Path, required=True)
    run(ap.parse_args().data_dir)
