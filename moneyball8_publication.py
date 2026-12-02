"""Producer-side gate. No private league data; not an Apps Script receipt verifier."""
from __future__ import annotations
import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import json
import os
from pathlib import Path
import subprocess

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

def push_current_candidate(producer_sha, git=None):
    """Publish only a direct child of the producer checkout on main.

    Resolve remote main at the last possible moment. A normal fast-forward
    push is still the atomic guard against another writer after that read.
    """
    def default_git(*args, check=True):
        return subprocess.run(["git", *args], text=True, capture_output=True, check=check)
    git = git or default_git
    branch = "refs/heads/main"
    if git("rev-parse", "HEAD^").stdout.strip() != producer_sha:
        raise ValueError("PUBLISH_PARENT_MISMATCH")
    candidate = git("rev-parse", "HEAD").stdout.strip()

    def remote_head():
        output = git("ls-remote", "--exit-code", "origin", branch).stdout.split()
        if len(output) != 2 or output[1] != branch:
            raise ValueError("PUBLISH_REMOTE_MAIN_UNVERIFIED")
        return output[0]

    remote = remote_head()
    if remote == candidate:
        return "ALREADY_PUBLISHED"
    if remote != producer_sha:
        return "SUPERSEDED"
    result = git("push", "origin", "HEAD:" + branch, check=False)
    if result.returncode == 0:
        return "PUBLISHED"
    # A moved base is safe to discard. Authentication/network failure while
    # main is unchanged remains an error that CI can diagnose.
    remote = remote_head()
    if remote == candidate:
        return "ALREADY_PUBLISHED"
    if remote != producer_sha:
        return "SUPERSEDED"
    raise RuntimeError("PUBLISH_PUSH_FAILED: " + result.stderr.strip())


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--data-dir", type=Path)
    mode.add_argument("--publish-ci", action="store_true")
    args = ap.parse_args()
    if args.publish_ci:
        if os.getenv("GITHUB_REF") != "refs/heads/main" or not os.getenv("GITHUB_SHA"):
            ap.error("Publication requires a GitHub Actions main checkout")
        state = push_current_candidate(os.environ["GITHUB_SHA"])
        if os.getenv("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                output.write(f"state={state}\n")
        print("MONEYBALL_PUBLICATION_WRITE", state)
        return
    value = receipt(args.data_dir, producer_identity(),
                    {"context": os.getenv("MB_CONTEXT_STATUS"), "baseline": os.getenv("MB_BASELINE_STATUS")})
    path = args.data_dir / "_MONEYBALL8_PUBLICATION.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    tmp.replace(path)
    print("MONEYBALL_PUBLICATION_PAIR_OK", value["status"], value["targetWeek"], value["players"])

if __name__ == "__main__":
    main()
