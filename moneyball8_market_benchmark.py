"""Private, paired evaluation of archived market forecasts using BRR outcomes."""
from __future__ import annotations

from collections import defaultdict
from statistics import mean
from math import sqrt
from urllib.parse import urlsplit

from moneyball8_decisions import _number, optimize_lineup
from moneyball8_evidence import timestamp
from moneyball_live_events import digest
from moneyball_precision_lab import LEVELS, row_wis


def _rows(capture):
    result = {}
    for row in capture['rows']:
        key = row['id']
        if not isinstance(key, str) or not key or key in result:
            raise ValueError('Duplicate or invalid market player ID')
        if row['position'] not in {'QB','RB','WR','TE','K','DEF'} or not _number(row['points']):
            raise ValueError('Market row requires position and finite points')
        result[key] = row
    return result


def freeze_market(capture, observed_at):
    """Bind the archived bytes to a pregame receipt and explicit reuse review."""
    issued, captured, kickoff = map(timestamp, (
        capture['issued_at'], observed_at, capture['first_kickoff']))
    url = urlsplit(capture['source_url'])
    if url.scheme != 'https' or not url.hostname or url.username or url.password:
        raise ValueError('Market source must be an HTTPS URL')
    if not issued <= captured < kickoff:
        raise ValueError('Forecast was not captured before kickoff')
    if not capture.get('storage_permitted') or not capture.get('source_verified'):
        raise ValueError('Market capture requires verified source and permission to store')
    if not capture.get('provider') or not capture.get('source_receipt') or not capture.get('scoring'):
        raise ValueError('Market capture missing provenance or scoring contract')
    if not _rows(capture):
        raise ValueError('Empty market capture')
    body = {**capture,'captured_at':observed_at}
    return {'body':body,'sha256':digest(body)}


def _read_archive(envelope):
    b = envelope['body']
    if envelope.get('sha256') != digest(b):
        raise ValueError('Market archive hash mismatch')
    if freeze_market(b,b['captured_at']) != envelope:
        raise ValueError('Market archive invalid')
    return b


def _point_metrics(actual, projected):
    errors = [p-y for y,p in zip(actual,projected)]
    return {'n':len(errors), 'mae':mean(map(abs,errors)) if errors else None,
            'rmse':sqrt(mean(e*e for e in errors)) if errors else None,
            'bias':mean(errors) if errors else None}


def _distribution(row):
    src = row.get('intervals')
    center = row.get('median')
    if not isinstance(src,dict) or not _number(center):
        return None
    out = {}
    for level in LEVELS:
        bounds = src.get(str(level))
        if not isinstance(bounds,(list,tuple)) or len(bounds) != 2 or not all(_number(x) for x in bounds):
            return None
        lower,upper = bounds
        if lower > center or upper < center:
            raise ValueError('Market interval does not contain its median')
        if out:
            old_lo,old_hi = out[max(out)]
            if lower > old_lo or upper < old_hi:
                raise ValueError('Market intervals are not nested')
        out[level] = (lower,upper)
    return {'median':center,'intervals':out}


def grade_market(market, incumbent, results, *, expected_scoring, roster=None):
    """Compare on identical player IDs, completed weeks, rules and coverage."""
    a, b = map(_read_archive,(market,incumbent))
    scope = ('season','week','first_kickoff','scoring')
    if any(a[k] != b[k] for k in scope) or a['scoring'] != expected_scoring:
        raise ValueError('Market cohort or exact BRR scoring mismatch')
    if (results['season'],results['week'],results['scoring']) != (a['season'],a['week'],a['scoring']):
        raise ValueError('Outcome cohort or scoring mismatch')
    closed = timestamp(results['closed_at'])
    if (results.get('status') != 'FINAL' or not results.get('source_receipt') or
        closed <= timestamp(a['first_kickoff']) or timestamp(results['captured_at']) < closed):
        raise ValueError('Finished Sleeper outcomes and closure evidence required')
    x, y, actual = _rows(a), _rows(b), _rows(results)
    common = x.keys() & y.keys() & actual.keys()
    for key in common:
        if len({x[key]['position'],y[key]['position'],actual[key]['position']}) != 1:
            raise ValueError('Player position mismatch across market and results')
    groups = defaultdict(list)
    for key in sorted(common):
        groups[x[key]['position']].append(key)

    def compare(ids):
        observed = [actual[k]['points'] for k in ids]
        return {name:_point_metrics(observed,[src[k]['points'] for k in ids])
                for name,src in [('market',x),('incumbent',y)]}

    distributions = {}
    for key in sorted(common):
        u,v = _distribution(x[key]),_distribution(y[key])
        if u and v:
            distributions[key] = (u,v)
    dist_metrics = {}
    for index,name in enumerate(('market','incumbent')):
        paired = [(actual[key]['points'],pair[index]) for key,pair in distributions.items()]
        dist_metrics[name] = {
            'n':len(paired), 'wis':mean(row_wis({**row,'actual':points}) for points,row in paired)
            if paired else None,
            'interval_coverage':{level:mean(row['intervals'][level][0] <= points <= row['intervals'][level][1]
                                           for points,row in paired) for level in LEVELS} if paired else None,
        }
    competitive = None
    if roster is not None:
        roster_hash = digest(roster)
        if a.get('roster_sha256') != roster_hash or b.get('roster_sha256') != roster_hash:
            raise ValueError('Benchmark roster was not bound to both pregame captures')
        ids = [r['id'] for r in roster]
        if len(set(ids)) != len(ids):
            raise ValueError('Duplicate player in benchmark roster')
        if set(ids) <= common:
            assignments = {name:optimize_lineup([{**r,'projection':src[r['id']]['points']} for r in roster])
                           for name,src in [('market',x),('incumbent',y),('oracle',actual)]}
            if all(r['status'] == 'OK' for r in assignments.values()):
                oracle = set(assignments['oracle']['assignment'].values())
                score = lambda ids:sum(actual[pid]['points'] for pid in ids)
                competitive = {}
                for name in ('market','incumbent'):
                    lineup = assignments[name]['assignment']
                    picked = set(lineup.values())
                    competitive[name] = {'lineup':lineup,'actual_points':score(picked),
                                         'regret':round(score(oracle)-score(picked),6),
                                         'oracle_overlap':len(picked & oracle)/len(oracle)}
                competitive['market_minus_incumbent'] = round(
                    competitive['market']['actual_points']-competitive['incumbent']['actual_points'],6)
    return {'status':'PAIRED_OBSERVED' if common else 'NO_PAIRED_ROWS', 'point_metrics':compare(sorted(common)),
            'by_position':{position:compare(ids) for position,ids in sorted(groups.items())},
            'distribution_metrics':dist_metrics,'competitive':competitive,
            'coverage':{'shared':len(common),'market':len(x),'incumbent':len(y),'actual':len(actual)},
            'market_archive':market['sha256'],'incumbent_archive':incumbent['sha256'],
            'outcome_receipt':results['source_receipt'], 'promotion_authorized':False}
