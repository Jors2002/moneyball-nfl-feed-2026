"""Read a private BRR scenario bundle and write a source-bound replay."""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path

from moneyball8_decisions import compare_live_matchup
from moneyball8_league import simulate_brr_playoffs, write_private_report
from moneyball8_market_benchmark import grade_market
from moneyball8_results import reconcile_position
from moneyball_live_events import digest


def replay(bundle):
    """The bundle contains explicit input scores. It never fetches or executes moves."""
    mode = bundle['mode']
    data = bundle['input']
    if mode == 'matchup':
        report = compare_live_matchup(**data)
    elif mode == 'playoffs':
        schedules = {int(w): matches for w,matches in data['regular_schedule'].items()}
        scenarios = {name:{int(w):{int(team):points for team,points in scores.items()}
                           for w,scores in weeks.items()} for name,weeks in data['scenarios'].items()}
        report = simulate_brr_playoffs(data['league'],data['rosters'],data['bracket'],data['nfl'],
                                      schedules,scenarios)
    elif mode == 'scoring':
        report = {'rows':[{'key':row['key'],**reconcile_position(data['scoring'],
            row['position'],row['stats'],row.get('observed'))} for row in data['rows']]}
    elif mode == 'market':
        report = grade_market(**data)
    else:
        raise ValueError('Unsupported replay mode')
    return {'schemaVersion':1,'mode':mode,'input_sha256':digest(bundle),
            'source_refs':bundle.get('source_refs',{}),'report':report,
            'executed_at':datetime.now(timezone.utc).isoformat(),'authorization':False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bundle',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    args = parser.parse_args()
    bundle = json.loads(args.bundle.read_text())
    report = replay(bundle)
    write_private_report(args.output,report)
    if json.loads(args.output.read_text()) != json.loads(json.dumps(report,allow_nan=False)):
        raise ValueError('Replay readback mismatch')
    print(f'MB REPLAY | {report["mode"]} | {report["input_sha256"]} | {args.output}')


if __name__ == '__main__':
    main()
