"""Isolated research: chronological interval comparison. No production writes."""
import argparse
import json
import math
import random
from collections import defaultdict
from pathlib import Path
from statistics import median

LEVELS = (40, 50, 60, 65, 70, 75, 80, 85, 90, 95)
METHODS = ('symmetric', 'signed', 'conditional', 'personal', 'role_personal', 'snap_group', 'snap_local')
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


def observed_role(position, prior):
    """Lagged box-score opportunity proxy, not verified snap/route or medical status."""
    fields = {'QB': ('attempts', 'carries'), 'RB': ('carries', 'targets'),
              'WR': ('targets',), 'TE': ('targets',)}.get(position)
    if not fields or len(prior) < 3:
        return None
    values = []
    for r in prior[-4:]:
        v = [r.get(f) for f in fields]
        if any(not isinstance(x, (int, float)) or not math.isfinite(x) or x < 0 for x in v):
            return None
        values.append(sum(v))
    return (max(values) - min(values)) / (1 + sum(values) / len(values))


def role_rows(history):
    """Build pregame role features and next-row contexts from prior observed games."""
    roles, latest = {}, {}
    for (player, season), g in history.groupby(['player_id', 'season'], sort=False):
        prior = []
        for r in g.sort_values('week').to_dict('records'):
            roles[(player, season, r['week'])] = observed_role(r['position'], prior)
            prior.append(r)
        latest[(player, season)] = observed_role(prior[-1]['position'], prior)
    return roles, latest


def snap_feature(prior, target_week):
    """Only earlier observed participation; gaps remain unknown, not zero."""
    recent=[r for r in prior if r['week']<target_week][-4:]
    if len(recent)<3:
        return None
    share=[r['share'] for r in recent]
    return {'mean':sum(share)/len(share),
            'risk':max(share)-min(share)+max(0,median(share[:-1])-share[-1]),
            'gap':target_week-recent[-1]['week']}


def snap_features(snap_paths, crosswalk_path, targets):
    import pandas as pd
    ids=pd.read_csv(crosswalk_path,low_memory=False)[['pfr_id','gsis_id']].dropna().drop_duplicates()
    ids=ids[~ids.pfr_id.duplicated(False)&~ids.gsis_id.duplicated(False)]
    snaps=pd.concat([pd.read_csv(p,low_memory=False) for p in snap_paths],ignore_index=True)
    snaps=snaps[snaps.game_type=='REG'].merge(ids,left_on='pfr_player_id',right_on='pfr_id',validate='many_to_one')
    # A zero offensive share is meaningful only with verified participation in another phase.
    cols=['offense_snaps','defense_snaps','st_snaps','offense_pct']
    snaps=snaps.dropna(subset=cols)
    snaps=snaps[(snaps[cols[:3]]>=0).all(axis=1)&(snaps[cols[:3]].sum(axis=1)>0)&snaps.offense_pct.between(0,1)]
    snaps=snaps[~snaps.duplicated(['gsis_id','season','week'],False)]
    index={(player,int(season)):[dict(week=int(r.week),share=float(r.offense_pct)) for r in g.sort_values('week').itertuples()]
           for (player,season),g in snaps.groupby(['gsis_id','season'])}
    return {(r['player_id'],r['season'],r['week']):snap_feature(index.get((r['player_id'],r['season']),[]),r['week']) for r in targets}


def weighted_quantile(values, weights, q):
    pairs = sorted(zip(values, weights))
    threshold = sum(weights) * q
    acc = 0.0
    for v, w in pairs:
        acc += w
        if acc >= threshold:
            return v
    return pairs[-1][0]


def residual_distribution(past, row, method, min_cases):
    p = row['adaptive_ensemble']
    cut = median(x['adaptive_ensemble'] for x in past)
    bucket = [x for x in past if (x['adaptive_ensemble'] >= cut) == (p >= cut)]
    fallback = method in ('conditional', 'personal', 'role_personal', 'snap_group', 'snap_local') and len(bucket) < min_cases
    source = bucket if method in ('conditional', 'personal', 'role_personal', 'snap_group', 'snap_local') and not fallback else past
    role_used = False
    if method == 'role_personal' and row.get('role_volatility') is not None:
        known = [x for x in source if x.get('role_volatility') is not None]
        if known:
            role_cut = median(x['role_volatility'] for x in known)
            group = [x for x in known if (x['role_volatility'] >= role_cut) == (row['role_volatility'] >= role_cut)]
            if len(group) >= min_cases:
                source = group
                role_used = True
    snap_used=False
    local_weights=None
    current_snap=row.get('snap_context')
    if method=='snap_group' and current_snap:
        known=[x for x in source if x.get('snap_context')]
        if known:
            risk_cut=median(x['snap_context']['risk'] for x in known)
            group=[x for x in known if (x['snap_context']['risk']>=risk_cut)==(current_snap['risk']>=risk_cut)]
            if len(group)>=min_cases:
                source=group
                snap_used=True
    if method=='snap_local' and current_snap:
        known=[x for x in past if x.get('snap_context')]
        if len(known)>=120:
            def features(x):
                return [x['adaptive_ensemble'],x['snap_context']['mean'],x['snap_context']['risk']]
            v=features(row)
            arr=list(map(features,known))
            scale=[max(floor,quantile([x[i] for x in arr],.75)-quantile([x[i] for x in arr],.25)) for i,floor in enumerate((3,.1,.1))]
            dist=[sum(((a-b)/c)**2 for a,b,c in zip(x,v,scale))**.5 for x in arr]
            order=sorted(range(len(known)),key=lambda i:dist[i])[:120]
            source=[known[i] for i in order]
            local_weights=[1/(1+dist[i]) for i in order]
            snap_used=True
    residuals = [x['actual'] - x['adaptive_ensemble'] for x in source]
    personal = [x['actual'] - x['adaptive_ensemble'] for x in past
                if x['player_id'] == row['player_id'] and x['season'] == row['season']]
    if local_weights is not None:
        def q(prob):
            return weighted_quantile(residuals,local_weights,prob)
    elif method in ('personal', 'role_personal') and len(personal) >= 3:
        # Fixed prior strength; selected before the experiment, not fitted to test outcomes.
        mass = len(personal) / (len(personal) + 12)
        values = residuals + personal
        weights = [(1 - mass) / len(residuals)] * len(residuals) + [mass / len(personal)] * len(personal)
        def q(prob):
            return weighted_quantile(values, weights, prob)
    else:
        def q(prob):
            return quantile(residuals, prob)
    if method == 'symmetric':
        intervals = {level: bounds(p, residuals, level, method) for level in LEVELS}
        center = p
    else:
        intervals = {level: (p + q((1-level/100)/2), p + q(1-(1-level/100)/2)) for level in LEVELS}
        center = p + q(.5)
    return dict(intervals=intervals, median=center, calibration_n=len(source), fallback=fallback,
                personal_n=len(personal), role_used=role_used, snap_used=snap_used)


def row_wis(r):
    return (0.5 * abs(r['actual'] - r['median']) + sum(
        (1 - level / 100) / 2 * interval_score(r['actual'], *r['intervals'][level], level)
        for level in LEVELS)) / (len(LEVELS) + 0.5)


def paired_bootstrap(rows, seed=20261201, draws=2000):
    by = {(r['season'], r['week'], r['player_id'], r['method']): r for r in rows}
    groups = defaultdict(list)
    for r in rows:
        if r['method'] == 'symmetric':
            continue
        base = by[(r['season'], r['week'], r['player_id'], 'symmetric')]
        groups[(r['season'], r['position'], r['method'])].append((r['week'], row_wis(r)-row_wis(base)))
    out = []
    for (season, pos, method), pairs in sorted(groups.items()):
        weeks = defaultdict(list)
        for w, d in pairs:
            weeks[w].append(d)
        keys = sorted(weeks)
        rng = random.Random(seed)
        sums = [sum(weeks[k]) for k in keys]
        ns = [len(weeks[k]) for k in keys]
        boot = []
        for _ in range(draws):
            ii = rng.choices(range(len(keys)), k=len(keys))
            boot.append(sum(sums[i] for i in ii)/sum(ns[i] for i in ii))
        out.append(dict(season=season, position=pos, method=method, n=len(pairs), weeks=len(keys),
                        delta_wis=sum(d for _, d in pairs)/len(pairs), lo=quantile(boot,.025),
                        hi=quantile(boot,.975), seed=seed, draws=draws,
                        label='DESCRIPTIVE_WEEK_CLUSTER_NOT_INDEPENDENT_HOLDOUT'))
    return out


def future_references(rows, archive, latest_roles, lookback=8, min_cases=60, snap_context=None):
    """Unpromoted conditional-on-recorded-game research, no medical assertion."""
    out = {}
    for sid, p in archive['bySleeper'].items():
        pos = p['position']
        pool = [r for r in rows if r['position'] == pos and
                (r['season'], r['week']) < (archive['season'], archive['targetWeek'])]
        keys = sorted({(r['season'],r['week']) for r in pool})[-lookback:]
        hist = [r for r in pool if (r['season'],r['week']) in keys]
        if len(hist)<min_cases:
            continue
        row = dict(player_id=p['gsisId'], season=archive['season'],
                   adaptive_ensemble=p['adaptive'], role_volatility=latest_roles.get((p['gsisId'],archive['season'])),
                   snap_context=(snap_context or {}).get((p['gsisId'],archive['season'],archive['targetWeek'])))
        out[sid] = dict(position=pos, points=p['adaptive'], role_volatility=row['role_volatility'],
                        methods={m: residual_distribution(hist,row,m,min_cases) for m in METHODS},
                        availability='UNVERIFIED', decisionAuthorized=False)
    return out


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
            for method in METHODS:
                result = residual_distribution(hist, r, method, min_cases)
                out.append(dict(r, method=method, **result))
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
        wis = average([row_wis(r) for r in rows])
        result.append({'season': season, 'position': pos, 'method': method, 'n': n,
                       'fallback_n': sum(r['fallback'] for r in rows), 'role_used_n': sum(r['role_used'] for r in rows), 'snap_used_n':sum(r['snap_used'] for r in rows),
                       'personal_used_n': sum(r['personal_n'] >= 3 and method in ('personal', 'role_personal') for r in rows), 'wis': wis, 'levels': levels})
    return result


SHADOW_METHOD = {'QB': 'symmetric', 'RB': 'conditional', 'WR': 'conditional', 'TE': 'conditional'}


def shadow_precision(rows, archive, shadow_sha):
    """Display-only candidate. No change to central estimates or authorization."""
    out = {}
    if archive.get('status') != 'ARCHIVED_PREGAME_SHADOW' or archive.get('productionAuthorized') is not False:
        raise ValueError('Not an eligible pregame archive')
    for sid,p in archive['bySleeper'].items():
        pos=p['position']
        if pos not in SHADOW_METHOD:
            continue
        pool=[r for r in rows if r['position']==pos and
              (r['season'],r['week']) < (archive['season'],archive['targetWeek'])]
        keys=sorted({(r['season'],r['week']) for r in pool})[-8:]
        hist=[r for r in pool if (r['season'],r['week']) in keys]
        if len(hist)<60:
            continue
        row=dict(player_id=p['gsisId'],season=archive['season'],adaptive_ensemble=p['adaptive'])
        m=SHADOW_METHOD[pos]
        result=residual_distribution(hist,row,m,60)
        out[sid]=dict(position=pos,points=p['adaptive'],method=m,
                      interval50=list(result['intervals'][50]),interval80=list(result['intervals'][80]),
                      calibrationN=result['calibration_n'],decisionAuthorized=False)
    return dict(schemaVersion=1,status='EXPERIMENTAL_DISPLAY_ONLY',decisionAuthorized=False,
                referenceVintage=archive['referenceVintage'],shadowSha256=shadow_sha,
                targetWeek=archive['targetWeek'],generatedAt=archive['generatedAt'],
                basis='RECORDED_GAME_CONDITIONAL_NOT_FULL_BRR',bySleeper=out)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--history', action='append', type=Path, required=True)
    ap.add_argument('--pass-int-points', type=float, required=True)
    ap.add_argument('--season', type=int, required=True)
    ap.add_argument('--through', type=int, required=True)
    ap.add_argument('--output', type=Path, required=True)
    ap.add_argument('--forecast', type=Path)
    ap.add_argument('--snaps', type=Path, action='append')
    ap.add_argument('--crosswalk', type=Path)
    a = ap.parse_args()
    if not 1 <= a.through <= 18:
        ap.error('Invalid through week')
    from moneyball8_forecast import load_history, adjust_scoring
    from moneyball8_efficiency import efficiency_features, paired_walk_forward
    from moneyball8_learning import replay as current_replay
    history = adjust_scoring(load_history(a.history), a.pass_int_points)
    history = history[(history.season < a.season) | ((history.season == a.season) & (history.week <= a.through))]
    rows = current_replay(paired_walk_forward(efficiency_features(history))).to_dict('records')
    roles, latest = role_rows(history)
    for row in rows:
        row['role_volatility'] = roles.get((row['player_id'],row['season'],row['week']))
    snap_context={}
    archive=json.loads(a.forecast.read_text()) if a.forecast else None
    if bool(a.snaps)!=bool(a.crosswalk):
        raise ValueError('Snap inputs and crosswalk must be supplied together')
    if a.snaps:
        targets=rows+([dict(player_id=p['gsisId'],season=archive['season'],week=archive['targetWeek']) for p in archive['bySleeper'].values()] if archive else [])
        snap_context=snap_features(a.snaps,a.crosswalk,targets)
        for row in rows:
            row['snap_context']=snap_context.get((row['player_id'],row['season'],row['week']))
    predictions = replay(rows)
    result = {'status': 'RETROSPECTIVE_RESEARCH_ONLY', 'productionAuthorized': False,
              'basis': 'RECORDED_NFL_GAMES_ADJUSTED_PASS_INT_NOT_FULL_BRR',
              'policy': {'lookback': 8, 'min_cases': 60, 'levels': LEVELS},
              'summary': summarize(predictions),
              'paired': paired_bootstrap(predictions),
              'limitations': ['Revised history, not point-in-time archival evidence',
                              'Role is a lagged box-score proxy; no dated health or snap/route labels',
                              'No availability, matchup or K/DEF candidate validated',
                              'No model promotion or championship probabilities']}
    if a.forecast:
        if archive['season'] != a.season or archive['targetWeek'] != a.through+1 or archive['scoring']['pass_int_points'] != a.pass_int_points:
            raise ValueError('Forecast vintage/scoring mismatch')
        result['forecastVintage'] = archive['referenceVintage']
        result['future'] = future_references(rows, archive, latest,snap_context=snap_context)
    a.output.write_text(json.dumps(result, indent=2, allow_nan=False), encoding='utf-8')


if __name__ == '__main__':
    main()
