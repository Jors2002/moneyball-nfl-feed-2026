// Private runtime adapter. No league ID, folder ID or strategy lives in this file.
// All HTTP operations are read-only. Private archives stay in the supplied Drive folder.
function mb9WeekSnapshot_(league, rosters, matchups, nfl, week, at, closure, transactions) {
  const positions=['QB','RB','RB','WR','WR','TE','WRRB_FLEX','K','DEF'];
  if (!Number.isInteger(week)||week<1||week>14||String(league.season)!==String(nfl.season)||
      JSON.stringify((league.roster_positions||[]).filter(s=>s!=='BN'))!==JSON.stringify(positions)||
      rosters.length!==10||matchups.length!==10||!Number.isFinite(Date.parse(at)))
    throw Error('Invalid regular-season snapshot contract');
  const ids=new Set(rosters.map(x=>x.roster_id));
  if(ids.size!==10||new Set(matchups.map(x=>x.roster_id)).size!==10||matchups.some(x=>!ids.has(x.roster_id)))
    throw Error('Roster identity mismatch');
  if(closure&&(closure.week!==week||closure.status!=='CONFIRMED_FINAL'||!closure.source||
      !Number.isFinite(Date.parse(closure.observed_at))||Date.parse(closure.observed_at)>Date.parse(at)))
    throw Error('Invalid closure evidence');
  const num=x=>typeof x==='number'&&Number.isFinite(x);
  const pairs={};
  matchups.forEach(m=>{
    if(!Number.isInteger(m.matchup_id)||!num(m.points)||!Array.isArray(m.starters)||m.starters.length!==9||
        !Array.isArray(m.players)||m.custom_points!=null&&!num(m.custom_points))
      throw Error('Invalid matchup');
    const filled=m.starters.filter(id=>id!==null&&id!=='0');
    if(new Set(filled).size!==filled.length||filled.some(id=>!m.players.includes(id))) throw Error('Starter membership');
    if(m.starters_points!=null&&(!Array.isArray(m.starters_points)||m.starters_points.length!==9))
      throw Error('Invalid starter points');
    const points=m.starters.map((id,i)=>{
      const v=Array.isArray(m.starters_points)?m.starters_points[i]:(m.players_points||{})[id];
      return num(v)?v:null;
    });
    const individual={};
    m.players.forEach(id=>{const v=(m.players_points||{})[id]; individual[id]=num(v)?v:null;});
    const mismatches=m.starters.filter((id,i)=>num(individual[id])&&num(points[i])&&Math.abs(individual[id]-points[i])>.005);
    const delta=points.every(num)&&!mismatches.length?points.reduce((a,b)=>a+b,0)-m.points:null;
    const row={roster_id:m.roster_id,api_points:m.points,custom_points:m.custom_points==null?null:m.custom_points,
      effective_points:m.custom_points==null?m.points:m.custom_points,starters:m.starters,players:m.players,
      individual_points:individual,starter_points:points,starter_sum_delta:delta,
      individual_status:mismatches.length?'DISCREPANCY':delta===null?'INCOMPLETE':Math.abs(delta)<=.005?'MATCH':'DISCREPANCY'};
    (pairs[m.matchup_id]||(pairs[m.matchup_id]=[])).push(row);
  });
  if(Object.keys(pairs).length!==5||Object.values(pairs).some(p=>p.length!==2))throw Error('Five matchup pairs required');
  const standings=rosters.map(r=>{
    const s=r.settings||{};
    const integer=x=>Number.isInteger(x)&&x>=0;
    if(!integer(s.wins)||!integer(s.losses)||s.ties!=null&&!integer(s.ties))throw Error('Invalid standings');
    const score=(x,y)=>integer(x)&&integer(y)&&y<100?x+y/100:null;
    return {roster_id:r.roster_id,wins:s.wins,losses:s.losses,ties:s.ties||0,
      games_counted:s.wins+s.losses+(s.ties||0),pf:score(s.fpts,s.fpts_decimal),
      pa:score(s.fpts_against,s.fpts_against_decimal),waiver_position:s.waiver_position==null?null:s.waiver_position};
  });
  return {schemaVersion:1,season:Number(league.season),week:week,nfl_week:nfl.week,observed_at:at,
    closure_status:closure?'FINAL_ASSERTED_BY_CALLER':'PROVISIONAL',closure_evidence:closure||null,
    matchups:pairs,official_standings:standings,
    standings_coverage:standings.every(x=>x.games_counted===week)?'ALL_AT_REQUESTED_WEEK':'DIFFERENT_OR_MIXED_WEEK',
    scoring_settings:league.scoring_settings||null,league_settings:league.settings||null,transactions:transactions||null};
}

function mb9ReadLeagueWeek_(leagueId,week,closure) {
  if(!/^\d+$/.test(String(leagueId)))throw Error('Invalid league ID');
  const root='https://api.sleeper.app/v1/',path='league/'+leagueId;
  const endpoints=[path,path+'/rosters',path+'/matchups/'+week,'state/nfl',path+'/transactions/'+week];
  const responses=UrlFetchApp.fetchAll(endpoints.map(e=>({url:root+e,muteHttpExceptions:true})));
  const data=responses.map((r,i)=>{
    if(r.getResponseCode()!==200)throw Error('Sleeper HTTP '+r.getResponseCode()+' endpoint '+i);
    return JSON.parse(r.getContentText());
  });
  if(String(data[0].league_id)!==String(leagueId))throw Error('Wrong league response');
  return mb9WeekSnapshot_(data[0],data[1],data[2],data[3],week,new Date().toISOString(),closure,data[4]);
}

// Append a content-addressed JSON file; do not overwrite corrections or share files.
function mb9ArchiveLeagueWeek_(leagueId,folderId,week,closure) {
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(10000))throw Error('Moneyball script busy');
  try {
    const s=mb9ReadLeagueWeek_(leagueId,week,closure);
    const folder=DriveApp.getFolderById(folderId);
    const access=String(folder.getSharingAccess());
    if(access!=='PRIVATE')throw Error('Archive destination must be private; sharing not verified');
    const payload=JSON.stringify(s,null,2);
    const hash=Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,payload,Utilities.Charset.UTF_8)
      .map(x=>('0'+((x+256)%256).toString(16)).slice(-2)).join('');
    const name='MONEYBALL_RESULTADOS_'+s.season+'_S'+week+'_'+hash.slice(0,20)+'.json';
    const prior=folder.getFilesByName(name);
    let file;
    if(prior.hasNext()){
      file=prior.next();
      if(prior.hasNext()||file.getBlob().getDataAsString('UTF-8')!==payload)throw Error('Archive integrity conflict');
    } else file=folder.createFile(name,payload,'application/json');
    if(file.getBlob().getDataAsString('UTF-8')!==payload)throw Error('Archive readback failed');
    Logger.log('MONEYBALL_RESULTADOS ARCHIVED '+file.getId()+' week='+week+
      ' '+s.closure_status+' standings='+s.standings_coverage);
    return s;
  } finally {lock.releaseLock();}
}
if(typeof module!=='undefined')module.exports={mb9WeekSnapshot_};
