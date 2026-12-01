"""Isolated research: chronological interval comparison. No production writes."""
import argparse
import json
import math
from collections import defaultdict
from pathlib import Path
from statistics import median

LEVELS = (40, 50, 60, 65, 70, 75, 80, 85, 90, 95)
METHODS = ('symmetric', 'signed', 'conditional')
POSITIONS = ('QB', 'RB', 'WR', 'TE', 'K', 'DEF')


def quantile(values, q):
    v = sorted(values)
    k = (len(v) - 1) * q
    i = math.floor(k)
    return v[i] + (v[min(i + 1, len(v) - 1)] - v[i]) * (k - i)


def bounds(p, residuals, level, method):
    c = level / 100
    if method == 'symmetric':
        e = sorted(map(abs, residuals))
        radius = e[min(len(e), math.ceil((len(e) + 1) * c)) - 1]
        return p - radius, p + radius
    a = (1 - c) / 2
    return p + quantile(residuals, a), p + quantile(residuals, 1 - a)


def interval_score(y, lo, hi, level):
    return hi - lo + 2 / (1 - level / 100) * max(lo - y, y - hi, 0)


def replay(rows, min_cases=60, lookback=8):
    if min_cases < 2 or lookback < 1:
        raise ValueError('Invalid calibration policy')
    batches, seen, prior, out = defaultdict(list), set(), defaultdict(list), []
    for r in rows:
        key = (r['season'], r['week'], r['player_id'])
        if key in seen or r['position'] not in POSITIONS:
            raise ValueError('Duplicate player-week or invalid position')
        if not 1 <= r['week'] <= 18 or not 0 <= r['feature_through_week'] < r['week']:
            raise ValueError('Feature leakage or invalid week')
        if not all(isinstance(r[k], (int, float)) and not isinstance(r[k], bool) and math.isfinite(r[k]) for k in ('actual', 'adaptive_ensemble')):
            raise ValueError('Missing/nonfinite outcome or forecast')
        seen.add(key)
        batches[key[:2]].append(r)
    for week, batch in sorted(batches.items()):
        for r in batch:
            pos, p = r['position'], r['adaptive_ensemble']
            past = prior[pos]
            keys = sorted({(x['season'], x['week']) for x in past})[-lookback:]
            hist = [x for x in past if (x['season'], x['week']) in keys]
            if len(hist) < min_cases:
                continue
            cut = median(x['adaptive_ensemble'] for x in hist)
            bucket = [x for x in hist if (x['adaptive_ensemble'] >= cut) == (p >= cut)]
            fallback = len(bucket) < min_cases
            for method in METHODS:
                source = bucket if method == 'conditional' and not fallback else hist
                residuals = [x['actual'] - x['adaptive_ensemble'] for x in source]
                intervals = {level: bounds(p, residuals, level, method) for level in LEVELS}
                center = p if method == 'symmetric' else p + median(residuals)
                out.append(dict(r, method=method, intervals=intervals, median=center,
                                calibration_n=len(source), fallback=method == 'conditional' and fallback))
        # Entire week is frozen before ANY of its actuals enter calibration.
        for r in batch:
            prior[r['position']].append(r)
    return out


def summarize(predictions):
    groups = defaultdict(list)
    for r in predictions:
        groups[(r['season'], r['position'], r['method'])].append(r)
    result = []
    for (season, pos, method), rows in sorted(groups.items()):
        n = len(rows)
        average = lambda xs: sum(xs) / n
        levels = {}
        for level in LEVELS:
            triples = [(r['actual'], *r['intervals'][level]) for r in rows]
            levels[str(level)] = {'coverage': average([lo <= y <= hi for y, lo, hi in triples]),
                                  'mean_width': average([hi - lo for y, lo, hi in triples]),
                                  'score': average([interval_score(y, lo, hi, level) for y, lo, hi in triples]),
                                  'below': average([y < lo for y, lo, hi in triples]),
                                  'above': average([y > hi for y, lo, hi in triples])}
        wis = average([(0.5 * abs(r['actual'] - r['median']) + sum(
            (1 - level / 100) / 2 * interval_score(r['actual'], *r['intervals'][level], level)
            for level in LEVELS)) / (len(LEVELS) + 0.5) for r in rows])
        result.append({'season': season, 'position': pos, 'method': method, 'n': n,
                       'fallback_n': sum(r['fallback'] for r in rows), 'wis': wis, 'levels': levels})
    return result


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--history', action='append', type=Path, required=True)
    ap.add_argument('--pass-int-points', type=float, required=True)
    ap.add_argument('--season', type=int, required=True)
    ap.add_argument('--through', type=int, required=True)
    ap.add_argument('--output', type=Path, required=True)
    a = ap.parse_args()
    if not 1 <= a.through <= 18:
        ap.error('Invalid through week')
    from moneyball8_forecast import load_history, adjust_scoring
    from moneyball8_efficiency import efficiency_features, paired_walk_forward
    from moneyball8_learning import replay as current_replay
    history = adjust_scoring(load_history(a.history), a.pass_int_points)
    history = history[(history.season < a.season) | ((history.season == a.season) & (history.week <= a.through))]
    rows = current_replay(paired_walk_forward(efficiency_features(history))).to_dict('records')
    result = {'status': 'RETROSPECTIVE_RESEARCH_ONLY', 'productionAuthorized': False,
              'basis': 'RECORDED_NFL_GAMES_ADJUSTED_PASS_INT_NOT_FULL_BRR',
              'policy': {'lookback': 8, 'min_cases': 60, 'levels': LEVELS},
              'summary': summarize(replay(rows)),
              'limitations': ['Revised history, not point-in-time archival evidence',
                              'No availability, role, matchup or K/DEF candidate validated',
                              'No model promotion or championship probabilities']}
    a.output.write_text(json.dumps(result, indent=2, allow_nan=False), encoding='utf-8')


if __name__ == '__main__':
    main()
