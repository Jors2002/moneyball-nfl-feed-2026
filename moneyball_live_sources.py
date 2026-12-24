"""Bounded official-source extraction. Unsupported prose is not certified."""
from datetime import timedelta
import re
import json
from urllib.parse import urlsplit
from hashlib import sha256
from moneyball8_evidence import timestamp as stamp
from moneyball_live_events import Article, authority, identity

DAYS=('Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday')

def source_dates(html, url=None):
    articles=[]
    for raw in re.findall(r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)</script>',html,re.S):
        try:node=json.loads(raw)
        except ValueError:continue
        nodes=node if isinstance(node,list) else [node]
        for item in nodes:
            if isinstance(item,dict) and item.get('@type')=='NewsArticle':articles.append(item)
    if articles:
        matches=[a for a in articles if url is None or a.get('url')==url or (urlsplit(a.get('url','')).netloc==urlsplit(url).netloc and urlsplit(a.get('url','')).path.rstrip('/').split('/')[-1]==urlsplit(url).path.rstrip('/').split('/')[-1])]
        if len(matches)!=1:raise ValueError('SOURCE_ARTICLE_IDENTITY_AMBIGUOUS')
        pub=matches[0]['datePublished'];mod=matches[0].get('dateModified',pub)
    else:
        values=re.findall(r'"datePublished"\s*:\s*"([^"]+)"',html)
        mods=re.findall(r'"dateModified"\s*:\s*"([^"]+)"',html)
        if len(set(values))!=1 or len(set(mods))>1:raise ValueError('SOURCE_DATE_AMBIGUOUS')
        pub=values[0];mod=mods[0] if mods else pub
    if stamp(mod)<stamp(pub):raise ValueError('SOURCE_DATE_ORDER')
    return pub,mod

def event_day(text, pub, *, default_text=''):
    """Explicit weekday relative to dated publication, not acquisition time."""
    d=stamp(pub).date()
    matches=set(re.findall(r'\b('+ '|'.join(DAYS)+r')\b',text,re.I))
    if len(matches)==1:
        index=next(i for i,n in enumerate(DAYS) if n.casefold()==next(iter(matches)).casefold())
        return (d-timedelta(days=(d.weekday()-index)%7)).isoformat()
    if not matches and re.search(r'\b'+DAYS[d.weekday()]+r'\b',default_text,re.I):return d.isoformat()
    raise ValueError('EVENT_DATE_UNBOUND')

def practice_day(html, pub, declared):
    # This adapter supports same-day practice lists; older/multiple-day tables
    # need the separate column-aware adapter, not an arbitrary supplied date.
    if declared!=stamp(pub).date().isoformat() or event_day('',pub,default_text=html)!=declared:
        raise ValueError('PRACTICE_DATE_UNBOUND')

PATTERNS=[
 ('PARTICIPATION_LIMIT','LIMITED',r'\b(?:will be on a snap count|will play limited snaps)\b'),
 ('PRACTICE','LP',r'\b(?:was|is) a limited participant\b'),
 ('PRACTICE','FP',r'\b(?:was|is)(?: also)? a full participant\b'),
 ('PRACTICE','DNP',r'\bdid not (?:practice|participate)\b'),
 ('IR','PLACED',r'\bwas placed on Injured Reserve\b'),
 ('IR','ACTIVATED',r'\bwas activated from Injured Reserve\b'),
 ('IR','PRACTICE_WINDOW',r'\b(?:returned to practice|designated to return to practice)\b'),
 ('DESIGNATION','OUT',r'\b(?:was ruled out|is officially OUT)\b'),
 ('DESIGNATION','ACTIVE',r'\b(?:is active|was cleared to play)\b'),
 ('DESIGNATION','INACTIVE',r'\b(?:is inactive|was declared inactive)\b')]

def parse_statements(html, *, url, acquired_at, team, season, week, registry):
    if not authority(url,team):raise ValueError('TEAM_AUTHORITY_UNVERIFIED')
    pub,mod=source_dates(html,url);parser=Article();parser.feed(html);out=[]
    people=[(sid,p.get('full_name') or (p.get('first_name','')+' '+p.get('last_name','')).strip()) for sid,p in registry.items() if p.get('team')==team]
    for text in parser.blocks:
        if text in ('Related Content','Related Links'):break
        for sid,name in people:
            if not name:continue
            match=re.search(r'(?<!\w)'+re.escape(name)+r'(?!\w)',text)
            if not match:continue
            suffix=text[match.start():]
            # Never attach the next player's predicate or the next sentence.
            ends=[m.start() for other,n in people if other!=sid and n for m in re.finditer(re.escape(n),suffix) if m.start()>0]
            if ends:suffix=suffix[:min(ends)]
            suffix=re.split(r'(?<=[.!?])\s+',suffix,maxsplit=1)[0]
            for kind,value,pattern in PATTERNS:
                found=re.search(pattern,suffix,re.I)
                if not found:continue
                if kind=='IR' and value=='PRACTICE_WINDOW' and (not re.search(r'injured reserve|\bIR\b|designated to return',suffix,re.I) or not re.search(r'\b('+ '|'.join(DAYS)+r')\b',suffix,re.I)):continue
                # Negation, conditional and speculative phrases cannot certify status.
                if re.search(r'\b(not|never|may|might|could|if|expected|hope|reportedly)\b',suffix[:found.end()],re.I) and value!='DNP':continue
                try:day=event_day(suffix[found.start():].split(',',1)[0],pub,default_text=html)
                except ValueError:continue
                out.append({'schema':1,'playerId':sid,'team':team,'season':season,'week':week,
                    'kind':kind,'value':value,'eventDate':day,'publishedAt':pub,'modifiedAt':mod,
                    'acquiredAt':acquired_at,'sourceUrl':url,'sourceHash':sha256(html.encode()).hexdigest(),
                    'quality':'OFFICIAL','basis':'SOURCE_EXTRACTED_STATEMENT','evidenceText':suffix})
    return out

def validate_claim(event, html, receipt, registry):
    """Re-extract identity/state/date from bytes; supplied claim never sets truth."""
    pub,mod=source_dates(html,receipt['url'])
    if event.get('publishedAt')!=pub or event.get('modifiedAt',pub)!=mod:raise ValueError('CLAIM_SOURCE_DATE_MISMATCH')
    if not event.get('evidenceText') or event['evidenceText'] not in html:raise ValueError('EVENT_LOCATOR_MISSING')
    candidates=parse_statements(html,url=receipt['url'],acquired_at=receipt['acquiredAt'],team=event['team'],season=event['season'],week=event['week'],registry=registry)
    fields=('playerId','team','kind','value','eventDate','publishedAt')
    matched=[e for e in candidates if all(e[k]==event.get(k) for k in fields) and event['evidenceText'] in e['evidenceText']]
    if len(matched)!=1:raise ValueError('CLAIM_NOT_SEMANTICALLY_BOUND')
    return matched[0]

TEAM_NAMES={'PHI':'PHILADELPHIA EAGLES','TEN':'TENNESSEE TITANS','DEN':'DENVER BRONCOS',
            'NYG':'NEW YORK GIANTS','BAL':'BALTIMORE RAVENS','LAC':'LOS ANGELES CHARGERS',
            'KC':'KANSAS CITY CHIEFS','LAR':'LOS ANGELES RAMS','LA':'LOS ANGELES RAMS','JAX':'JACKSONVILLE JAGUARS','BUF':'BUFFALO BILLS'}

class ReportTables(Article):
    def __init__(self):
        super().__init__();self.tables=[];self.scope=None;self.table=None;self.row=None;self.cell=None;self.content=[]
    def handle_starttag(self,tag,attrs):
        super().handle_starttag(tag,attrs)
        if tag=='table':self.table={'scope':self.scope,'rows':[]}
        if tag=='tr' and self.table is not None:self.row=[]
        if tag in ('th','td') and self.row is not None:self.cell=tag;self.content=[]
    def handle_data(self,data):
        super().handle_data(data)
        if self.cell:self.content.append(data)
    def handle_endtag(self,tag):
        before=len(self.blocks);super().handle_endtag(tag)
        if len(self.blocks)>before:
            text=self.blocks[-1].upper()
            if text in TEAM_NAMES.values() or re.fullmatch(r'[A-Z .-]+(?: INJURY REPORT)?',text) and len(text.split()) >= 2:
                self.scope=text
        if tag==self.cell:
            self.row.append(' '.join(''.join(self.content).split()));self.cell=None
        if tag=='tr' and self.row is not None:
            self.table['rows'].append(self.row);self.row=None
        if tag=='table' and self.table is not None:self.tables.append(self.table);self.table=None

PRACTICES={'DNP':'DNP','LP':'LP','FP':'FP','LIMITED':'LP','FULL':'FP','DID NOT PARTICIPATE':'DNP'}

def official_events(html, *, url, acquired_at, team, season, week, registry):
    """Own-team dated tables, narrow statements and explicit grouped practice lists."""
    if not authority(url,team):raise ValueError('TEAM_AUTHORITY_UNVERIFIED')
    pub,mod=source_dates(html,url);parser=ReportTables();parser.feed(html);events=[];excluded=[]
    def emit(sid,kind,value,day,text,basis):
        events.append({'schema':1,'playerId':sid,'team':team,'season':season,'week':week,
            'kind':kind,'value':value,'eventDate':day,'publishedAt':pub,'modifiedAt':mod,
            'sourceUrl':url,'sourceHash':sha256(html.encode()).hexdigest(),'acquiredAt':acquired_at,
            'quality':'OFFICIAL','basis':basis,'evidenceText':text,
            'practiceReportType':'ESTIMATED' if re.search(r'walk.through|estimated',html,re.I) else 'UNSPECIFIED'})
    for table in parser.tables:
        if table['scope']!=TEAM_NAMES.get(team) or not table['rows']:continue
        header=[x.lower() for x in table['rows'][0]]
        if 'player' not in header:continue
        cols={i:next((d for d in DAYS if x in (d.lower(),d[:3].lower())),None) for i,x in enumerate(header)}
        for row in table['rows'][1:]:
            if len(row)!=len(header):excluded.append({'reason':'TABLE_WIDTH_MISMATCH'});continue
            rawname=row[header.index('player')]
            name=re.sub(r'^(?:[A-Z/]{1,4})\s+','',rawname).rstrip('*^ ')
            try:sid=identity(name,team,registry)
            except ValueError:excluded.append({'name':name,'reason':'AMBIGUOUS_OR_MISSING_IDENTITY'});continue
            observed=[]
            for index,dayname in cols.items():
                value=PRACTICES.get(row[index].upper())
                if not dayname or not value:continue
                day=event_day(dayname,mod)
                # Never interpret a Friday value against a Thursday publication
                # as last Friday: only dates in this report's current week.
                if (stamp(mod).date()-__import__('datetime').date.fromisoformat(day)).days>3:continue
                emit(sid,'PRACTICE',value,day,' | '.join(row),'OFFICIAL_DATED_TABLE')
                injury = row[header.index('injury')] if 'injury' in header else ''
                if re.search(r'\b(rest|not injury related|non-injury)\b',injury,re.I):
                    emit(sid,'PRACTICE_CONTEXT','REST',day,' | '.join(row),'OFFICIAL_DATED_TABLE')
                observed.append(day)
            if 'game status' in header and observed:
                state=row[header.index('game status')].upper()
                if state in ('OUT','DOUBTFUL','QUESTIONABLE','INACTIVE','ACTIVE'):
                    emit(sid,'DESIGNATION',state,max(observed),' | '.join(row),'OFFICIAL_DATED_TABLE')
    scope=None;bullet_day=None
    for text in parser.blocks:
        if text.upper() in TEAM_NAMES.values():scope=text.upper();bullet_day=None;continue
        if text=='Related Content':break
        if scope!=TEAM_NAMES.get(team):continue
        if text in DAYS:bullet_day=event_day(text,mod);continue
        match=re.fullmatch(r'([A-Z/]{1,4}) (.+?) - (.+?) - (DNP|LP|FP)(?:\s*\|\s*Game Status:\s*(.*))?',text)
        if not match or not bullet_day:continue
        try:sid=identity(match[2].rstrip('*^ '),team,registry)
        except ValueError:excluded.append({'name':match[2],'reason':'AMBIGUOUS_OR_MISSING_IDENTITY'});continue
        emit(sid,'PRACTICE',match[4],bullet_day,text,'OFFICIAL_DATED_BULLET')
        if match[5] and match[5].upper() in ('OUT','DOUBTFUL','QUESTIONABLE','INACTIVE','ACTIVE'):
            emit(sid,'DESIGNATION',match[5].upper(),bullet_day,text,'OFFICIAL_DATED_BULLET')
    events.extend(parse_statements(html,url=url,acquired_at=acquired_at,team=team,season=season,week=week,registry=registry))
    people=[(sid,p.get('full_name','')) for sid,p in registry.items() if p.get('team')==team]
    pending=None
    for text in parser.blocks:
        if text=='Related Content':break
        # Explicit group-level predicate. Names, day and status share same
        # sentence, or immediately follow a colon-labelled practice group.
        header=re.search(r'players practicing (limited|full) (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday):$',text,re.I)
        if header:pending=('LP' if header[1].lower()=='limited' else 'FP',event_day(header[2],pub));continue
        if pending:
            value,day=pending;pending=None;names_text=text
        else:
            group=re.search(r'\ball (did not participate|participated fully|were limited)\b',text,re.I)
            if not group:continue
            try:day=event_day(text,pub)
            except ValueError:continue
            value={'did not participate':'DNP','participated fully':'FP','were limited':'LP'}[group[1].lower()]
            names_text=text[:group.start()]
        for sid,name in people:
            if name and re.search(r'(?<!\w)'+re.escape(name)+r'(?!\w)',names_text):emit(sid,'PRACTICE',value,day,text,'OFFICIAL_EXPLICIT_GROUP')
    if not events:raise ValueError('NO_SUPPORTED_OFFICIAL_RECORDS')
    return {'events':events,'exclusions':excluded}
