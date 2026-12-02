/** Private BRR K/DEF shadow model. No league identifiers or private data in this file.
 * Predict actual Sleeper points from prior completed scheduled games. K rows
 * must reconcile distance/PAT scoring against observed points. DST uses observed
 * points, NOT a claim of play-by-play component reconciliation.
 * Retrospective chronological replay, not an as-issued prospective benchmark.
 */
const MBST_VERSION=1;
const MBST_MODELS=['season','recent','matchup','events'];
const MBST_FG=['0_19','20_29','30_39','40_49','50_59','60_'];
const MBST_TEAMS='ARI ATL BAL BUF CAR CHI CIN CLE DAL DEN DET GB HOU IND JAX KC LAC LAR LV MIA MIN NE NO NYG NYJ PHI PIT SEA SF TB TEN WAS'.split(' ');
function mbstNum_(x){return typeof x==='number'&&Number.isFinite(x);}
function mbstTeam_(x){return ({LA:'LAR',JAC:'JAX',WSH:'WAS',OAK:'LV',SD:'LAC',STL:'LAR'})[x]||x;}
function mbstMean_(xs){return xs.length?xs.reduce((s,x)=>s+x,0)/xs.length:null;}
function mbstCsv_(text,parse,required){
 const table=parse(text),head=table.shift();mbccAssert_(head&&new Set(head).size===head.length&&required.every(k=>head.includes(k)),'K/DEF: columnas de fuente incompletas.');
 return table.filter(r=>r.some(x=>x!=='')).map(r=>{mbccAssert_(r.length===head.length,'Fila CSV incompleta.');return Object.fromEntries(head.map((k,i)=>[k,r[i]]));});
}
function mbstCount_(x){return typeof x==='string'&&/^\d+(?:\.0+)?$/.test(x)&&Number.isSafeInteger(Number(x))?Number(x):null;}
function mbstRules_(s){
 const keys=MBST_FG.map(k=>'fgm_'+(k==='60_'?'60p':k)).concat(['fgmiss','xpm','xpmiss','sack','int','fum_rec','ff','def_td','safe','blk_kick','pts_allow_0','pts_allow_1_6','pts_allow_7_13','pts_allow_14_20','pts_allow_21_27','pts_allow_28_34','pts_allow_35p']);
 mbccAssert_(s&&keys.every(k=>mbstNum_(s[k]))&&Object.values(s).every(mbstNum_),'K/DEF: scoring incompleto.');
 return JSON.stringify(Object.entries(s).sort(([a],[b])=>a.localeCompare(b)));
}
function mbstKick_(r,scoring){
 const made=MBST_FG.map(k=>mbstCount_(r['fg_made_'+k])),att=mbstCount_(r.fg_att),fg=mbstCount_(r.fg_made),pat=mbstCount_(r.pat_att),xp=mbstCount_(r.pat_made);
 if([...made,att,fg,pat,xp].some(x=>x===null)||made.reduce((s,x)=>s+x,0)!==fg||fg>att||xp>pat||att+pat===0)return null;
 const fgPoints=made.reduce((s,x,i)=>s+x*scoring['fgm_'+(MBST_FG[i]==='60_'?'60p':MBST_FG[i])],0)+(att-fg)*scoring.fgmiss,patPoints=xp*scoring.xpm+(pat-xp)*scoring.xpmiss;
 return {points:fgPoints+patPoints,fgPoints,patPoints,fgAttempts:att,fgMade:fg,patAttempts:pat,patMade:xp,byDistance:made};
}
function mbstIdentity_(rows){
 const f=new Map(),inv=new Map();for(const r of rows){const g=r.gsis_id,s=r.sleeper_id;if(!/^00-\d+$/.test(g)||!/^\d+$/.test(s))continue;if(!f.has(g))f.set(g,new Set());f.get(g).add(s);if(!inv.has(s))inv.set(s,new Set());inv.get(s).add(g);}
 return new Map([...f].filter(([g,v])=>v.size===1&&inv.get([...v][0]).size===1).map(([g,v])=>[g,[...v][0]]));
}
function mbstSchedule_(rows,season,week){
 const by=new Map(),teams=new Set();
 for(const r of rows){if(Number(r.season)!==season||r.game_type!=='REG')continue;const w=Number(r.week),h=mbstTeam_(r.home_team),a=mbstTeam_(r.away_team);if(!Number.isInteger(w)||w<1||w>18||!MBST_TEAMS.includes(h)||!MBST_TEAMS.includes(a)||a===h)throw Error('Calendario inválido.');
  teams.add(h);teams.add(a);for(const [t,o] of [[h,a],[a,h]]){const key=w+'|'+t;mbccAssert_(!by.has(key),'Calendario duplicado.');by.set(key,{opponent:o,completed:mbstCount_(r.home_score)!==null&&mbstCount_(r.away_score)!==null});}}
 mbccAssert_(teams.size===32&&[...by.keys()].filter(k=>k.startsWith(week+'|')).length>=26,'Calendario insuficiente.');
 return by;
}
function mbstScores_(weeks,rosterCount){
 const result=new Map();
 for(const [w,ms] of weeks){mbccAssert_(Array.isArray(ms)&&ms.length===rosterCount&&new Set(ms.map(m=>m.roster_id)).size===rosterCount,'Semana Sleeper incompleta: '+w);
  const points=new Map();
  for(const m of ms){mbccAssert_(m.players_points&&typeof m.players_points==='object'&&Array.isArray(m.players),'Faltan puntos históricos.');
   for(const id of m.players){if(!Object.prototype.hasOwnProperty.call(m.players_points,id))continue;const v=m.players_points[id];if(!mbstNum_(v))continue;mbccAssert_(!points.has(id)||points.get(id)===v,'Puntuaciones contradictorias.');points.set(id,v);}}
  result.set(w,points);
 }return result;
}
function mbstObservations_(scores,kickers,schedule,cutoff,scoring){
 const out=[],recon={matched:0,mismatched:0,unmapped:0},keyed=new Map(),latest=new Map();
 for(const r of kickers){if(r.week>cutoff)continue;const key=r.week+'|'+r.id;mbccAssert_(!keyed.has(key),'Kicker semana duplicado.');keyed.set(key,r);if(!latest.has(r.id)||latest.get(r.id).week<r.week)latest.set(r.id,r);}
 for(const [w,ps] of scores){if(w>cutoff)continue;for(const [id,actual] of ps){
   if(MBST_TEAMS.includes(mbstTeam_(id))&&/^[A-Z]+$/.test(id)){const team=mbstTeam_(id),g=schedule.get(w+'|'+team);if(g&&g.completed)out.push({week:w,id,position:'DEF',team,opponent:g.opponent,actual});continue;}
   if(!latest.has(id))continue;
   const r=keyed.get(w+'|'+id);if(!r||!r.event){recon.unmapped++;continue;}const g=schedule.get(w+'|'+r.team);if(!g||!g.completed||g.opponent!==r.opponent){recon.unmapped++;continue;}
   if(Math.abs(r.event.points-actual)>.00001){recon.mismatched++;continue;}
   recon.matched++;out.push({week:w,id,position:'K',team:r.team,opponent:g.opponent,actual,event:r.event});
 }}
 return {rows:out,latest,recon};
}
function mbstPredict_(history,pos,id,opponent,week,ctx){
 const pool=history.filter(r=>r.position===pos&&r.week<week),own=pool.filter(r=>r.id===id).sort((a,b)=>a.week-b.week);
 if(own.length<4||pool.length<20)return null;
 const avg=mbstMean_(pool.map(r=>r.actual)),recent=own.slice(-4),opp=pool.filter(r=>r.opponent===opponent);
 const season=(own.reduce((s,r)=>s+r.actual,0)+3*avg)/(own.length+3);
 const rec=(recent.reduce((s,r)=>s+r.actual,0)+2*avg)/(recent.length+2);
 const effect=opp.length?(opp.reduce((s,r)=>s+r.actual-avg,0)/(opp.length+6)):0;
 const ev=mbstEventEstimate_(pool,own,recent,opp,pos,id,opponent,week,rec,ctx);
 return {components:{season:season,recent:rec,matchup:rec+.5*effect,events:ev.points},eventStatus:ev.status,sample:own.length,opponentSample:opp.length,
   recentActual:recent.map(r=>({week:r.week,points:r.actual})),opportunity:pos==='K'?{fgAttempts:mbstMean_(recent.map(r=>r.event.fgAttempts)),patAttempts:mbstMean_(recent.map(r=>r.event.patAttempts)),fgRate:recent.reduce((s,r)=>s+r.event.fgAttempts,0)>0?recent.reduce((s,r)=>s+r.event.fgMade,0)/recent.reduce((s,r)=>s+r.event.fgAttempts,0):null}:null};
}
function mbstWeights_(errors,pos,week){
 const e=errors.filter(r=>r.position===pos&&r.week<week&&r.week>=week-8);
 const weeks=[...new Set(e.map(r=>r.week))];
 if(weeks.length<3)return Object.fromEntries(MBST_MODELS.map(k=>[k,1/MBST_MODELS.length]));
 const losses=MBST_MODELS.map(k=>mbstMean_(weeks.map(w=>mbstMean_(e.filter(r=>r.week===w).map(r=>Math.abs(r.components[k]-r.actual))))));
 const min=Math.min(...losses),exp=losses.map(x=>Math.exp(-(x-min)/2)),sum=exp.reduce((a,b)=>a+b,0);
 return Object.fromEntries(MBST_MODELS.map((k,i)=>[k,.25/MBST_MODELS.length+.75*exp[i]/sum]));
}
function mbstBlend_(p,w){return MBST_MODELS.reduce((s,k)=>s+p.components[k]*w[k],0);}
function mbstReplay_(rows,cutoff,ctx){
 const errors=[];
 for(let w=1;w<=cutoff;w++){const batch=[];for(const r of rows.filter(x=>x.week===w)){const p=mbstPredict_(rows,r.position,r.id,r.opponent,w,ctx);if(!p)continue;const weights=mbstWeights_(errors,r.position,w);batch.push({week:w,position:r.position,actual:r.actual,components:p.components,adaptive:mbstBlend_(p,weights)});}errors.push(...batch);}
 return errors;
}
function mbstPointAccuracy_(actual,predicted){
 mbccAssert_(Array.isArray(actual)&&Array.isArray(predicted)&&actual.length===predicted.length&&actual.every(mbstNum_)&&predicted.every(mbstNum_),'Target85: resultados no conciliados.');
 const errors=actual.map((v,i)=>Math.abs(v-predicted[i])),hits=Object.fromEntries([3,5,7].map(t=>[String(t),errors.filter(x=>x<=t).length]));
 return {n:errors.length,hits,rates:Object.fromEntries(Object.entries(hits).map(([k,v])=>[k,errors.length?v/errors.length:null])),goal_met_on_sample:errors.length?hits['5']/errors.length>.85:null};
}
function mbstMetrics_(errors,position){
 const e=errors.filter(r=>r.position===position),models=[...MBST_MODELS,'adaptive'],values=k=>e.map(r=>k==='adaptive'?r.adaptive:r.components[k]);
 return {n:e.length,weeks:new Set(e.map(r=>r.week)).size,mae:Object.fromEntries(models.map(k=>[k,mbstMean_(e.map(r=>Math.abs((k==='adaptive'?r.adaptive:r.components[k])-r.actual)))])),
 pointAccuracy:Object.fromEntries(models.map(k=>[k,mbstPointAccuracy_(e.map(r=>r.actual),values(k))])),basis:'OBSERVED_SLEEPER_ROSTERED_RETROSPECTIVE'};
}
/** Calibrate on observed BRR outcomes only. No new source calls, no forecast changes. */
function mbstPrecisionQuantile_(xs,q){
 const a=xs.slice().sort((x,y)=>x-y),i=(a.length-1)*q,j=Math.floor(i);
 return a[j]+(a[Math.min(j+1,a.length-1)]-a[j])*(i-j);
}
function mbstPrecision_(errors){
 const levels=[40,50,60,65,70,75,80,85,90,95],methods=['symmetric','signed','conditional'],out={};
 for(const pos of ['K','DEF']){
  const rows=errors.filter(x=>x.position===pos&&mbstNum_(x.actual)&&mbstNum_(x.adaptive)),metrics={};
  for(const method of methods){
   const results=[];
   for(const w of [...new Set(rows.map(x=>x.week))].sort((a,b)=>a-b)){
    const past=rows.filter(x=>x.week<w&&x.week>=w-8);
    if(past.length<30)continue;
    const cut=mbstPrecisionQuantile_(past.map(x=>x.adaptive),.5);
    for(const r of rows.filter(x=>x.week===w)){
     const cohort=past.filter(x=>(x.adaptive>=cut)===(r.adaptive>=cut)),src=method==='conditional'&&cohort.length>=30?cohort:past,e=src.map(x=>x.actual-x.adaptive);
     const q=p=>mbstPrecisionQuantile_(e,p),median=method==='symmetric'?r.adaptive:r.adaptive+q(.5),ranges={};let wis=.5*Math.abs(r.actual-median);
     for(const l of levels){
      const a=(1-l/100)/2,abs=e.map(Math.abs).sort((x,y)=>x-y),radius=abs[Math.min(abs.length,Math.ceil((abs.length+1)*l/100))-1];
      const lo=method==='symmetric'?r.adaptive-radius:r.adaptive+q(a),hi=method==='symmetric'?r.adaptive+radius:r.adaptive+q(1-a);
      const score=hi-lo+Math.max(lo-r.actual,r.actual-hi,0)/a;
      ranges[l]={hit:lo<=r.actual&&r.actual<=hi?1:0,width:hi-lo,score};wis+=a*score;
     }
     results.push({wis:wis/(levels.length+.5),ranges});
    }
   }
   metrics[method]={n:results.length,wis:mbstMean_(results.map(r=>r.wis)),
      levels:Object.fromEntries(levels.map(l=>[String(l),{coverage:mbstMean_(results.map(r=>r.ranges[l].hit)),width:mbstMean_(results.map(r=>r.ranges[l].width)),score:mbstMean_(results.map(r=>r.ranges[l].score))}]))};
  }
  out[pos]=metrics;
 }
 return {status:'RETROSPECTIVE_RESEARCH_ONLY',decisionAuthorized:false,basis:'OBSERVED_SLEEPER_ROSTERED_RETROSPECTIVE',minimumPriorCases:30,byPosition:out};
}
function mbstForecast_(obs,schedule,week,ctx){
 const errors=mbstReplay_(obs.rows,week-1,ctx),out={};
 const candidates=new Map(MBST_TEAMS.map(t=>[t,{position:'DEF',team:t}]));
 for(const [id,r] of obs.latest)if(r.week>=week-3)candidates.set(id,{position:'K',team:r.team,name:r.name});
 for(const [id,p] of candidates){const g=schedule.get(week+'|'+p.team);
   if(!g){out[id]={...p,state:'BYE_OR_SCHEDULE_UNVERIFIED',points:null};continue;}
   const estimate=mbstPredict_(obs.rows,p.position,id,g.opponent,week,ctx);
   if(!estimate){out[id]={...p,state:'INSUFFICIENT_HISTORY',opponent:g.opponent,points:null};continue;}
   const weights=mbstWeights_(errors,p.position,week),points=mbstBlend_(estimate,weights),res=errors.filter(r=>r.position===p.position&&r.week>=week-8).map(r=>Math.abs(r.actual-r.adaptive)).sort((a,b)=>a-b);
   const radius=res.length>=30?res[Math.min(res.length-1,Math.ceil(.8*(res.length+1))-1)]:null;
   out[id]={...p,...estimate,weights,points,opponent:g.opponent,state:'CONDITIONAL_REFERENCE_ONLY',interval80:radius===null?null:[points-radius,points+radius],availability:'UNVERIFIED',decisionAuthorized:false};
 }return {byId:out,metrics:{K:mbstMetrics_(errors,'K'),DEF:mbstMetrics_(errors,'DEF')},reconciliation:obs.recon,precisionResearch:mbstPrecision_(errors)};
}
function mbstFetch_(url){const r=UrlFetchApp.fetch(url,{muteHttpExceptions:true,followRedirects:true});mbccAssert_(r.getResponseCode()===200,'K/DEF fuente no disponible: '+url.split('/').pop());return {text:r.getContentText('UTF-8'),hash:mbccHash_(r.getContent())};}
function mbstPrivateFile_(name,create){
 const folder=mbccAuditFolder_(create);if(!folder)return null;const it=folder.getFilesByName(name),f=it.hasNext()?it.next():null;mbccAssert_(!it.hasNext(),'Archivo K/DEF duplicado.');
 if(f)mbccAssert_(f.getSharingAccess()===DriveApp.Access.PRIVATE&&f.getEditors().length===0&&f.getViewers().length===0,'Archivo K/DEF no privado.');
 return {folder,f};
}
function actualizarModelosKDEF(){
 mbccOwner_();const lock=LockService.getScriptLock();mbccAssert_(lock.tryLock(10000),'K/DEF ocupado.');
 try{
 const c=mbccConfig_(),leagueId=String(c.specialTeamsLeagueId||'');mbccAssert_(/^\d{15,25}$/.test(leagueId),'Configura specialTeamsLeagueId en Config.gs.');
 const a=mbccLoad_(),radar=JSON.parse(DriveApp.getFileById(c.radarFileId).getBlob().getDataAsString('UTF-8')),week=a.week,season=Number(c.specialTeamsSeason||2026);
 mbccAssert_(['REFERENCIAS_CONDICIONALES','REVISAR_BLOQUEOS'].includes(a.gate)&&radar.week===week&&radar.previousWeek===week-1&&radar.observedAt===a.observedAt,'Semana, radar o ventana no verificados.');
 const base='https://api.sleeper.app/v1/league/'+leagueId,league=JSON.parse(mbstFetch_(base).text),state=JSON.parse(mbstFetch_('https://api.sleeper.app/v1/state/nfl').text);
 const rules=mbstRules_(radar.scoring_settings);
 mbccAssert_(String(league.league_id)===leagueId&&Number(league.season)===season&&mbstRules_(league.scoring_settings)===rules&&state.week===week&&Number(state.season)===season,'League, scoring o semana no coinciden.');
 const current=JSON.parse(mbstFetch_(base+'/rosters').text);const norm=x=>JSON.stringify(x.map(t=>t.roster_id).sort((a,b)=>a-b));
 mbccAssert_(current.length===10&&new Set(current.map(t=>t.roster_id)).size===10&&norm(current)===norm(radar.teams),'Cobertura de liga cambió; refresca radar.');
 const responses=UrlFetchApp.fetchAll(Array.from({length:week-1},(_,i)=>({url:base+'/matchups/'+(i+1),muteHttpExceptions:true})));
 const weeks=responses.map((r,i)=>{mbccAssert_(r.getResponseCode()===200,'Historial no disponible S'+(i+1));const rows=JSON.parse(r.getContentText());mbccAssert_(Array.isArray(rows)&&norm(rows)===norm(current),'Roster histórico incompatible S'+(i+1));return [i+1,rows];});
 const root='https://github.com/nflverse/nflverse-data/releases/download/',s=mbstFetch_('https://raw.githubusercontent.com/nflverse/nfldata/master/data/games.csv'),k=mbstFetch_(root+'stats_player/stats_player_week_'+season+'.csv'),x=mbstFetch_('https://raw.githubusercontent.com/dynastyprocess/data/master/files/db_playerids.csv');
 const parse=t=>Utilities.parseCsv(t),scheduleRows=mbstCsv_(s.text,parse,['season','week','game_type','home_team','away_team','home_score','away_score','gameday','gametime']),schedule=mbstSchedule_(scheduleRows,season,week),identity=mbstIdentity_(mbstCsv_(x.text,parse,['gsis_id','sleeper_id']));
 const kickers=mbstCsv_(k.text,parse,['season','week','season_type','position','player_id','team','opponent_team','player_display_name','fg_att','fg_made','pat_att','pat_made',...MBST_FG.map(q=>'fg_made_'+q)]).filter(r=>Number(r.season)===season&&r.season_type==='REG'&&r.position==='K'&&Number(r.week)<week&&identity.has(r.player_id)).map(r=>({id:identity.get(r.player_id),name:r.player_display_name,week:Number(r.week),team:mbstTeam_(r.team),opponent:mbstTeam_(r.opponent_team),event:mbstKick_(r,radar.scoring_settings)}));
 const ctx=mbstDefenseContext_(season,week,schedule,radar.scoring_settings),scores=mbstScores_(weeks,radar.teams.length),obs=mbstObservations_(scores,kickers,schedule,week-1,radar.scoring_settings);
 const kickerIds=[...obs.latest.keys()].sort(),previousScoreHash=mbst2Previous_(scores,kickerIds,week),modelHash=mbst2ModelHash_();
 mbccAssert_(previousScoreHash===mbst2RadarPrevious_(radar,kickerIds,week),'Corrección histórica pendiente de radar.');
 const materialHash=mbst2Deps_({season,week,scoringRules:rules,scheduleRows:mbst2ScheduleMaterial_(scheduleRows,season,week),observations:obs.rows,latest:obs.latest,reconciliation:obs.recon,contextRows:ctx.rows,contextStatus:ctx.status,model:modelHash,previousScoreHash});
 const sourceHashes={schedule:s.hash,kicker:k.hash,crosswalk:x.hash,defenseContext:ctx.hash},state0=mbst2RecoverState_(),kick=Date.parse(a.kickoff);
 const ownKick=mbst2EarliestKick_(scheduleRows,season,week);mbccAssert_(ownKick===kick,'Calendario K/DEF y feed difieren en primer kickoff.');
 const plan=mbst2Plan_(state0,materialHash,Date.now(),kick);
 const reread=()=>{const latestRadar=JSON.parse(DriveApp.getFileById(c.radarFileId).getBlob().getDataAsString('UTF-8'));const stamp=Date.parse(latestRadar.observedAt);mbccAssert_(Number.isFinite(stamp)&&stamp<=Date.now()&&Date.now()-stamp<=3*3600000&&latestRadar.week===week&&latestRadar.previousWeek===week-1&&mbstRules_(latestRadar.scoring_settings)===rules&&norm(latestRadar.teams)===norm(current)&&mbst2RadarPrevious_(latestRadar,kickerIds,week)===previousScoreHash,'Radar cambió materialmente durante verificación; repetir mantenimiento.');};
 if(plan==='REVERIFY'){reread();mbst2WriteState_(mbst2Seal_(state0.record,new Date().toISOString(),sourceHashes));console.log('MBST MATERIAL REVERIFIED | S'+week+' | pronóstico original preservado');return;}
 if(plan==='ARCHIVE_ONLY'){reread();if(state0)mbst2WriteState_(mbst2Seal_(state0.record,state0.verifiedAt,state0.sourceHashes,'MATERIAL_CHANGED_AFTER_KICKOFF'));console.log('MBST ARCHIVE ONLY | no se emite pronóstico post-kickoff');return;}
 const forecast=mbstForecast_(obs,schedule,week,ctx);
 reread();
 const record={schemaVersion:MBST_VERSION,season,week,asOfWeek:week-1,generatedAt:new Date().toISOString(),referenceVintage:a.sourceVintage,scoringHash:mbccAuditHash_(rules),sourceHashes,defenseContextStatus:ctx.status,materialHash,modelHash,previousScoreHash,kickerIds,earliestKickoff:a.kickoff,...forecast,authorization:false,scope:'RECONCILED_K_OBSERVED_DST_SHADOW',limitations:['DST historical Sleeper points, no component reconciliation. Historical rules not independently archived. K only reconciled observed games with attempts; selection bias. Team from recent stats, not verified current medical/role status. Retrospective replay, not prospectively issued forecasts.']};
 mbccAssert_(record.metrics.K.n>0&&record.metrics.DEF.n>0&&Date.now()<kick,'Muestra insuficiente o kickoff alcanzado.');
 const sealed={...record,recordHash:mbccAuditHash_(record)};
 mbst2WriteState_(mbst2Seal_(sealed,new Date().toISOString(),sourceHashes));
 console.log('MBST MATERIAL RECALCULATED | S'+week+' | K pares '+record.metrics.K.n+' | DEF pares '+record.metrics.DEF.n+' | sin autorización');
 }finally{lock.releaseLock();}
}
function mbstLoad_(a,radar,allowLate=false){
 const state=mbst2ReadState_();
 if(!state)return {status:'PENDING',reason:'Primera verificación material K/DEF pendiente; archivo anterior preservado.'};
 const r=state.record,c=mbccConfig_(),week=a.week;
 return mbst2Classify_(state,{season:Number(c.specialTeamsSeason||2026),week,scoringHash:mbccAuditHash_(mbstRules_(radar.scoring_settings)),modelHash:mbst2ModelHash_(),previousScoreHash:mbst2RadarPrevious_(radar,r.kickerIds||[],week),kickoff:a.kickoff,observedAt:radar.observedAt,gate:a.gate,allowLate},Date.now());
}

/** Additive optimization: all known K/DST choices x offensive sets.
 * No win probability; offense and special teams use different scoring bases.
 */
function mbstFull_(a,solve){
 const m=a.specialTeams||{},r=solve(a,{},[]),missing=[],excluded=[],groups={K:[],DEF:[]};
 if(m.status!=='SHADOW')return {status:'PENDING',reason:m.reason||'Sin modelos K/DEF vigentes.'};
 for(const p of a.rows){
  const v=m.byId[p.id],pos=['K','DEF'].includes(p.position)?p.position:v?.position;
  if(p.slot==='IR'||p.state==='IR'||p.state==='EXCLUDED_BYE'){excluded.push(p.name);continue;}
  if(!['K','DEF'].includes(pos))continue;
  if(v?.state==='BYE_OR_SCHEDULE_UNVERIFIED'){missing.push(p.name+' (bye/calendario sin confirmar)');continue;}
  if(!v||v.position!==pos||v.state!=='CONDITIONAL_REFERENCE_ONLY'||!mbstNum_(v.points)||v.decisionAuthorized!==false){missing.push(p.name);continue;}
  groups[pos].push({id:p.id,name:p.name,points:v.points,opponent:v.opponent,interval80:v.interval80,sample:v.sample,opportunity:v.opportunity,eventStatus:v.eventStatus});
 }
 for(const p of a.rows)if(p.position==='N/D'&&p.slot!=='IR'&&!m.byId[p.id])missing.push(p.name+' (posición sin verificar)');
 for(const pos of ['K','DEF'])groups[pos].sort((x,y)=>y.points-x.points||x.id.localeCompare(y.id));
 if(!r.central||!groups.K.length||!groups.DEF.length)return {status:'INCOMPLETE',reason:'No hay nueve posiciones con referencias utilizables.',groups,missing,excluded};
 const k=groups.K[0],def=groups.DEF[0],off=r.central.totals.adaptive,ownK=groups.K.find(x=>a.rows.some(p=>p.id===x.id&&p.slot==='K')),ownD=groups.DEF.find(x=>a.rows.some(p=>p.id===x.id&&p.slot==='DEF'));
 const gm=a.gmReview?.status==='CONDITIONAL_GM_REVIEW'?a.gmReview.lineup:null;
 const gmK=gm&&groups.K.find(x=>x.id===gm[7]),gmD=gm&&groups.DEF.find(x=>x.id===gm[8]),gmOff=gm&&gm.slice(0,7).map(id=>a.rows.find(p=>p.id===id)?.adaptive);
 const gmTotal=gmK&&gmD&&gmOff.every(mbstNum_)?gmOff.reduce((s,x)=>s+x,0)+gmK.points+gmD.points:null;
 return {status:'CONDITIONAL_MIXED_SCORING',authorization:false,groups,missing:[...new Set([...missing,...r.missing.filter(x=>!/fijo no verificable/.test(x))])],excluded,
  combinations:r.count*groups.K.length*groups.DEF.length,offense:off,k,def,total:off+k.points+def.points,
  actual:r.current&&ownK&&ownD?r.current.adaptive+ownK.points+ownD.points:null,gmTotal,
  assignment:[...r.central.assignment,{slot:'K',id:k.id,name:k.name},{slot:'DEF',id:def.id,name:def.name}]};
}
function mbstFullHtml_(a){
 const esc=mbccEsc_,fmt=mbccFmt_,f=mbstFull_(a,mbccOptimizer_),m=a.specialTeams||{};
 const cards=f.groups?['K','DEF'].map(pos=>'<article class="ux-mini"><h3>'+pos+'</h3>'+ (f.groups[pos].map(p=>'<div class="mb31-bar-label"><strong>'+esc(p.name)+'</strong><b>'+fmt(p.points)+'</b></div><small>vs. '+esc(p.opponent)+' · '+esc(p.sample)+' juegos observados</small><small> · '+esc(p.eventStatus||'')+'</small><p></p>').join('')||'<p>Sin referencias verificadas.</p>')+'</article>').join(''):'';
 const metrics=m.metrics?'<details><summary>Pruebas históricas del modelo K/DEF</summary><p>K: '+esc(m.metrics.K.n)+' pares, error absoluto medio '+fmt(m.metrics.K.mae.adaptive)+' pts. DEF: '+esc(m.metrics.DEF.n)+' pares, error absoluto medio '+fmt(m.metrics.DEF.mae.adaptive)+' pts. K conciliados '+esc(m.reconciliation.matched)+'; discrepancias excluidas '+esc(m.reconciliation.mismatched)+'.</p><p>Replay retrospectivo; no prueba prospectiva ni superioridad frente al mercado.</p></details>':'';
 return '<section class="mbst-full"><h2>Equipo completo · K y DEF</h2><p class="muted">Referencias especializadas, no confirmación médica ni de disponibilidad.</p>'+(f.total!==undefined?'<div class="mb31-total"><strong>'+fmt(f.total)+'</strong><small>máximo matemático de referencias mixtas</small></div><p>'+esc(f.combinations)+' selecciones de nueve jugadores con datos · Actual '+fmt(f.actual)+' · GM '+fmt(f.gmTotal)+'</p><details><summary>Ver combinación matemática</summary><p>'+esc(f.assignment.map(p=>p.slot+': '+p.name).join(' · '))+'</p></details>':'<p>'+esc(f.reason||'Datos insuficientes')+'</p>')+'<div class="ux-results">'+cards+'</div>'+(f.missing?.length?'<p>Sin referencia: '+esc(f.missing.join(', '))+'</p>':'')+metrics+'<p class="ux-note">La ofensiva conserva scoring estadístico nflverse; K se concilia con Sleeper y DEF aprende de puntos reales observados. La suma no certifica scoring BRR completo. No reemplaza la recomendación del GM ni ejecuta cambios.</p></section>';
}

function mbstEventEstimate_(pool,own,recent,opp,pos,id,opponent,week,baseline,ctx){
 const fallback={points:baseline,status:'EVENTOS_INSUFICIENTES_USA_RECIENTE'};
 if(pos==='K'){
  const good=r=>r.event&&['fgAttempts','patAttempts','fgPoints','patPoints'].every(k=>mbstNum_(r.event[k]));
  const ownGood=recent.filter(good),all=pool.filter(good),vs=opp.filter(good);
  if(ownGood.length<3||all.length<20)return fallback;
  let total=0;
  for(const [att,pts] of [['fgAttempts','fgPoints'],['patAttempts','patPoints']]){
   const n=ownGood.reduce((s,r)=>s+r.event[att],0),leagueN=all.reduce((s,r)=>s+r.event[att],0);
   if(!leagueN)return fallback;
   const leagueRate=all.reduce((s,r)=>s+r.event[pts],0)/leagueN,rate=(ownGood.reduce((s,r)=>s+r.event[pts],0)+4*leagueRate)/(n+4);
   const mean=leagueN/all.length,oppMean=(vs.reduce((s,r)=>s+r.event[att],0)+6*mean)/(vs.length+6);
   const expected=.7*n/ownGood.length+.3*oppMean;
   total+=expected*rate;
  }return {points:total,status:'FG_PAT_OPORTUNIDADES'};
 }
 if(!ctx||ctx.status!=='OBSERVED_PBP'||!Array.isArray(ctx.rows))return fallback;
 const prior=ctx.rows.filter(r=>r.week<week),recentOwn=prior.filter(r=>r.team===mbstTeam_(id)).sort((a,b)=>a.week-b.week).slice(-4),vs=prior.filter(r=>r.opponent===opponent);
 if(recentOwn.length<3||vs.length<3||prior.length<30)return fallback;
 let adjustment=0;
 for(const [field,weight] of [['sacks',ctx.scoring.sack],['interceptions',ctx.scoring.int]]){
   const all=prior.filter(r=>mbstNum_(r[field])),o=recentOwn.filter(r=>mbstNum_(r[field])),v=vs.filter(r=>mbstNum_(r[field]));
   if(all.length<30||o.length<3||v.length<3||!mbstNum_(weight))return fallback;
   const average=mbstMean_(all.map(r=>r[field])),ownMean=mbstMean_(o.map(r=>r[field])),oppMean=(v.reduce((s,r)=>s+r[field],0)+6*average)/(v.length+6);
   adjustment+=.5*(oppMean-ownMean)*weight;
 }return {points:baseline+adjustment,status:'SACK_INT_PBP'};
}
function mbstDefenseContext_(season,week,schedule,scoring){
 try{
 const r=UrlFetchApp.fetch(MBCC_BASE+'_MONEYBALL7_CONTEXT_2026.json.gz',{muteHttpExceptions:true});
 mbccAssert_(r.getResponseCode()===200,'PBP no disponible');
 const data=JSON.parse(Utilities.ungzip(r.getBlob()).getDataAsString('UTF-8'));
 mbccAssert_(data.kind==='nfl-observed-defense-kicking'&&data.season===season&&data.asOfWeek===week-1,'PBP no coincide con corte');
 const rows=[],seen=new Set();for(const [raw,items] of Object.entries(data.byDefense||{})){const team=mbstTeam_(raw);
  for(const p of items){const key=p.week+'|'+team,g=schedule.get(key);if(p.week>=week||!g?.completed||seen.has(key))continue;seen.add(key);if(mbstNum_(p.sacks)&&mbstNum_(p.interceptions)&&p.sacks>=0&&p.interceptions>=0)rows.push({week:p.week,team,opponent:g.opponent,sacks:p.sacks,interceptions:p.interceptions});}}
 mbccAssert_(rows.length>=30,'PBP cobertura insuficiente');
 return {status:'OBSERVED_PBP',hash:mbccHash_(r.getContent()),rows,scoring};
 }catch(e){return {status:'PBP_NO_VERIFICADO_USA_RECIENTE',hash:null,rows:[],scoring};}
}

/** Target85: private roster forecast ledger. Capture before first kickoff only.
 * Grades as observed, not certified final; no training or lineup writes.
 */
function mbt85Capture_(a,radar,c,now){
 const stamp=Date.parse(now),kick=Date.parse(a.kickoff),observed=Date.parse(a.observedAt),generated=Date.parse(a.generatedAt);
 mbccAssert_(a.gate==='REFERENCIAS_CONDICIONALES'&&[stamp,kick,observed,generated].every(Number.isFinite)&&stamp<kick&&stamp>=observed&&stamp>=generated&&stamp-observed<=3*3600000&&stamp-generated<=36*3600000,'Target85: ventana o fuente no vigente.');
 mbccAssert_(radar.week===a.week&&radar.observedAt===a.observedAt,'Target85: radar cambió durante lectura.');
 const own=radar.teams.find(t=>t.roster_id===c.rosterId);
 mbccAssert_(own&&own.starters.length===9&&new Set(own.starters).size===9&&JSON.stringify(own.players.slice().sort())===JSON.stringify(a.rows.map(p=>p.id).sort()),'Target85: roster incompatible.');
 const scoringHash=mbccAuditHash_(mbstRules_(radar.scoring_settings)),special=a.specialTeams;
 const rows=a.rows.map(p=>{
   const s=special?.status==='SHADOW'?special.byId[p.id]:null,isST=['K','DEF'].includes(p.position);
   const eligible=p.slot!=='IR'&&p.state!=='IR'&&p.state!=='EXCLUDED_BYE';
   const points=eligible?(isST?(s?.state==='CONDITIONAL_REFERENCE_ONLY'&&s.decisionAuthorized===false&&mbstNum_(s.points)?s.points:null):(p.state==='CONDITIONAL_REFERENCE_ONLY'&&mbstNum_(p.adaptive)?p.adaptive:null)):null;
   return {id:p.id,name:p.name,position:p.position,points,starter:own.starters.includes(p.id),slot:p.slot,
      state:p.state,basis:isST?'OBSERVED_BRR_SPECIAL_TEAMS':'NFLVERSE_PPR_ADJUSTED_PASS_INT'};
 });
 const r={schemaVersion:1,season:Number(c.specialTeamsSeason||2026),week:a.week,rosterId:c.rosterId,capturedAt:now,kickoff:a.kickoff,
  referenceVintage:a.sourceVintage,radarObservedAt:a.observedAt,scoringHash,specialTeamsHash:special?.status==='SHADOW'?special.recordHash:null,
  policy:{tolerances:[3,5,7],primary:5,goal:.85,teamRelativeTolerance:.10},rows,authorization:false,basis:'MIXED_SCORING_NOT_FULL_BRR'};
 return {...r,recordHash:mbccAuditHash_(r)};
}
function mbt85Read_(f){
 mbccAssert_(f.getSharingAccess()===DriveApp.Access.PRIVATE&&f.getEditors().length===0&&f.getViewers().length===0,'Target85: archivo no privado.');
 const x=JSON.parse(f.getBlob().getDataAsString('UTF-8')),{recordHash,...body}=x;
 mbccAssert_(x.schemaVersion===1&&x.authorization===false&&recordHash===mbccAuditHash_(body)&&f.getName()==='_MBCC_TARGET85_'+recordHash+'.json'&&Date.parse(x.capturedAt)<Date.parse(x.kickoff),'Target85: archivo inválido.');
 return x;
}
function archivarPronosticoTarget85(){
 mbccOwner_();const lock=LockService.getScriptLock();mbccAssert_(lock.tryLock(10000),'Target85 ocupado.');
 try{
  const a=mbccLoad_(),c=mbccConfig_(),radar=JSON.parse(DriveApp.getFileById(c.radarFileId).getBlob().getDataAsString('UTF-8'));
  const rec=mbt85Capture_(a,radar,c,new Date().toISOString()),payload=JSON.stringify(rec),name='_MBCC_TARGET85_'+rec.recordHash+'.json',p=mbstPrivateFile_(name,true);
  const f=p.f||p.folder.createFile(name,payload,'application/json');
  mbccAssert_(f.getBlob().getDataAsString('UTF-8')===payload&&mbt85Read_(f).recordHash===rec.recordHash,'Target85: escritura no conciliada.');
  console.log('TARGET85 ARCHIVED | S'+rec.week+' | '+rec.rows.filter(p=>mbstNum_(p.points)).length+'/'+rec.rows.length+' referencias | '+rec.rows.filter(p=>p.starter&&mbstNum_(p.points)).length+'/9 titulares | sin autorización');
 }finally{lock.releaseLock();}
}
function mbt85Grade_(rec,radar,c){
 const pending=reason=>({status:'PENDING',reason});
 if(rec.week!==radar.previousWeek||rec.season!==Number(c.specialTeamsSeason||2026)||rec.rosterId!==c.rosterId)return pending('No corresponde a la semana anterior del radar.');
 if(rec.scoringHash!==mbccAuditHash_(mbstRules_(radar.scoring_settings)))return pending('Reglas actuales no coinciden con captura.');
 const m=radar.previousMatchups?.find(x=>x.roster_id===c.rosterId);
 if(!m||!Array.isArray(radar.previousMatchups)||radar.previousMatchups.length!==radar.teams.length||new Set(radar.previousMatchups.map(x=>x.roster_id)).size!==radar.teams.length)return pending('Resultados de liga incompletos.');
 const actual=new Map();
 for(const x of radar.previousMatchups){
  if(!Array.isArray(x.players)||!x.players_points)return pending('Faltan puntos observados.');
  for(const id of x.players)if(Object.prototype.hasOwnProperty.call(x.players_points,id)&&mbstNum_(x.players_points[id])){
   const v=x.players_points[id];if(actual.has(id)&&actual.get(id)!==v)return pending('Puntuaciones contradictorias.');
   actual.set(id,v);
  }
 }
 const emitted=rec.rows.filter(p=>mbstNum_(p.points)),pairs=emitted.filter(p=>actual.has(p.id));
 const score=g=>({emitted:emitted.filter(p=>g(p)).length,...mbstPointAccuracy_(pairs.filter(g).map(p=>actual.get(p.id)),pairs.filter(g).map(p=>p.points))});
 const byPosition=Object.fromEntries(['QB','RB','WR','TE','K','DEF'].map(pos=>[pos,score(p=>p.position===pos)]));
 const rates=Object.values(byPosition).map(p=>p.rates['5']).filter(mbstNum_);
 const starters=rec.rows.filter(p=>p.starter),complete=starters.length===9&&starters.every(p=>mbstNum_(p.points)&&actual.has(p.id));
 const total=complete?starters.reduce((s,p)=>s+p.points,0):null,real=complete?starters.reduce((s,p)=>s+actual.get(p.id),0):null;
 return {status:'OBSERVED_NOT_CERTIFIED',closure:radar.closure,week:rec.week,capture:rec.capturedAt,rosterCandidates:rec.rows.length,
   overall:score(()=>true),byPosition,macroAt5:rates.length===6?mbstMean_(rates):null,
   unmatched:emitted.filter(p=>!actual.has(p.id)).map(p=>p.id),unissued:rec.rows.filter(p=>!mbstNum_(p.points)).map(p=>p.id),
   team:{complete,projected:total,observed:real,hitWithin10Percent:complete?Math.abs(real-total)<=Math.abs(total)*.10:null,
   sameActualStarters:complete&&Array.isArray(m.starters)&&JSON.stringify(m.starters.slice().sort())===JSON.stringify(starters.map(p=>p.id).sort())},
   basis:rec.basis,authorization:false};
}
function evaluarPronosticoTarget85(){
 mbccOwner_();const c=mbccConfig_(),radar=JSON.parse(DriveApp.getFileById(c.radarFileId).getBlob().getDataAsString('UTF-8')),folder=mbccAuditFolder_(false);
 if(!folder){console.log('TARGET85 PENDING | sin capturas');return;}
 const it=folder.getFiles();let chosen=null,n=0;
 while(it.hasNext()){
  const f=it.next();if(!/^_MBCC_TARGET85_[a-f0-9]{64}\.json$/.test(f.getName()))continue;
  mbccAssert_(++n<=500,'Target85: demasiadas capturas.');
  const r=mbt85Read_(f);if(r.week===radar.previousWeek&&r.rosterId===c.rosterId&&r.season===Number(c.specialTeamsSeason||2026)&&(!chosen||r.capturedAt>chosen.capturedAt||r.capturedAt===chosen.capturedAt&&r.recordHash>chosen.recordHash))chosen=r;
 }
 if(!chosen){console.log('TARGET85 PENDING | no existe captura pregame de S'+radar.previousWeek);return;}
 const result=mbt85Grade_(chosen,radar,c);console.log('TARGET85 OBSERVADO | '+JSON.stringify(result));return result;
}


/** GM-KDEF-002 — candidate dependency/receipt policy. No private IDs, no writes on read. */
const MBST2_POLICY='KDEF_MATERIAL_1';
const MBST2_TTL=8*3600000;
function mbst2Canonical_(v){
 if(v===null||typeof v==='string'||typeof v==='boolean')return v;
 if(typeof v==='number'&&Number.isFinite(v))return v;
 if(Array.isArray(v))return v.map(mbst2Canonical_);
 if(v instanceof Map)return mbst2Canonical_([...v].sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
 if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,mbst2Canonical_(v[k])]));
 throw Error('K/DEF dependencia ausente o inválida');
}
function mbst2Hash_(v){return mbccAuditHash_(mbst2Canonical_(v));}
function mbst2SortRows_(rows){return rows.map(r=>[JSON.stringify(mbst2Canonical_(r)),r]).sort((a,b)=>a[0].localeCompare(b[0])).map(x=>x[1]);}
function mbst2Deps_(input){
 const {season,week,scoringRules,scheduleRows,observations,latest,reconciliation,contextRows,contextStatus,model,previousScoreHash}=input;
 mbccAssert_(Number.isInteger(season)&&Number.isInteger(week)&&week>1&&typeof scoringRules==='string'&&scoringRules.length>0&&Array.isArray(scheduleRows)&&scheduleRows.length>0&&Array.isArray(observations)&&observations.length>0&&Array.isArray(contextRows)&&contextRows.length>=30&&contextStatus==='OBSERVED_PBP'&&latest instanceof Map&&latest.size>0&&reconciliation&&typeof model==='string'&&model.length>0&&typeof previousScoreHash==='string'&&previousScoreHash.length===64,'K/DEF dependencias incompletas');
 return mbst2Hash_({policy:MBST2_POLICY,season,week,scoringRules,schedule:mbst2SortRows_(scheduleRows),observations:mbst2SortRows_(observations),latest,reconciliation,context:mbst2SortRows_(contextRows),contextStatus,model,previousScoreHash});
}
function mbst2RecordValid_(r){
 if(!r||r.authorization!==false||r.schemaVersion!==MBST_VERSION||r.scope!=='RECONCILED_K_OBSERVED_DST_SHADOW')return false;
 const {recordHash,...body}=r;return typeof recordHash==='string'&&recordHash===mbccAuditHash_(body);
}
function mbst2Seal_(r,verifiedAt,sourceHashes,status='VERIFIED'){
 mbccAssert_(mbst2RecordValid_(r),'K/DEF archivo no íntegro');
 const body={policy:MBST2_POLICY,status,record:r,verifiedAt,sourceHashes};return {...body,envelopeHash:mbst2Hash_(body)};
}
function mbst2EnvelopeValid_(state){
 if(!state||state.policy!==MBST2_POLICY)return false;
 const {envelopeHash,...body}=state;
 return typeof envelopeHash==='string'&&envelopeHash===mbst2Hash_(body)&&mbst2RecordValid_(state.record);
}
function mbst2Classify_(state,current,now){
 const no=(status,reason)=>({status,reason});
 if(!state)return no('PENDING','Falta la primera verificación material K/DEF.');
 if(!mbst2EnvelopeValid_(state))return no('INVALID','Integridad del estado K/DEF inválida.');
 if(state.status!=='VERIFIED')return no('STALE','Cambio material posterior al kickoff; se conserva el archivo histórico.');
 const r=state.record,g=Date.parse(r.generatedAt),v=Date.parse(state.verifiedAt),k=Date.parse(current.kickoff),o=Date.parse(current.observedAt);
 if(![g,v,k,o,now].every(Number.isFinite)||g>v||v>now||g>=k||o>now)return no('INVALID','Fechas K/DEF incompatibles.');
 if(r.season!==current.season||r.week!==current.week||r.asOfWeek!==current.week-1)return no('STALE','Cambió la semana o temporada.');
 if(r.scoringHash!==current.scoringHash)return no('STALE','Cambió el scoring BRR.');
 if(!r.materialHash||r.modelHash!==current.modelHash||r.previousScoreHash!==current.previousScoreHash)return no('STALE','Cambió el modelo o los resultados históricos observados.');
 if(Date.parse(r.earliestKickoff)!==k)return no('STALE','Cambió el calendario de kickoff.');
 if(now-o>3*3600000||now-v>MBST2_TTL)return no('STALE','Radar o verificación de fuentes K/DEF desactualizada.');
 if(now>=k&&!current.allowLate)return no('STALE','Ventana pregame cerrada.');
 if(now<k&&current.gate!=='REFERENCIAS_CONDICIONALES'||now>=k&&current.gate!=='REVISAR_BLOQUEOS')return no('STALE','Control general de fuentes no vigente.');
 return {...r,status:'SHADOW',verifiedAt:state.verifiedAt,sourceHashesVerified:state.sourceHashes};
}
function mbst2Plan_(state,materialHash,now,kickoff){
 mbccAssert_(typeof materialHash==='string'&&materialHash.length===64&&Number.isFinite(now)&&Number.isFinite(kickoff),'K/DEF plan incompleto');
 if(state&&mbst2EnvelopeValid_(state)&&state.record.materialHash===materialHash&&Date.parse(state.record.earliestKickoff)===kickoff&&Date.parse(state.record.generatedAt)<kickoff&&Date.parse(state.verifiedAt)<=now)return 'REVERIFY';
 return now<kickoff?'RECALCULATE':'ARCHIVE_ONLY';
}
function mbst2ModelHash_(){
 return mbst2Hash_({policy:MBST2_POLICY,models:MBST_MODELS,fg:MBST_FG,teams:MBST_TEAMS,code:[mbstNum_,mbstTeam_,mbstMean_,mbstCount_,mbstRules_,mbstKick_,mbstIdentity_,mbstSchedule_,mbstScores_,mbstObservations_,mbstPredict_,mbstWeights_,mbstBlend_,mbstReplay_,mbstPointAccuracy_,mbstMetrics_,mbstPrecisionQuantile_,mbstPrecision_,mbstForecast_,mbstEventEstimate_,mbstDefenseContext_].map(fn=>fn.toString())});
}
function mbst2ScheduleMaterial_(rows,season,week){
 const eligible=rows.filter(r=>Number(r.season)===season&&r.game_type==='REG'&&Number(r.week)<=week);
 mbccAssert_(eligible.length>0&&eligible.every(r=>r.gameday&&r.gametime),'K/DEF calendario sin kickoff');
 return eligible.map(r=>({week:Number(r.week),home:mbstTeam_(r.home_team),away:mbstTeam_(r.away_team),day:r.gameday,time:r.gametime,completed:Number(r.week)<week?mbstCount_(r.home_score)!==null&&mbstCount_(r.away_score)!==null:null}));
}
function mbst2EarliestKick_(rows,season,week){
 const games=rows.filter(r=>Number(r.season)===season&&r.game_type==='REG'&&Number(r.week)===week);
 mbccAssert_(games.length>=13&&games.every(r=>/^\d{4}-\d{2}-\d{2}$/.test(r.gameday)&&/^\d{2}:\d{2}$/.test(r.gametime)),'Calendario K/DEF sin kickoff verificable');
 const times=games.map(r=>Utilities.parseDate(r.gameday+' '+r.gametime,'America/New_York','yyyy-MM-dd HH:mm').getTime());
 mbccAssert_(times.every(Number.isFinite),'Fecha K/DEF inválida');return Math.min(...times);
}
function mbst2Previous_(scores,ids,week){
 const selected=new Set([...ids,...MBST_TEAMS]),p=scores.get(week-1);
 mbccAssert_(p instanceof Map&&p.size>0,'K/DEF resultados previos ausentes');
 return mbst2Hash_([...p].filter(([id])=>selected.has(id)).sort(([a],[b])=>a.localeCompare(b)));
}
function mbst2RadarPrevious_(radar,ids,week){
 mbccAssert_(radar.week===week&&radar.previousWeek===week-1&&Array.isArray(radar.teams)&&radar.teams.length===10,'K/DEF semana o liga incompatibles');
 return mbst2Previous_(mbstScores_([[week-1,radar.previousMatchups]],radar.teams.length),ids,week);
}
function mbst2ReadState_(){
 const p=mbstPrivateFile_('_MBCC_KDEF_STATE_V2.json',false);
 if(!p||!p.f)return null;
 const state=JSON.parse(p.f.getBlob().getDataAsString('UTF-8'));
 mbccAssert_(mbst2EnvelopeValid_(state),'Estado K/DEF dañado; conservar evidencia antes de recuperar.');
 return state;
}
function mbst2RecoverState_(){
 const p=mbstPrivateFile_('_MBCC_KDEF_STATE_V2.json',false);
 if(!p||!p.f)return null;
 const raw=p.f.getBlob().getDataAsString('UTF-8');let parsed=null;
 try{parsed=JSON.parse(raw);if(mbst2EnvelopeValid_(parsed))return parsed;}catch(e){}
 // Only recover under writer lock, after successful source fetch. Preserve the damaged pointer.
 const corruptName='_MBCC_KDEF_CORRUPT_'+mbccAuditHash_(raw)+'.json',bad=mbstPrivateFile_(corruptName,true);
 if(!bad.f)bad.folder.createFile(corruptName,raw,'application/json');
 mbccAssert_(mbstPrivateFile_(corruptName,false).f.getBlob().getDataAsString('UTF-8')===raw,'No se pudo preservar evidencia dañada.');
 const files=p.folder.getFiles();let best=null,now=Date.now();
 while(files.hasNext()){
  const f=files.next();if(!/^_MBCC_KDEF_RECEIPT_[a-f0-9]{64}\.json$/.test(f.getName()))continue;
  const q=mbstPrivateFile_(f.getName(),false);let v;
  try{v=JSON.parse(q.f.getBlob().getDataAsString('UTF-8'));if(!mbst2EnvelopeValid_(v)||f.getName()!=='_MBCC_KDEF_RECEIPT_'+v.envelopeHash+'.json')continue;}catch(e){continue;}
  const stamp=Date.parse(v.verifiedAt);if(!Number.isFinite(stamp)||stamp>now)continue;
  if(!best||stamp>Date.parse(best.verifiedAt)||stamp===Date.parse(best.verifiedAt)&&v.envelopeHash>best.envelopeHash)best=v;
 }
 // Never publish an older receipt without comparing it with fresh material inputs.
 return best;
}
function mbst2WriteState_(state){
 mbccAssert_(mbst2EnvelopeValid_(state),'Estado K/DEF no sellado');
 const r=state.record,payload=JSON.stringify(r),name='_MBCC_KDEF_'+r.recordHash+'.json',p=mbstPrivateFile_(name,true);
 const f=p.f||p.folder.createFile(name,payload,'application/json');
 mbccAssert_(mbstPrivateFile_(name,false).f.getBlob().getDataAsString('UTF-8')===payload,'Archivo K/DEF no conciliado.');
 const body=JSON.stringify(state),receiptName='_MBCC_KDEF_RECEIPT_'+state.envelopeHash+'.json',receipt=mbstPrivateFile_(receiptName,true);
 if(!receipt.f)receipt.folder.createFile(receiptName,body,'application/json');
 mbccAssert_(mbstPrivateFile_(receiptName,false).f.getBlob().getDataAsString('UTF-8')===body,'Recibo K/DEF no conciliado.');
 const pointer=mbstPrivateFile_('_MBCC_KDEF_STATE_V2.json',true),file=pointer.f||pointer.folder.createFile('_MBCC_KDEF_STATE_V2.json',body,'application/json');
 if(pointer.f)file.setContent(body);
 mbccAssert_(mbstPrivateFile_('_MBCC_KDEF_STATE_V2.json',false).f.getBlob().getDataAsString('UTF-8')===body,'Estado K/DEF no conciliado.');
}
/** Optional single scheduled job; install only after private LAB acceptance. */
function instalarMantenimientoKDEF(){
 mbccOwner_();const lock=LockService.getScriptLock();mbccAssert_(lock.tryLock(10000),'K/DEF ocupado');
 try{const existing=ScriptApp.getProjectTriggers().filter(t=>['actualizarModelosKDEF','mantenerModelosKDEF'].includes(t.getHandlerFunction()));
 mbccAssert_(existing.length<=1,'Triggers K/DEF duplicados; revisar manualmente.');
 if(!existing.length)ScriptApp.newTrigger('mantenerModelosKDEF').timeBased().everyHours(4).create();
 console.log('K/DEF: un trigger de mantenimiento; verificar primera ejecución efectiva.');
 }finally{lock.releaseLock();}
}
function mantenerModelosKDEF(){actualizarModelosKDEF();}
function probarIntegridadKDEF(){mbccOwner_();const a=mbccLoad_();console.log('K/DEF '+a.specialTeams.status+' | '+(a.specialTeams.reason||a.specialTeams.verifiedAt)+' | S'+a.week+' | solo lectura');return a.specialTeams.status;}
