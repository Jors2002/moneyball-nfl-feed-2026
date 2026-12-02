"""Read-only Sleeper league reconstruction. Outputs are private, never public feeds."""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal
import json
import math
from pathlib import Path

STARTERS = ['QB', 'RB', 'RB', 'WR', 'WR', 'TE', 'WRRB_FLEX', 'K', 'DEF']
# nflverse's documented offensive fantasy_points_ppr formula.
NFLVERSE_SCORING = {
    'pass_yd': .04, 'pass_td': 4., 'pass_int': -2., 'rush_yd': .1,
    'rush_td': 6., 'rec_yd': .1, 'rec_td': 6., 'rec': 1.,
    'pass_2pt': 2., 'rush_2pt': 2., 'rec_2pt': 2., 'fum_lost': -2.,
}


def _int(value, name, minimum=0):
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ValueError(f'Invalid {name}')
    return value


def score_decimal(settings, integer_key, decimal_key):
    """Sleeper splits positive PF/PA into integer and hundredths components."""
    integer = _int(settings.get(integer_key, 0), integer_key)
    hundredths = _int(settings.get(decimal_key, 0), decimal_key)
    if hundredths > 99:
        raise ValueError(f'Invalid hundredths {decimal_key}')
    return float(Decimal(integer) + Decimal(hundredths) / 100)


def scoring_compatibility(scoring):
    if not isinstance(scoring, dict):
        raise ValueError('Scoring must be an object')
    changes = {}
    for key, default in NFLVERSE_SCORING.items():
        raw = scoring.get(key, 0.)
        if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(raw):
            raise ValueError(f'Invalid scoring coefficient {key}')
        if raw != default:
            changes[key] = {'nflverse': default, 'league': raw, 'delta': raw-default}
    pass_only = set(changes) <= {'pass_int'}
    return {
        'base': 'nflverse fantasy_points_ppr',
        'status': 'EXACT_FOR_LISTED_OFFENSIVE_COMPONENTS' if not changes else
                  'ADJUST_PASS_INTERCEPTIONS' if pass_only else 'RECOMPUTE_OFFENSIVE_SCORING',
        'differences': changes,
        'pass_interception_adjustment': changes.get('pass_int', {}).get('delta', 0.),
        'formula': 'fantasy_points_ppr + delta_pass_int * passing_interceptions' if pass_only else None,
        'caveats': [
            'K and DEF require separate scoring models.',
            'Special-teams, fumble-recovery touchdowns and custom bonuses require component audit.',
            'This coefficient audit is not proof that all source components are complete.',
        ],
    }


def build(league, rosters, bracket, nfl):
    if not isinstance(league, dict) or not isinstance(nfl, dict):
        raise ValueError('Invalid league/state objects')
    settings = league.get('settings', {})
    if league.get('season') != nfl.get('season'):
        raise ValueError('League and NFL state seasons disagree')
    slots = league.get('roster_positions')
    if not isinstance(slots, list) or [s for s in slots if s != 'BN'] != STARTERS:
        raise ValueError('Expected nine legal starters with RB/WR-only FLEX')
    if settings.get('num_teams') != 10 or not isinstance(rosters, list) or len(rosters) != 10:
        raise ValueError('Expected ten teams')
    if settings.get('playoff_teams') != 6 or settings.get('playoff_week_start') != 15:
        raise ValueError('Expected six playoff teams starting week 15')
    if settings.get('reserve_slots') != 1 or slots.count('BN') != 5:
        raise ValueError('Expected five bench and one IR slots')
    ids = [r.get('roster_id') for r in rosters]
    if len(set(ids)) != 10 or any(not isinstance(x, int) or isinstance(x, bool) for x in ids):
        raise ValueError('Duplicate or invalid roster IDs')
    standings = []
    seen_player_ids = set()
    for roster in rosters:
        stats = roster.get('settings', {})
        players, reserve, starters = roster.get('players'), roster.get('reserve') or [], roster.get('starters')
        if not isinstance(players, list) or len(players) != len(set(players)):
            raise ValueError('Invalid roster players')
        if any(not isinstance(player, str) or not player for player in players):
            raise ValueError('Invalid player ID')
        if seen_player_ids.intersection(players):
            raise ValueError('Duplicate cross-team player ownership')
        seen_player_ids.update(players)
        if not isinstance(starters, list) or len(starters) != 9:
            raise ValueError('Expected nine starter entries')
        nonempty = [p for p in starters if p not in ('0', None)]
        if len(set(nonempty)) != len(nonempty) or not set(nonempty) <= set(players):
            raise ValueError('Invalid starter ownership/duplicates')
        if not set(reserve) <= set(players) or len(reserve) > 1:
            raise ValueError('Invalid IR roster membership')
        standings.append({'roster_id': roster['roster_id'],
                          'wins': _int(stats.get('wins'), 'wins'),
                          'losses': _int(stats.get('losses'), 'losses'),
                          'ties': _int(stats.get('ties', 0), 'ties'),
                          'pf': score_decimal(stats, 'fpts', 'fpts_decimal'),
                          'pa': score_decimal(stats, 'fpts_against', 'fpts_against_decimal')})
    standings.sort(key=lambda r: (-(r['wins']+.5*r['ties']), -r['pf'], r['roster_id']))
    for rank, row in enumerate(standings, 1):
        row['provisional_rank'] = rank
    if not isinstance(bracket, list) or not bracket:
        raise ValueError('Missing playoff bracket')
    matches = {m.get('m'): m for m in bracket}
    if len(matches) != len(bracket) or any(not isinstance(m, int) for m in matches):
        raise ValueError('Invalid bracket matches')
    first_round = [m for m in bracket if m.get('r') == 1]
    if len(first_round) != 2:
        raise ValueError('Expected two first-round games for six-team bracket')
    for match in bracket:
        for side in ('t1', 't2'):
            if match.get(side) is not None and match[side] not in ids:
                raise ValueError('Unknown bracket roster')
            origin = match.get(side+'_from')
            if origin:
                if not isinstance(origin, dict) or len(origin) != 1 or next(iter(origin)) not in ('w', 'l'):
                    raise ValueError('Invalid bracket origin')
                predecessor = matches.get(next(iter(origin.values())))
                if not predecessor or predecessor.get('r', 999) >= match.get('r', 0):
                    raise ValueError('Invalid bracket predecessor')
    bye_ids = sorted({m[s] for m in bracket if m.get('r') == 2 and not m.get('p')
                      for s in ('t1', 't2') if m.get(s) is not None and not m.get(s+'_from')})
    if len(bye_ids) != 2:
        raise ValueError('Expected two provisional bye teams')
    return {
        'schemaVersion': 80, 'module': 'private_league_reconstruction',
        'generatedAt': datetime.now(timezone.utc).isoformat(),
        'season': int(league['season']), 'week': _int(nfl.get('week'), 'week', 1),
        'standings': standings,
        'standings_order': 'PROVISIONAL wins+0.5*ties, PF; official tiebreak confirmation missing',
        'lineup': {'starters': STARTERS, 'bench': 5, 'reserve': 1},
        'rules': {k: settings.get(k) for k in ('trade_deadline', 'trade_review_days', 'waiver_type',
                    'waiver_day_of_week', 'waiver_clear_days', 'reserve_allow_out',
                    'reserve_allow_doubtful', 'reserve_allow_sus', 'reserve_allow_na', 'reserve_allow_dnr')},
        'deadline_semantics': 'trade_deadline is a week setting; exact local cutoff and processing eligibility require UI/rules confirmation',
        'playoffs': {'teams': 6, 'start_week': 15, 'first_round_matches': 2,
                     'provisional_bye_roster_ids': bye_ids, 'bracket': bracket,
                     'status': 'PROVISIONAL_BEFORE_REGULAR_SEASON_END; no berth or bye is clinched by this snapshot'},
        'scoring': scoring_compatibility(league.get('scoring_settings')),
        'championship': {'status': 'INSUFFICIENT_DATA', 'probability': None,
                         'missing': ['Official standings tiebreak confirmation',
                                     'Calibrated future nine-player score distributions including K/DEF',
                                     'Availability and same-game dependence models',
                                     'Remaining schedule reconstruction and sensitivity evaluation']},
        'private_operations': 'NOT_ACCESSED: pending waivers, trade offers and Trade Block are absent from the public API',
    }


def write_private_report(path, report):
    path = Path(path).resolve()
    # The execution host may itself be a managed git workspace. Protect the
    # actual public project rather than forbidding every sibling private path.
    public_project = Path(__file__).resolve().parent
    if path == public_project or public_project in path.parents:
        raise ValueError('Private league report cannot be written inside the public project')
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix+'.tmp')
    temp.write_text(json.dumps(report, ensure_ascii=False, allow_nan=False, indent=2)+'\n')
    temp.replace(path)


def _scenario_points(value):
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
        raise ValueError("Scenario scores must be finite numbers")
    return Decimal(str(value))


def _rank_key(row):
    return (row['wins'] + Decimal('0.5') * row['ties'], row['pf'], row['pa'])


def simulate_brr_playoffs(league, rosters, bracket, nfl, regular_schedule, scenarios):
    """Replay W13–17 with explicit scores, or report unresolved outcomes.

    The captured fixed bracket supplies semifinal routing; teams are mapped
    by seed, not by the provisional roster IDs assigned before W15.
    """
    snapshot = build(league, rosters, bracket, nfl)
    config = league['settings']
    if (config.get('playoff_seed_type'), config.get('playoff_round_type'),
        config.get('playoff_type'), config.get('best_ball')) != (0, 0, 0, 0):
        raise ValueError('Only default single-week BRR brackets are supported')
    if config.get('divisions') or config.get('league_average_match') or any(
        roster.get('settings', {}).get('division') is not None for roster in rosters
    ):
        raise ValueError('Division or median-game seeding needs separate rules')
    if config.get('last_scored_leg') != 12:
        raise ValueError('W13–17 scenario needs standings closed through W12')
    initial = {r['roster_id']: {**r, 'pf':_scenario_points(r['pf']), 'pa':_scenario_points(r['pa'])}
               for r in snapshot['standings']}
    if any(row['wins']+row['losses']+row['ties'] != 12 for row in initial.values()):
        raise ValueError('Standings are not closed through W12')
    if set(regular_schedule) != {13,14} or not scenarios:
        raise ValueError('W13 and W14 schedule and at least one scenario required')
    pairs = {}
    for week, matchups in regular_schedule.items():
        seen = {}
        for m in matchups:
            if type(m.get('matchup_id')) is not int or type(m.get('roster_id')) is not int:
                raise ValueError('Missing regular season match identity')
            seen.setdefault(m['matchup_id'], []).append(m['roster_id'])
        if len(seen) != 5 or any(len(g) != 2 for g in seen.values()) or sorted(
            team for g in seen.values() for team in g
        ) != sorted(initial):
            raise ValueError('Regular season pairings do not cover all rosters exactly once')
        pairs[week] = [tuple(teams) for teams in seen.values()]

    provisional = sorted(initial, key=lambda team: _rank_key(initial[team]), reverse=True)[:6]
    if len({_rank_key(initial[team]) for team in provisional}) != 6 or any(
        _rank_key(initial[team]) == _rank_key(initial[provisional[-1]])
        for team in set(initial)-set(provisional)
    ):
        raise ValueError('Cannot derive fixed bracket routing from tied provisional seeds')
    seed_of = {team: index for index, team in enumerate(provisional, 1)}
    championship = [m for m in bracket if not m.get('p') or m['p'] == 1]
    by_round = {r: [m for m in championship if m['r'] == r] for r in (1,2,3)}
    if [len(by_round[r]) for r in (1,2,3)] != [2,2,1] or len(championship) != 5:
        raise ValueError('Unrecognized championship bracket')
    first_pairs = {frozenset(seed_of.get(m.get(side)) for side in ('t1','t2'))
                   for m in by_round[1]}
    if first_pairs != {frozenset({3,6}),frozenset({4,5})}:
        raise ValueError('Observed first round disagrees with default seed order')
    def sides(match):
        return [(match.get(side), match.get(side+'_from')) for side in ('t1','t2')]
    first_ids = {m['m'] for m in by_round[1]}
    semi_ids = {m['m'] for m in by_round[2]}
    semi_seeds, semi_sources = set(), set()
    for match in by_round[2]:
        seeds = [seed_of.get(team) for team, source in sides(match) if not source]
        sources = [source.get('w') for team, source in sides(match) if source]
        if len(seeds) != 1 or len(sources) != 1:
            raise ValueError('Semifinal needs bye seed and first-round winner')
        semi_seeds.update(seeds)
        semi_sources.update(sources)
    if semi_seeds != {1,2} or semi_sources != first_ids or {
        source.get('w') for _, source in sides(by_round[3][0]) if source
    } != semi_ids:
        raise ValueError('Inconsistent semifinal or championship routes')

    outputs = {}
    for name, weekly in scenarios.items():
        if set(weekly) != {13,14,15,16,17} or any(set(scores)-initial.keys() for scores in weekly.values()):
            raise ValueError('Scenario weeks or roster IDs disagree')
        scores = {week: {team: _scenario_points(value) for team,value in values.items()}
                  for week, values in weekly.items()}
        table = {team: dict(row) for team,row in initial.items()}
        for week in (13,14):
            if set(scores[week]) != set(initial):
                raise ValueError('Regular season scenario requires scores from all ten teams')
            for a,b in pairs[week]:
                for team,other in ((a,b),(b,a)):
                    own,rival = scores[week][team],scores[week][other]
                    table[team]['pf'] += own
                    table[team]['pa'] += rival
                    table[team]['wins' if own>rival else 'losses' if own<rival else 'ties'] += 1
        ranked = sorted(table, key=lambda team: _rank_key(table[team]), reverse=True)
        tied = {team for team in ranked[:6] if sum(
            _rank_key(table[team]) == _rank_key(row) for row in table.values()) > 1}
        seeds = None if tied else ranked[:6]
        games, winners = [], {}
        if seeds is not None:
            seed = {team:index for index,team in enumerate(seeds,1)}
            for week in (15,16,17):
                for match in by_round[week-14]:
                    a,b = (winners.get(source['w']) if source else seeds[seed_of[team]-1]
                           for team,source in sides(match))
                    pa,pb = (scores[week].get(team) for team in (a,b))
                    winner = None
                    if pa is not None and pb is not None:
                        winner = a if (pa,-seed[a])>(pb,-seed[b]) else b
                    winners[match['m']] = winner
                    games.append({'week':week,'match':match['m'],'teams':[a,b],
                                  'points':[float(p) if p is not None else None for p in (pa,pb)],
                                  'winner':winner})
        outputs[name] = {'status':'TIEBREAK_UNRESOLVED' if tied else
                         'SCENARIO_COMPLETE' if games[-1]['winner'] is not None else 'MISSING_PLAYOFF_SCORES',
                         'tied_rosters':sorted(tied), 'seed_order':seeds, 'byes':seeds[:2] if seeds else None,
                         'standings':[{**table[t],'pf':float(table[t]['pf']),'pa':float(table[t]['pa'])}
                                      for t in ranked], 'games':games,
                         'champion':games[-1]['winner'] if games else None}
    return {'source_status':'DEFAULT_RULES_AND_CAPTURED_FIXED_BRACKET',
            'scenarios':outputs, 'championship_probability':None,
            'unresolved_override':'Commissioner changes or reseeding require a fresh bracket.'}
