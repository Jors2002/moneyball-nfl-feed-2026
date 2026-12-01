"""Producer-side gate. No private league data; not an Apps Script receipt verifier."""
from __future__ import annotations
import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import json
import os
from pathlib import Path

def producer_identity(env=None):
    env = os.environ if env is None else env
    keys = ("GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "GITHUB_SHA")
    return {k: env.get(k) for k in keys}

def _load(path):
    with gzip.open(path, "rt", encoding="utf-8") as f:
        return json.load(f)

def validate_pair(source, forecast, role, expected):
    from moneyball8_pipeline import validate_prediction
    from moneyball8_role_pipeline import check_sidecar
    if not all(expected.get(k) for k in ("GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "GITHUB_SHA")):
        raise ValueError("CI producer identity required")
    if forecast.get("producer") != expected or role.get("producer") != expected:
        raise ValueError("MIXED_OR_STALE_PRODUCER")
    if source.get("schemaVersion") != 5 or source.get("season") != 2026:
        raise ValueError("Invalid source season/schema")
    if forecast.get("sourceGeneratedAt") != source.get("generatedAt"):
        raise ValueError("STALE_SOURCE_VINTAGE")
    if role.get("forecastGeneratedAt") != forecast.get("generatedAt"):
        raise ValueError("STALE_ROLE_VINTAGE")
    if role.get("season") != source["season"]:
        raise ValueError("ROLE_SEASON_MISMATCH")
    count = validate_prediction(forecast, source["season"], source["thruWeek"])
    check_sidecar(role, forecast)
    if role.get("quality", {}).get("targetScheduleVerified") is not True:
        raise ValueError("TARGET_SCHEDULE_NOT_VERIFIED")
    return count

def receipt(data_dir, expected, optional):
    data_dir = Path(data_dir)
    names = ("_MONEYBALL_FEED_2026.json.gz", "_MONEYBALL8_FORECAST_2026.json.gz",
             "_MONEYBALL8_ROLE_2026.json.gz")
    source, forecast, role = (_load(data_dir / name) for name in names)
    count = validate_pair(source, forecast, role, expected)
    status = "SUCCESS" if all(optional.get(k) == "success" for k in ("context", "baseline")) else "PARTIAL"
    return {"schemaVersion": 1, "status": status, "producer": expected,
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "sourceGeneratedAt": source["generatedAt"], "season": source["season"],
            "asOfWeek": source["thruWeek"], "targetWeek": forecast["targetWeek"],
            "forecastVintage": forecast["predictionVintage"], "players": count,
            "modules": {"forecast": "success", "role": "success", **optional},
            "sha256": {name: hashlib.sha256((data_dir / name).read_bytes()).hexdigest() for name in names}}

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data-dir", type=Path, required=True)
    args = ap.parse_args()
    value = receipt(args.data_dir, producer_identity(),
                    {"context": os.getenv("MB_CONTEXT_STATUS"), "baseline": os.getenv("MB_BASELINE_STATUS")})
    path = args.data_dir / "_MONEYBALL8_PUBLICATION.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    tmp.replace(path)
    print("MONEYBALL_PUBLICATION_PAIR_OK", value["status"], value["targetWeek"], value["players"])

if __name__ == "__main__":
    main()
