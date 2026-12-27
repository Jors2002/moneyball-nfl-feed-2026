"""Shadow evidence extension to role 8.1; never edits predictions or account state."""
from __future__ import annotations
from collections import defaultdict
from datetime import timedelta
from hashlib import sha256
from html.parser import HTMLParser
import json
import re
from urllib.parse import urlsplit
from moneyball8_evidence import timestamp as stamp

SCHEMA = 1
TEAM_HOSTS = {
    'PHI':'www.philadelphiaeagles.com','TEN':'www.tennesseetitans.com',
    'DEN':'www.denverbroncos.com','NYG':'www.giants.com','BAL':'www.baltimoreravens.com',
    'LAC':'www.chargers.com','SEA':'www.seahawks.com','ATL':'www.atlantafalcons.com',
    'PIT':'www.steelers.com','KC':'www.chiefs.com','JAX':'www.jaguars.com','BUF':'www.buffalobills.com'}
OFFICIAL = set(TEAM_HOSTS.values()) | {'www.nfl.com'}

def authority(url, team):
    u=urlsplit(url)
    return u.scheme=='https' and not u.username and not u.password and u.port in (None,443) and u.hostname==TEAM_HOSTS.get(team)

KINDS = {'PRACTICE', 'PRACTICE_CONTEXT', 'DESIGNATION', 'IR', 'PARTICIPATION_LIMIT', 'DEPTH_CHANGE',
         'QB_CHANGE', 'COACH_STATEMENT', 'SCHEME_CHANGE'}
VALUES = {'PRACTICE': {'DNP', 'LP', 'FP'},
          'DESIGNATION': {'OUT', 'DOUBTFUL', 'QUESTIONABLE', 'INACTIVE', 'ACTIVE'},
          'IR': {'PLACED', 'PRACTICE_WINDOW', 'ACTIVATED'}}

def digest(obj):
    return sha256(json.dumps(obj, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()

def identity(name, team, registry):
    # Exact normalized name only: no fuzzy match or arbitrary first match.
    norm=lambda s: re.sub(r' (jr\.?|sr\.?|ii|iii|iv)$','', ' '.join(s.casefold().split()))
    found=[str(sid) for sid,p in registry.items() if p.get('team')==team and
           norm(p.get('full_name') or (p.get('first_name','')+' '+p.get('last_name','')))==norm(name)]
    if len(found)!=1: raise ValueError('AMBIGUOUS_OR_MISSING_IDENTITY')
    return found[0]

class Article(HTMLParser):
    def __init__(self):
        super().__init__(); self.blocks=[]; self.tag=None; self.parts=[]
    def handle_starttag(self, tag, attrs):
        if tag in ('p','h2','h3','h4','li'):
            self.tag=tag;self.parts=[]
    def handle_data(self, data):
        if self.tag:self.parts.append(data)
    def handle_endtag(self, tag):
        if tag==self.tag:
            self.blocks.append(' '.join(''.join(self.parts).split()));self.tag=None

def parse_practice_article(html, *, url, acquired_at, team, heading, event_date, season, week, registry):
    """Dated official lists only. Event date supplied from verified article context.

    Does not interpret narrative as a diagnosis or infer a date from acquisition.
    Unmatched players are exclusions, never silently mapped.
    """
    if not authority(url,team):raise ValueError('TEAM_AUTHORITY_UNVERIFIED')
    from moneyball_live_sources import practice_day,source_dates
    pub,mod=source_dates(html,url)
    practice_day(html,pub,event_date)
    parser=Article();parser.feed(html)
    states={'Did Not Participate':'DNP','Limited Participation':'LP','Full Participation':'FP'}
    active=False;practice=None;events=[];excluded=[]
    for text in parser.blocks:
        if text==heading:active=True;continue
        if active and 'Injury Report' in text:break
        if not active:continue
        if text in states:practice=states[text];continue
        if not practice:continue
        for match in re.finditer(r'\b(QB|RB|WR|TE|LB|OLB|DB|CB|S|OT|G|C|DE|DT|K|P)\s+([^()]+?)\s*\(([^()]+)\)',text):
            pos,name,injury=match.groups();name=name.strip()
            try:sid=identity(name,team,registry)
            except ValueError as e:excluded.append({'name':name,'reason':str(e)});continue
            events.append({'schema':SCHEMA,'playerId':sid,'team':team,'season':season,'week':week,
                'kind':'PRACTICE','value':practice,'detail':injury,'eventDate':event_date,
                'publishedAt':pub,'modifiedAt':mod,
                'acquiredAt':acquired_at,'sourceUrl':url,'sourceHash':sha256(html.encode()).hexdigest(),
                'quality':'OFFICIAL','basis':'DATED_PRACTICE_LIST','position':pos})
    if not events:raise ValueError('NO_SUPPORTED_PRACTICE_RECORDS')
    return {'events':events,'exclusions':excluded}

def normalize(events, registry, *, decision_at, kickoff, season, week, ttl_hours=72):
    now=stamp(decision_at);lock=stamp(kickoff) if kickoff else None
    if lock is not None and now>=lock:raise ValueError('DECISION_NOT_PREGAME')
    if not 0<ttl_hours<=168:raise ValueError('INVALID_TTL')
    valid={}; rejected=[]
    for raw in events:
        e=dict(raw)
        try:
            if e.get('schema')!=SCHEMA:raise ValueError('INCOMPATIBLE_SCHEMA')
            sid=e.get('playerId')
            if not isinstance(sid,str) or sid not in registry:raise ValueError('IDENTITY_UNVERIFIED')
            if registry[sid].get('team')!=e.get('team') or not e.get('team'):raise ValueError('TEAM_CHANGED_OR_UNKNOWN')
            if e.get('season')!=season or e.get('week')!=week:raise ValueError('WRONG_EVENT_WEEK')
            if e.get('kind') not in KINDS:raise ValueError('UNKNOWN_KIND')
            if e['kind']=='QB_CHANGE' and registry[sid].get('position')!='QB':raise ValueError('QB_IDENTITY_REQUIRED')
            if not isinstance(e.get('value'),str) or not e['value'].strip():raise ValueError('VALUE_MISSING')
            if e['kind'] in VALUES and e.get('value') not in VALUES[e['kind']]:raise ValueError('UNKNOWN_VALUE')
            u=urlsplit(e['sourceUrl'])
            if u.scheme!='https' or not u.hostname:raise ValueError('INVALID_SOURCE')
            if e.get('quality')=='OFFICIAL' and not authority(e['sourceUrl'],e['team']):raise ValueError('UNTRUSTED_OFFICIAL_LABEL')
            if e.get('quality') not in ('OFFICIAL','CORROBORATED','UNCONFIRMED'):raise ValueError('QUALITY_MISSING')
            if not re.fullmatch(r'[a-f0-9]{64}',e.get('sourceHash','')):raise ValueError('SOURCE_HASH_MISSING')
            pub,mod,acq=map(stamp,(e['publishedAt'],e.get('modifiedAt',e['publishedAt']),e['acquiredAt']))
            if not pub<=mod<=acq<=now:raise ValueError('FUTURE_OR_INCONSISTENT_TIMESTAMP')
            e['nflId']=registry[sid].get('gsis_id')
            e['impact']='RECHECK_AVAILABILITY' if e['kind'] in ('DESIGNATION','IR') else 'REVIEW_ROLE_OR_WORKLOAD'
            from datetime import date
            event_day=date.fromisoformat(e['eventDate'])
            if event_day>pub.date() or event_day>now.date():raise ValueError('FUTURE_EVENT')
            if now-mod>timedelta(hours=ttl_hours) or (now.date()-event_day).days>7:raise ValueError('STALE')
            # Receipt time cannot make stale evidence current.
            e['expiresAt']=(mod+timedelta(hours=ttl_hours)).isoformat()
            key=digest({k:e.get(k) for k in ('playerId','team','season','week','kind','value','eventDate','quality','sourceUrl')})
            e['id']=key;valid.setdefault(key,e)
        except (KeyError,ValueError,TypeError) as exc:
            rejected.append({'playerId':e.get('playerId'),'sourceUrl':e.get('sourceUrl'),'reason':str(exc)})
    usable, conflicts, availability = resolve_availability(list(valid.values()))
    return {'events':list(valid.values()),'usable':usable,'conflicts':conflicts,'rejected':rejected,
            'availability':availability,
            'registryInjuries':{sid:p.get('injury_status') for sid,p in registry.items() if p.get('injury_status')},
            'duplicates':len(events)-len(valid)-len(rejected)}

def resolve_availability(events):
    grouped=defaultdict(list)
    for e in events:grouped[e['playerId']].append(e)
    usable=[];conflicts=[];states={}
    for sid,history in grouped.items():
        current=[]
        for kind in {e['kind'] for e in history}:
            rows=[e for e in history if e['kind']==kind]
            latest=max(e['eventDate'] for e in rows)
            rows=[e for e in rows if e['eventDate']==latest]
            # Publication time is NOT event time; same-day incompatible states
            # require adjudication unless real eventAt timestamps were provided.
            if len({e['value'] for e in rows})>1:
                conflicts.extend(e['id'] for e in rows)
            else:current.extend(rows)
        official=[e for e in current if e['quality']=='OFFICIAL']
        design=[e for e in official if e['kind']=='DESIGNATION']
        ir=[e for e in official if e['kind']=='IR']
        state='UNKNOWN';driver=None
        d=max(design,key=lambda e:e['eventDate'],default=None)
        i=max(ir,key=lambda e:e['eventDate'],default=None)
        # Game-specific OUT/INACTIVE overrides roster activation. Activation
        # and OUT legitimately coexist (roster != availability).
        if d and d['value'] in ('OUT','INACTIVE'):
            state='UNAVAILABLE';driver=d
        elif i and i['value']=='PLACED' and (not d or i['eventDate']>=d['eventDate']):
            if d and d['value']=='ACTIVE' and i['eventDate']==d['eventDate']:
                state='CONFLICT';conflicts.extend([d['id'],i['id']])
            else:state='UNAVAILABLE';driver=i
        elif d:
            state='ACTIVE' if d['value']=='ACTIVE' else 'UNCERTAIN';driver=d
        elif i:
            state='RETURN_WINDOW' if i['value']=='PRACTICE_WINDOW' else 'ROSTER_ACTIVE';driver=i
        if any(e['id'] in conflicts for e in history):state='CONFLICT';driver=None
        states[sid]={'status':state,'driverId':driver['id'] if driver else None,
                     'historyIds':[e['id'] for e in history]}
        usable.extend(e for e in current if e['id'] not in conflicts)
    return usable,sorted(set(conflicts)),states

