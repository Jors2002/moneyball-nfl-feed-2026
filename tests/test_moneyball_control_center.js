const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const read = p => fs.readFileSync(path.join(root,p));
const json = p => JSON.parse(read(p));
const hash = p => crypto.createHash('sha256').update(read(p)).digest('hex');
const ctx = vm.createContext({console,Utilities:{formatDate:()=> '01/12/2026 12:00'}});
vm.runInContext(read('apps_script/moneyball_control_center.gs').toString(),ctx);
const view=json('data/learning/decision_view.json'),shadow=json('data/learning/latest_forecast.json'),receipt=json('data/_MONEYBALL8_PUBLICATION.json');
const hashes={shadow:hash('data/learning/latest_forecast.json'),receipt:hash('data/_MONEYBALL8_PUBLICATION.json')};
const now=Date.parse(view.generatedAt)+1000;
const ids=Object.keys(view.bySleeper);
const chosen=[];
for(const pos of ['QB','RB','RB','WR','WR','TE','WR']){
  const id=ids.find(id=>!chosen.includes(id)&&view.bySleeper[id].position===pos&&view.bySleeper[id].state==='CONDITIONAL_REFERENCE_ONLY');
  assert(id,'missing conditional player '+pos);chosen.push(id);
}
const bye=ids.find(id=>view.bySleeper[id].state==='EXCLUDED_BYE');
assert(bye,'fixture must contain bye');
const starters=[...chosen,'SYNTHETIC_K','SYNTHETIC_DEF'];
const players=[...starters,bye];
const own={roster_id:1,players,starters,reserve:[],settings:{wins:8,losses:4,waiver_position:9,fpts:100,fpts_decimal:50}};
const radar={schemaVersion:1,week:view.targetWeek,observedAt:new Date(now-1000).toISOString(),slots:['QB','RB1','RB2','WR1','WR2','TE','WRRB_FLEX','K','DEF'],
  teams:[own,...Array.from({length:9},(_,i)=>({roster_id:i+2}))],scoring_settings:{pass_int:view.scoring.pass_int_points},executionAuthorized:false,
  previousWeek:view.asOfWeek,previousMatchups:[{roster_id:1,players_points:{[chosen[0]]:0}}],registry:{structuredDecisions:1}};
const c={rosterId:1,labels:{SYNTHETIC_K:'<script>fake</script>'}};
const b=ctx.mbccBuild_(radar,view,shadow,receipt,hashes,c,now);
assert.equal(b.gate,'REFERENCIAS_CONDICIONALES');
assert.equal(b.rows.length,players.length);
assert.equal(b.rows.find(r=>r.id===bye).adaptive,null);
assert.equal(b.rows.find(r=>r.id==='SYNTHETIC_K').adaptive,null);
assert.equal(b.rows.find(r=>r.id===chosen[0]).last,0);
assert.equal(b.decisionAuthorized,false);
assert(b.rows.find(r=>r.id===chosen[0]).adaptive!==null);
const html=ctx.mbccHtml_(b);
assert(html.includes('MONEYBALL OMEGA'));
assert(html.includes('&lt;script&gt;fake&lt;/script&gt;'));
assert(!html.includes('<script>fake</script>'));
assert.throws(()=>ctx.mbccBuild_(radar,view,shadow,receipt,{...hashes,shadow:'bad'},c,now),/Hashes/);
assert.throws(()=>ctx.mbccBuild_({...radar,week:radar.week+1},view,shadow,receipt,hashes,c,now),/Semana/);
const stale=ctx.mbccBuild_({...radar,observedAt:new Date(now-4*3600000).toISOString()},view,shadow,receipt,hashes,c,now);
assert.equal(stale.gate,'RADAR_DESACTUALIZADO');assert(stale.rows.every(r=>r.adaptive===null));
const late=Date.parse(view.earliestKickoff)+1000;
const after=ctx.mbccBuild_({...radar,observedAt:new Date(late-1000).toISOString()},view,shadow,receipt,hashes,c,late);
assert.equal(after.gate,'REVISAR_BLOQUEOS');assert(after.rows.every(r=>r.adaptive===null));
ctx.Session={getActiveUser:()=>({getEmail:()=>''}),getEffectiveUser:()=>({getEmail:()=> 'owner@example.invalid'})};
assert.throws(()=>ctx.mbccOwner_(),/denegado/);
ctx.Session.getActiveUser=()=>({getEmail:()=> 'owner@example.invalid'});
ctx.mbccOwner_();
console.log('CONTROL_CENTER_OK: real public artifact contracts; synthetic private roster; hash mismatch, stale radar, bye, true zero, escaped HTML, cutoff and owner gate verified.');

const row=(id,position,slot,base,adaptive,state='CONDITIONAL_REFERENCE_ONLY')=>({id,name:id,position,slot,base,adaptive,state});
const fixture={gate:'REFERENCIAS_CONDICIONALES',rows:[
 row('q','QB','QB',10,10),row('a','RB','RB1',20,20),row('b','RB','RB2',17,17),
 row('c','RB','BANCA',13,15),row('d','RB','BANCA',5,6),
 row('e','WR','WR1',15,15),row('f','WR','WR2',14,14),row('g','WR','WRRB_FLEX',11,11),
 row('h','WR','BANCA',10,10),row('t','TE','TE',12,12),
 row('k','K','K',null,null,'SIN_MODELO'),row('def','DEF','DEF',null,null,'SIN_MODELO'),
 row('bye','WR','BANCA',null,null,'EXCLUDED_BYE'),row('def2','DEF','BANCA',null,null,'SIN_MODELO')]};
const opt=ctx.mbccOptimizer_(fixture,{},[]);
assert.equal(opt.count,48);
assert.equal(opt.status,'OPTIMO_OFENSIVO_CONDICIONAL');
assert.equal(opt.authorization,false);
assert.equal(opt.current.adaptive,99);
assert.equal(opt.central.totals.adaptive,103);
assert.equal(opt.centralDelta,4);
assert.equal(opt.fixed.length,2);
assert.equal(new Set(opt.central.assignment.map(p=>p.id)).size,7);
assert(!opt.central.assignment.some(p=>p.id==='bye'));
const stress=ctx.mbccOptimizer_(fixture,{c:100},[]);
assert(stress.robust.assignment.some(p=>p.id==='g'));
assert(!stress.robust.assignment.some(p=>p.id==='c'));
assert.equal(ctx.mbccOptimizer_(fixture,{},['c']).count,18);
assert.equal(ctx.mbccOptimizer_(fixture,{},['q']).status,'SIN_COMBINACION');
assert.equal(ctx.mbccOptimizer_(fixture,{a:-1},[]).status,'BLOQUEADO');
assert.equal(ctx.mbccOptimizer_(fixture,{a:NaN},[]).status,'BLOQUEADO');
assert.equal(ctx.mbccOptimizer_({...fixture,gate:'REVISAR_BLOQUEOS'}, {}, []).status,'BLOQUEADO');
const partial=JSON.parse(JSON.stringify(fixture));partial.rows.find(p=>p.id==='h').adaptive=null;
assert.equal(ctx.mbccOptimizer_(partial,{},[]).status,'COBERTURA_INCOMPLETA');
const neg=JSON.parse(JSON.stringify(fixture));neg.rows[0].adaptive=-1;
assert.equal(ctx.mbccOptimizer_(neg,{q:100},[]).current.stress,87);
assert(html.includes('Lineup Optimizer'));
assert(html.includes('Comité IA'));
const scripts=[...html.matchAll(/<script(?: [^>]+)?>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
assert.equal(scripts.length,4);
JSON.parse(scripts[0]);new vm.Script(scripts[1]);new vm.Script(scripts[2]);new vm.Script(scripts[3]);
console.log('CONTROL_CENTER_OPTIMIZER_OK: 48 distinct selections, fixed K/DEF, stress, omission, missing data and browser script syntax');

ctx.Utilities.newBlob=s=>({getBytes:()=>Buffer.from(s)});
ctx.Utilities.DigestAlgorithm={SHA_256:'sha256'};
ctx.Utilities.computeDigest=(alg,bytes)=>Array.from(crypto.createHash(alg).update(bytes).digest());
const audit=ctx.mbccAuditContext_({...fixture,week:13,sourceVintage:'secret-vintage',auditScoring:{rec:1,pass_int:-1,fum_lost:-2}});
const prompt=ctx.mbccAuditPrompt_(audit);
assert(!prompt.includes('secret-vintage'));
assert(!prompt.includes('"adaptive"'));
assert(!prompt.includes('"slot"'));
assert(prompt.includes('"pass_int": -1'));
const candidate=Object.fromEntries(audit.candidates.map(p=>[p.name,p.code]));
const review={schemaVersion:1,packetId:audit.packetId,analyst:'Synthetic auditor',researchStatus:'RESEARCHED',
 lineup:{QB:candidate.q,RB1:candidate.a,RB2:candidate.b,WR1:candidate.e,WR2:candidate.f,TE:candidate.t,FLEX:candidate.g},
 analysis:audit.candidates.map(p=>({code:p.code,assessment:'Synthetic assessment; not real evidence',sources:['https://example.com/test']})),counterargument:'Synthetic uncertainty',triggers:'Check before kickoff'};
const raw=JSON.stringify(review);
assert.equal(ctx.mbccAuditValidate_(raw,audit).lineup.QB,candidate.q);
assert.throws(()=>ctx.mbccAuditValidate_('not json',audit),/JSON/);
assert.throws(()=>ctx.mbccAuditValidate_(JSON.stringify({...review,packetId:'wrong'}),audit),/Paquete/);
assert.throws(()=>ctx.mbccAuditValidate_(JSON.stringify({...review,analysis:review.analysis.slice(1)}),audit),/Falta/);
assert.throws(()=>ctx.mbccAuditValidate_(JSON.stringify({...review,lineup:{...review.lineup,FLEX:candidate.bye}}),audit),/ilegal/);
assert.throws(()=>ctx.mbccAuditValidate_(JSON.stringify({...review,lineup:{...review.lineup,FLEX:candidate.a}}),audit),/ilegal/);
assert.throws(()=>ctx.mbccAuditValidate_(JSON.stringify({...review,researchStatus:'LIMITED'}),audit),/investigación/);
assert.equal(ctx.mbccAuditValidate_(JSON.stringify({...review,researchStatus:'LIMITED',lineup:null}),audit).lineup,null);
const rec=ctx.mbccAuditRecord_(raw,audit,{observedAt:'2026-12-01T18:00:00Z'},'2026-12-01T19:00:00Z');
assert.equal(rec.claimsVerified,false);assert.equal(rec.decisionAuthorized,false);
ctx.DriveApp={Access:{PRIVATE:'private'}};
const file=(obj)=>({getSharingAccess:()=> 'private',getEditors:()=>[],getViewers:()=>[],getName:()=> '_MBCC_AUDIT_'+rec.auditId+'.json',getBlob:()=>({getDataAsString:()=>JSON.stringify(obj)})});
assert.equal(ctx.mbccAuditRead_(file(rec)).auditId,rec.auditId);
assert.throws(()=>ctx.mbccAuditRead_(file({...rec,week:14})),/Integridad/);
assert.throws(()=>ctx.mbccAuditRead_({...file(rec),getViewers:()=>['someone']}),/privado/);
const archiveFiles=[];
const iterator=a=>{let i=0;return {hasNext:()=>i<a.length,next:()=>a[i++]};};
const folder={getSharingAccess:()=> 'private',getEditors:()=>[],getViewers:()=>[],getFilesByName:n=>iterator(archiveFiles.filter(f=>f.getName()===n)),getFiles:()=>iterator(archiveFiles),createFile:(n,s)=>{const f={...file(JSON.parse(s)),getName:()=>n};archiveFiles.push(f);return f;}};
ctx.DriveApp.getRootFolder=()=>({getFoldersByName:()=>iterator([folder])});
ctx.LockService={getScriptLock:()=>({tryLock:()=>true,releaseLock:()=>{}})};
ctx.mbccLoad_=()=>({...fixture,week:13,sourceVintage:'secret-vintage',auditScoring:{rec:1,pass_int:-1,fum_lost:-2},observedAt:'2026-12-01T18:00:00Z'});
const saved=ctx.guardarAuditoriaControlCenter(raw,audit.packetId);
assert.equal(saved.status,'RECIBIDO_NO_VERIFICADO');
assert.equal(ctx.guardarAuditoriaControlCenter(raw,audit.packetId).duplicate,true);
assert.equal(archiveFiles.length,1);
assert.equal(ctx.listarAuditoriasControlCenter().length,1);
assert.equal(JSON.parse(ctx.leerAuditoriaControlCenter(saved.auditId)).review.analyst,'Synthetic auditor');
assert.throws(()=>ctx.guardarAuditoriaControlCenter(raw,'wrong'),/Cambió/);
ctx.Session.getActiveUser=()=>({getEmail:()=> ''});
assert.throws(()=>ctx.guardarAuditoriaControlCenter(raw,audit.packetId),/denegado/);
assert(archiveFiles.length===1);
console.log('CONTROL_CENTER_COMMITTEE_OK: blind packet, all candidates, legal slots, stale packet, private archive, hash verification, dedup, owner authorization');

const suite=ctx.mbccSuiteHtml_(b);
for(const id of ['home','lineup','scout','learning','playoff','committee','market','waivers','journal'])assert(suite.includes('id="page-'+id+'"'));
assert(suite.includes('Inteligencia predictiva'));
assert(suite.includes('Registrar proyecciones externas'));
assert(suite.includes('Decision Journal'));
assert(suite.includes('&lt;script&gt;fake&lt;/script&gt;'));
const suiteScripts=[...suite.matchAll(/<script(?: [^>]+)?>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
assert.equal(suiteScripts.length,9);
for(const m of suite.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)){if(m[1].includes('application/json'))JSON.parse(m[2]);else new vm.Script(m[2]);}
assert.equal(ctx.mbccDecisionList_('BEGIN_MONEYBALL_DECISIONS_JSON\n{"decisions":[{"id":"x","why":"Synthetic"}]}\nEND_MONEYBALL_DECISIONS_JSON').count,1);
assert.throws(()=>ctx.mbccDecisionList_('bad'),/ambiguo/);
assert.throws(()=>ctx.mbccDecisionList_('BEGIN_MONEYBALL_DECISIONS_JSON{"decisions":[{"id":"x"},{"id":"x"}]}END_MONEYBALL_DECISIONS_JSON'),/incompatible/);
const rosterRadar={...radar,teams:radar.teams.map((t,i)=>({...t,players:i===0?players:[],reserve:[],taxi:[],settings:{wins:i,losses:12-i,ties:0,fpts:100+i,fpts_decimal:0,fpts_against:100,fpts_against_decimal:0}}))};
const suiteData=ctx.mbccSuiteData_(rosterRadar,view,c,'REFERENCIAS_CONDICIONALES');
assert.equal(suiteData.rank,10);assert.equal(suiteData.complete,true);
assert(suiteData.free.length>0);
assert(!suiteData.free.some(x=>view.bySleeper[chosen[0]].name===x.name));
assert.equal(ctx.mbccSuiteData_(rosterRadar,view,c,'RADAR_DESACTUALIZADO').free.length,0);
const marketA={...fixture,week:13,kickoff:'2026-12-03T20:00:00Z',sourceVintage:'fixture'};
const marketInput={provider:'Synthetic',url:'https://example.com/test',scoring:'Unverified PPR',issuedAt:'2026-12-01T17:00:00Z',points:[{id:'a',points:18},{id:'b',points:0}]};
const marketRec=ctx.mbccMarketRecord_(marketA,marketInput,'2026-12-01T18:00:00Z');
assert.equal(marketRec.rows.length,2);assert.equal(marketRec.scoringComparableVerified,false);
assert.throws(()=>ctx.mbccMarketRecord_(marketA,marketInput,'2026-12-04T00:00:00Z'),/bloqueada/);
assert.throws(()=>ctx.mbccMarketRecord_(marketA,{...marketInput,points:[{id:'bye',points:0}]},'2026-12-01T18:00:00Z'),/inválida/);
assert.throws(()=>ctx.mbccMarketRecord_(marketA,{...marketInput,points:[{id:'a',points:NaN}]},'2026-12-01T18:00:00Z'),/inválida/);
assert.equal(ctx.mbccMarketGrade_(marketRec,{previousWeek:12},1).n,0);
const grade=ctx.mbccMarketGrade_(marketRec,{previousWeek:13,previousMatchups:[{roster_id:1,players_points:{a:0}}],closure:'NOT_CERTIFIED'},1);
assert.equal(grade.n,1);assert.equal(grade.external,18);assert.equal(grade.adaptive,20);
assert(grade.status.includes('EXPLORATORIO'));
const marketFile={...file(marketRec),getName:()=> '_MBCC_MARKET_'+marketRec.marketId+'.json'};
assert.equal(ctx.mbccMarketRead_(marketFile).marketId,marketRec.marketId);
assert.throws(()=>ctx.mbccMarketRead_({...marketFile,getBlob:()=>({getDataAsString:()=>JSON.stringify({...marketRec,week:14})})}),/Integridad/);
console.log('CONTROL_CENTER_SUITE_OK: eight modules, source journal, roster ownership, archived market reference and observed zero, seven browser scripts');

const refreshUrl='https://script.google.com/macros/s/TEST_Deployment-123/exec';
const refreshHtml=ctx.mbccSuiteHtml_(b,refreshUrl);
assert(refreshHtml.includes('href="'+refreshUrl+'" target="_top">Actualizar</a>'));
assert(!refreshHtml.includes('location.reload()'));
assert(!refreshHtml.includes('id="reload"'));
assert(!ctx.mbccRefreshLink_('javascript:alert(1)').includes('href='));
assert(!ctx.mbccRefreshLink_('https://script.google.com.evil.test/macros/s/test/exec').includes('href='));
assert(!ctx.mbccRefreshLink_(null).includes('href='));
assert(ctx.mbccRefreshLink_('https://script.google.com/macros/s/test/dev').includes('target="_top"'));
console.log('CONTROL_CENTER_REFRESH_OK: explicit top navigation, no iframe reload, URL gate and fallback');

assert(suite.includes('v3.5.0'));
assert(suite.includes('id="mb31Player"'));
assert(suite.includes('data-case="limited"'));
assert(suite.includes('id="journalFilter"'));
assert(suite.includes('Estado del roster'));
assert(suite.includes('Tu alineación'));
assert(suite.includes('Camino a playoffs'));
assert(suite.includes('Segunda opinión'));
assert(suite.includes('Herramientas avanzadas y datos completos'));
assert(suite.includes('No es un cálculo médico'));
assert(!suite.includes('location.reload()'));
const ux=ctx.mbccUxHome_({...fixture,week:13});
assert(ux.includes('99.00'));
assert(ux.includes('+4.00'));
assert(ctx.mbccUxHome_({...fixture,week:13,gate:'REVISAR_BLOQUEOS'}).includes('necesita datos adicionales'));
assert.equal(ctx.mbccUxState_({state:'EXCLUDED_BYE'}),'Descanso (BYE)');
assert.equal(ctx.mbccUxState_({state:'CONDITIONAL_REFERENCE_ONLY'}),'Salud por confirmar');
assert(ctx.mbccUxScout_({...fixture,week:13,previousWeek:12}).includes('Salud por confirmar'));
assert(ctx.mbccUxPlayoff_({suite:{rankable:false}}).includes('no verificable'));
console.log('CONTROL_CENTER_UX3_OK: visual home, scenario comparison controls, player explanations, readable status, source fallback, safe refresh and syntax');

const reviewNow=Date.parse('2026-12-01T20:00:00Z');
const a31={...fixture,week:13,sourceVintage:'test',kickoff:'2026-12-03T20:00:00Z',previousWeek:12};
const p31={schemaVersion:1,week:13,referenceVintage:'test',reviewedAt:'2026-12-01T18:00:00Z',expiresAt:'2026-12-02T18:00:00Z',rosterIds:a31.rows.map(p=>p.id),lineup:['q','a','b','e','f','t','g','k','def'],verdict:'Keep current',nextCheck:'Check health',alerts:[{id:'c',label:'Injury reported',reason:'Unclear availability',source:'Synthetic test'}],hunches:[{id:'e',reason:'Opportunity',counter:'Competition',source:'Synthetic test'}]};
const rec31=p=>[{id:'GM_UI_REVIEW_TEST',status:'CONDICIONADA',result:'MBCC_GM_REVIEW_JSON:'+JSON.stringify(p)}];
const g31=ctx.mbccGmReview_(a31,rec31(p31),reviewNow);
assert.equal(g31.status,'CONDITIONAL_GM_REVIEW');assert.equal(g31.authorization,false);
assert.equal(ctx.mbccGmReview_({...a31,sourceVintage:'new'},rec31(p31),reviewNow).status,'UNAVAILABLE');
assert.equal(ctx.mbccGmReview_(a31,rec31(p31),Date.parse('2026-12-02T19:00:00Z')).status,'UNAVAILABLE');
assert.equal(ctx.mbccGmReview_({...a31,rows:a31.rows.slice(0,-1)},rec31(p31),reviewNow).status,'UNAVAILABLE');
assert.equal(ctx.mbccGmReview_(a31,rec31({...p31,lineup:[...p31.lineup.slice(0,6),'bye','k','def']}),reviewNow).status,'UNAVAILABLE');
assert(ctx.mbcc31Home_({...a31,gmReview:g31}).includes('Mi alineación recomendada'));
assert(ctx.mbcc31Home_({...a31,gmReview:g31}).includes('Injury reported'));
assert(ctx.mbcc31Home_(a31).includes('Alineación actual de Sleeper'));
const scenarioA={...fixture};const normal=ctx.mbcc31Scenario_(scenarioA,'c','normal',ctx.mbccOptimizer_),limited=ctx.mbcc31Scenario_(scenarioA,'c','limited',ctx.mbccOptimizer_),out31=ctx.mbcc31Scenario_(scenarioA,'c','out',ctx.mbccOptimizer_);
assert(normal.central.totals.adaptive>=limited.central.totals.adaptive);
assert(!out31.central.assignment.some(p=>p.id==='c'));
assert.equal(ctx.mbcc31Scenario_(scenarioA,'','limited',ctx.mbccOptimizer_).status,'BLOQUEADO');
console.log('CONTROL_CENTER_GM31_OK: dated private recommendation, expiry, roster and vintage mismatch, simple scenarios, no authorization');

const desktop32=ctx.mbccSuiteHtml_({...b,gmReview:undefined},refreshUrl);
assert(desktop32.includes('class="mb32-shell"'));
assert(desktop32.includes('aria-label="Navegación principal"'));
assert(desktop32.includes('data-page="home" aria-current="page"'));
for(const id of ['home','lineup','scout','waivers','playoff','committee','journal','learning','market']){
 assert(desktop32.includes('data-page="'+id+'"'));
 assert(desktop32.includes('id="page-'+id+'"'));
}
assert(desktop32.includes('class="mb32-dashboard"'));
assert(desktop32.includes('class="mb32-primary"'));
assert(desktop32.includes('class="mb32-alerts"'));
assert(desktop32.includes('class="mb32-watch"'));
assert(desktop32.includes('@media(max-width:760px)'));
assert(desktop32.includes('max-width:none;width:100%;min-width:0'));
assert(desktop32.includes('target="_top">Actualizar'));
const dashboard32=ctx.mbcc32Home_({...a31,gmReview:g31});
assert(dashboard32.includes('Mi alineación recomendada'));
assert(dashboard32.includes('Injury reported'));
assert.equal((dashboard32.match(/class="mb31-person mb34-tone"/g)||[]).length,9);
assert(dashboard32.includes('Jugadores a seguir'));
assert(ctx.mbcc32Home_(a31).includes('Alineación actual de Sleeper'));
console.log('CONTROL_CENTER_DESKTOP32_OK: full-width sidebar, all eight modules, responsive columns, nine player cards, GM gate and safe refresh');

vm.runInContext(read('apps_script/moneyball_kdef.gs').toString(),ctx);
const kRules={fgm_0_19:3,fgm_20_29:3,fgm_30_39:3,fgm_40_49:4,fgm_50_59:5,fgm_60p:6,fgmiss:-1,xpm:1,xpmiss:-1,sack:1,int:2,fum_rec:2,ff:1,def_td:6,safe:2,blk_kick:2,pts_allow_0:10,pts_allow_1_6:7,pts_allow_7_13:4,pts_allow_14_20:1,pts_allow_21_27:0,pts_allow_28_34:-1,pts_allow_35p:-4};
const kGame={fg_made_0_19:'0',fg_made_20_29:'0',fg_made_30_39:'1',fg_made_40_49:'1',fg_made_50_59:'1',fg_made_60_:'1',fg_att:'5',fg_made:'4',pat_att:'3',pat_made:'2'};
assert.equal(ctx.mbstKick_(kGame,kRules).points,18);
assert.equal(ctx.mbstKick_({...kGame,fg_made_60_:''},kRules),null);
assert.equal(ctx.mbstKick_({...kGame,fg_made:'3'},kRules),null);
assert.equal(ctx.mbstCount_('0.0'),0);
assert.equal(ctx.mbstCount_(''),null);
assert.throws(()=>ctx.mbstRules_({...kRules,fgmiss:undefined}),/scoring/);
const schedule=new Map();
for(let w=1;w<=9;w++){for(const [t,o] of [['DET','CHI'],['PIT','BAL'],['NE','BUF']])schedule.set(w+'|'+t,{opponent:o,completed:w<9});}
const obsScores=new Map([[1,new Map([['123',18],['PIT',0],['NE',-2]])],[2,new Map([['123',17]])]]);
const kickerRows=[1,2].map(week=>({week,id:'123',name:'Synthetic',team:'DET',opponent:'CHI',event:ctx.mbstKick_(kGame,kRules)}));
const obs=ctx.mbstObservations_(obsScores,kickerRows,schedule,8,kRules);
assert.equal(obs.recon.matched,1);assert.equal(obs.recon.mismatched,1);
assert.equal(obs.rows.filter(p=>p.position==='DEF').length,2);
assert.equal(obs.rows.find(p=>p.id==='PIT').actual,0);
const hist=[];for(let w=1;w<=8;w++){for(let i=0;i<6;i++){hist.push({week:w,position:'K',id:'k'+i,opponent:'CHI',actual:7+i+w%2,event:{fgAttempts:2,fgMade:1,patAttempts:3,patMade:3}});hist.push({week:w,position:'DEF',id:'d'+i,opponent:'BAL',actual:6+i-w%2});}}
const replay=ctx.mbstReplay_(hist,8);assert(replay.length>0);assert(replay.every(x=>x.week>=5));
const altered=hist.map(r=>r.week===8?{...r,actual:999}:r);
const before=ctx.mbstReplay_(hist,8).filter(r=>r.week===8).map(r=>r.adaptive);
const kdefAfter=ctx.mbstReplay_(altered,8).filter(r=>r.week===8).map(r=>r.adaptive);
assert.equal(JSON.stringify(before),JSON.stringify(kdefAfter));
const wts=ctx.mbstWeights_(replay,'K',9);assert(Math.abs(Object.values(wts).reduce((s,x)=>s+x,0)-1)<1e-10);
const modelRef=(position,points)=>({position,points,state:'CONDITIONAL_REFERENCE_ONLY',decisionAuthorized:false,opponent:'TEST',sample:7});
const candidateRows=[...a31.rows.filter(p=>!['K','DEF'].includes(p.position)),{id:'k',name:'Kicker',position:'K',slot:'K',state:'SIN_MODELO',adaptive:null},{id:'def',name:'DST A',position:'DEF',slot:'DEF',state:'SIN_MODELO',adaptive:null},{id:'def2',name:'DST B',position:'DEF',slot:'BANCA',state:'SIN_MODELO',adaptive:null}];
const fullA={...a31,rows:candidateRows,gmReview:undefined,specialTeams:{status:'SHADOW',byId:{k:modelRef('K',8),def:modelRef('DEF',6),def2:modelRef('DEF',10)}}};
const full=ctx.mbstFull_(fullA,ctx.mbccOptimizer_);
assert.equal(full.status,'CONDITIONAL_MIXED_SCORING');assert.equal(full.assignment.length,9);
assert.equal(full.def.id,'def2');assert.equal(full.total,full.offense+18);assert.equal(full.authorization,false);
assert.equal(ctx.mbstFull_({...fullA,specialTeams:{status:'STALE'}},ctx.mbccOptimizer_).status,'PENDING');
const incomplete=ctx.mbstFull_({...fullA,specialTeams:{status:'SHADOW',byId:{k:modelRef('K',8)}}},ctx.mbccOptimizer_);
assert.equal(incomplete.status,'INCOMPLETE');
assert(ctx.mbstFullHtml_(fullA).includes('scoring BRR completo'));
console.log('CONTROL_CENTER_KDEF_OK: distance and PAT scoring, missing values, true zero and negative DST, temporal replay, adaptive weights and all known nine-slot selections');

const kEventHistory=hist.filter(r=>r.position==='K').map(r=>({...r,event:{...r.event,fgPoints:5,patPoints:3}}));
const eventK=ctx.mbstPredict_(kEventHistory,'K','k0','CHI',9);
assert.equal(eventK.eventStatus,'FG_PAT_OPORTUNIDADES');
assert(Number.isFinite(eventK.components.events));
const pbpRows=[];for(let w=1;w<=8;w++)for(let i=0;i<6;i++)pbpRows.push({week:w,team:i===0?'PIT':'OTHER'+i,opponent:'BAL',sacks:i===0?4:2,interceptions:1});
const eventCtx={status:'OBSERVED_PBP',rows:pbpRows,scoring:kRules};
const dHist=hist.filter(r=>r.position==='DEF').map(r=>({...r,id:r.id==='d0'?'PIT':r.id}));
const eventD=ctx.mbstPredict_(dHist,'DEF','PIT','BAL',9,eventCtx);
assert.equal(eventD.eventStatus,'SACK_INT_PBP');
assert(Number.isFinite(eventD.components.events));
const futureCtx={...eventCtx,rows:[...pbpRows,{week:9,team:'PIT',opponent:'BAL',sacks:99,interceptions:99}]};
assert.equal(ctx.mbstPredict_(dHist,'DEF','PIT','BAL',9,futureCtx).components.events,eventD.components.events);
assert.equal(ctx.mbstPredict_(dHist,'DEF','PIT','BAL',9,{status:'MISSING'}).eventStatus,'EVENTOS_INSUFICIENTES_USA_RECIENTE');
console.log('KDEF_EVENTS_OK: component forecasts use only previous weeks, missing PBP fallback explicit');

const target85=ctx.mbstPointAccuracy_([0,10,20,-2,50],[5,13,27,0,1]);
assert.equal(JSON.stringify(target85.hits),JSON.stringify({"3":2,"5":3,"7":4}));
assert.equal(target85.rates["5"],.6);
assert.equal(ctx.mbstPointAccuracy_([],[]).rates["5"],null);
assert.equal(ctx.mbstPointAccuracy_(Array(20).fill(0),[...Array(17).fill(0),20,20,20]).goal_met_on_sample,false);
assert.throws(()=>ctx.mbstPointAccuracy_([null],[0]),/conciliados/);
assert.equal(ctx.mbstMetrics_(replay,'K').pointAccuracy.adaptive.n,replay.filter(x=>x.position==='K').length);
console.log('TARGET85_KDEF_OK: fixed denominator, explicit missing and strict goal threshold');

const t85Rows=fullA.rows.map(p=>({...p,slot:p.id==='def2'?'BANCA':p.slot}));
const t85Starters=t85Rows.filter(p=>!['BANCA','IR'].includes(p.slot)).map(p=>p.id);
const t85Radar={week:13,observedAt:'2026-12-01T18:00:00Z',scoring_settings:kRules,teams:[{roster_id:1,players:t85Rows.map(p=>p.id),starters:t85Starters}]};
const t85A={...fullA,rows:t85Rows,week:13,kickoff:'2026-12-03T20:00:00Z',observedAt:t85Radar.observedAt,generatedAt:'2026-12-01T18:00:00Z',sourceVintage:'test',specialTeams:{...fullA.specialTeams,recordHash:'test'}};
const t85Config={rosterId:1,specialTeamsSeason:2026};
const t85Record=ctx.mbt85Capture_(t85A,t85Radar,t85Config,'2026-12-01T19:00:00Z');
assert.equal(t85Record.rows.filter(p=>p.starter).length,9);
assert.throws(()=>ctx.mbt85Capture_(t85A,t85Radar,t85Config,'2026-12-04T00:00:00Z'),/ventana/);
const t85Actual=t85Record.rows.filter(p=>p.points!==null).map(p=>[p.id,p.points]);
const t85Outcome={...t85Radar,week:14,previousWeek:13,closure:'NOT_CERTIFIED',previousMatchups:[{roster_id:1,players:t85Actual.map(x=>x[0]),starters:t85Starters,players_points:Object.fromEntries(t85Actual)}]};
const t85Grade=ctx.mbt85Grade_(t85Record,t85Outcome,t85Config);
assert.equal(t85Grade.status,'OBSERVED_NOT_CERTIFIED');
assert.equal(t85Grade.overall.rates['5'],1);
assert.equal(t85Grade.team.complete,true);
assert.equal(t85Grade.team.hitWithin10Percent,true);
const t85Missing=JSON.parse(JSON.stringify(t85Outcome));delete t85Missing.previousMatchups[0].players_points[t85Starters[0]];
const t85Partial=ctx.mbt85Grade_(t85Record,t85Missing,t85Config);
assert.equal(t85Partial.team.complete,false);
assert.equal(t85Partial.overall.emitted,t85Grade.overall.emitted);
assert.equal(t85Partial.overall.n,t85Grade.overall.n-1);
assert.equal(t85Partial.unmatched.length,1);
assert.equal(ctx.mbt85Grade_(t85Record,{...t85Outcome,previousWeek:12},t85Config).status,'PENDING');
console.log('TARGET85_PRIVATE_OK: pregame capture, observed-only grading, no fabricated zero, complete nine-slot total gate');

const premium34={...fullA,gmReview:g31,week:13,previousWeek:12};
const k34=premium34.rows.find(p=>p.id==='k'),d34=premium34.rows.find(p=>p.id==='def'),bye34=premium34.rows.find(p=>p.id==='bye');
assert.equal(ctx.mbcc34Reference_(premium34,k34).points,8);
assert.equal(ctx.mbcc34Reference_(premium34,d34).points,6);
assert.equal(ctx.mbcc34Reference_({...premium34,specialTeams:{status:'STALE'}},k34).points,null);
assert.equal(ctx.mbcc34Reference_({...premium34,gate:'REVISAR_BLOQUEOS'},k34).points,null);
assert.equal(ctx.mbcc34Reference_(premium34,bye34).points,null);
assert.equal(ctx.mbcc34Status_(premium34,bye34).tone,'calendar');
assert.equal(ctx.mbcc34Status_(premium34,premium34.rows.find(p=>p.id==='c')).tone,'risk');
assert.equal(ctx.mbcc34Status_(premium34,premium34.rows.find(p=>p.id==='q')).label,'Salud por confirmar');
assert.equal(ctx.mbcc34Status_(premium34,k34).tone,'info');
const roster34=ctx.mbcc34Roster_(premium34);
assert(roster34.includes('id="mb34Group"'));
assert(roster34.includes('id="mb34Pos"'));
assert.equal((roster34.match(/ data-roster-card/g)||[]).length,premium34.rows.length);
assert(roster34.includes('Modelo experimental'));
assert(roster34.includes('data-tone="risk"'));
assert(roster34.includes('data-tone="watch"'));
assert(roster34.includes('data-tone="calendar"'));
assert(roster34.includes('data-group="starter"'));
assert(roster34.includes('data-group="bench"'));
const acc34=ctx.mbcc34AccuracyData_({...premium34,specialTeams:{...premium34.specialTeams,metrics:{K:{pointAccuracy:{adaptive:{n:10,hits:{3:4,5:7,7:9},rates:{3:.4,5:.7,7:.9}}},mae:{adaptive:4,season:5}}}}},{retrospective:{2026:{QB:{pointAccuracy:{adaptive_ensemble:{n:20,hits:{3:7,5:12,7:16},rates:{3:.35,5:.6,7:.8}}},metrics:{adaptive_ensemble:{mae:5},season_mean:{mae:6}}}}}});
assert.equal(acc34.length,6);
assert.equal(acc34[0].rates['5'],.6);
assert.equal(acc34.find(x=>x.pos==='K').rates['5'],.7);
assert.equal(acc34.find(x=>x.pos==='DEF').rates,null);
assert.notEqual(acc34[0].basis,acc34.find(x=>x.pos==='K').basis);
// DOM-level filter behavior, without external browser dependencies.
const group34={value:'risk'},pos34={value:''},count34={},empty34={};
const cards34=[{dataset:{group:'starter',pos:'RB',risk:'true',watch:'false',bye:'false'}},{dataset:{group:'bench',pos:'WR',risk:'false',watch:'true',bye:'false'}}];
const groups34=cards34.map(c=>({querySelector:()=>c.hidden?null:c}));
ctx.document={getElementById:id=>({mb34Group:group34,mb34Pos:pos34,mb34Count:count34,mb34Empty:empty34})[id]||null,querySelectorAll:q=>q==='[data-roster-card]'?cards34:groups34};
ctx.mbcc34Client_();
assert.equal(count34.textContent,'1 jugadores');assert.equal(cards34[1].hidden,true);
group34.value='watch';group34.onchange();assert.equal(cards34[0].hidden,true);assert.equal(cards34[1].hidden,false);
pos34.value='RB';pos34.onchange();assert.equal(empty34.hidden,false);
delete ctx.document;
console.log('PREMIUM34_OK: shared K/DEF view, freshness, semantic status, six-position accuracy without mixed aggregate, functional filters');

vm.runInContext(read('apps_script/moneyball_shared_health.gs').toString(),ctx);
const healthTime35='2026-12-01T18:00:00Z',healthNow35=Date.parse(healthTime35)+1000;
const player35=(id,injury)=>({player_id:id,position:'RB',team:'NYG',active:true,status:'Active',injury_status:injury});
const cat35={'1':player35('1',null),'2':player35('2','Questionable'),'3':player35('3','Out'),'4':player35('4','IR'),'5':player35('5','Doubtful'),'6':player35('6',null),'7':player35('7',null),'8':player35('8','Unexpected')};
delete cat35['6'].injury_status;cat35['7'].active=false;
const roster35=[{players:['1','2','3','4','5','6','7','8','9','PIT'],reserve:[],taxi:[]}];
const body35=ctx.mbhBuild_(cat35,roster35,13,healthTime35,null);
const snapshot35={...body35,hash:ctx.mbccAuditHash_(body35)},radar35={week:13,observedAt:new Date(healthNow35).toISOString(),injuryStatus:'SLEEPER_DAILY_SNAPSHOT',healthSnapshot:snapshot35};
assert(ctx.mbcc35HealthSnapshot_(radar35,healthNow35));
assert.equal(ctx.mbcc35HealthSnapshot_(radar35,healthNow35+27*3600000),null);
assert.equal(ctx.mbcc35HealthSnapshot_({...radar35,week:14},healthNow35),null);
assert.equal(ctx.mbcc35HealthSnapshot_({...radar35,healthSnapshot:{...snapshot35,hash:'bad'}},healthNow35),null);
assert.equal(ctx.mbcc35Medical_(snapshot35,'1').code,'CLEAR');
assert.equal(ctx.mbcc35Medical_(snapshot35,'2').code,'Q');
assert.equal(ctx.mbcc35Medical_(snapshot35,'3').blocked,true);
assert.equal(ctx.mbcc35Medical_(snapshot35,'4').blocked,true);
assert.equal(ctx.mbcc35Medical_(snapshot35,'5').code,'D');
for(const id of ['6','7','9','PIT'])assert.equal(ctx.mbcc35Medical_(snapshot35,id).code,'UNKNOWN');
assert.equal(ctx.mbcc35Medical_(snapshot35,'8').code,'OTHER');
const next35=ctx.mbhBuild_({'2':player35('2',null)},[{players:['2']}],14,'2026-12-02T18:00:00Z',snapshot35);
assert.equal(ctx.mbcc35Medical_(next35,'2').code,'RECOVERY');
const green35={...premium34.rows.find(p=>p.id==='q'),medical:ctx.mbcc35Medical_(snapshot35,'1')};
assert.equal(ctx.mbcc34Status_(premium34,green35).tone,'positive');
const risk35={...premium34.rows.find(p=>p.id==='c'),medical:ctx.mbcc35Medical_(snapshot35,'1')};
assert.equal(ctx.mbcc34Status_(premium34,risk35).tone,'risk');
const outA35={...fixture,rows:fixture.rows.map(p=>p.id==='a'?{...p,medical:ctx.mbcc35Medical_(snapshot35,'3')}:p)};
const out35=ctx.mbccOptimizer_(outA35,{},[]);
assert(out35.central&&!out35.central.assignment.some(p=>p.id==='a'));
assert.equal(outA35.rows.find(p=>p.id==='a').adaptive,20);
assert.equal(ctx.mbcc34Reference_(outA35,outA35.rows.find(p=>p.id==='a')).points,null);
assert(ctx.mbcc31Alerts_(outA35).includes('OUT'));
assert.equal(ctx.mbcc34Status_(outA35,outA35.rows.find(p=>p.id==='a')).tone,'danger');
console.log('SHARED_HEALTH35_OK: no injury label versus missing, Q/D/OUT/IR, expiry, integrity, prior risk and no absent selections');

const recovering35=ctx.mbcc35Medical_(next35,'2');
const dated35={status:'CONDITIONAL_GM_REVIEW',reviewedAt:'2026-12-02T18:00:00Z',healthEvidence:[{id:'2',kind:'CLEARED',reportedAt:'2026-12-02T17:00:00Z',source:'Synthetic official clearance'}]};
assert.equal(ctx.mbcc35ApplyReport_(recovering35,dated35,'2').code,'CLEAR');
assert.equal(ctx.mbcc35ApplyReport_(recovering35,{...dated35,healthEvidence:[{...dated35.healthEvidence[0],reportedAt:'2026-12-01T17:00:00Z'}]},'2').code,'RECOVERY');
assert.equal(ctx.mbcc35ApplyReport_(ctx.mbcc35Medical_(snapshot35,'3'),{...dated35,healthEvidence:[{...dated35.healthEvidence[0],id:'3'}]},'3').blocked,true);
assert.equal(ctx.mbcc35ApplyReport_(ctx.mbcc35Medical_(snapshot35,'2'),dated35,'2').code,'Q');
assert.equal(ctx.mbcc35ApplyReport_(ctx.mbcc35Medical_(snapshot35,'1'),{...dated35,healthEvidence:[{...dated35.healthEvidence[0],id:'1',kind:'INJURY_DNP'}]},'1').code,'OTHER');
console.log('SHARED_HEALTH_REPORT_OK: dated corroboration, no override of current Q/OUT, no stale clearance');

{
  const from = (day,time) => Date.parse(day+'T'+time+':00-05:00');
  const thursday = from('2026-12-03','20:15');
  const early = from('2026-12-06','13:00');
  const late = from('2026-12-06','16:25');
  const night = from('2026-12-06','20:20');
  const monday = from('2026-12-07','20:15');
  const player = (id, position, slot, reference, kickoff=early, lock='OPEN', extra={}) =>
    ({id,name:id,position,slot,reference,kickoff,lock,...extra});
  const rows = [
    player('q','QB','QB',40,thursday,'LOCKED',{actual:0}),
    player('early','RB','RB1',10,early,'LOCKED',{actual:6}),
    player('night','RB','RB2',11,night),
    player('r','WR','WR1',11),player('monday','WR','WR2',12,monday,'OPEN',{risk:true}),
    player('te','TE','TE',4),player('late','RB','WRRB_FLEX',8,late),
    player('k','K','K',7),player('def','DEF','DEF',9),
    player('lockedBench','RB','BANCA',100,thursday,'LOCKED'),
    player('bye','WR','BANCA',100,null,'BYE'),
    player('postponed','WR','BANCA',100,null,'UNKNOWN'),
    player('inactive','WR','BANCA',100,late,'OPEN',{absent:true}),
    player('replacement','WR','BANCA',20,late),
    player('illegalFlex','TE','BANCA',18,night)
  ];
  const result = ctx.mbccLateSolve_(rows);
  const slots = Object.fromEntries(result.best.assignment.map(x=>[x.slot,x.id]));
  assert.equal(result.status,'COBERTURA_PARCIAL');
  assert.equal(slots.QB,'q');
  assert.equal(slots.RB1,'early');
  assert.equal(slots.TE,'illegalFlex');
  assert.equal(slots.WRRB_FLEX,'monday');
  assert.equal(result.lockedPoints,6);
  assert(result.delta > 0);
  assert.equal(result.planB[0].backup,null);
  assert(!Object.values(slots).some(x=>['lockedBench','bye','postponed','inactive'].includes(x)));
  assert.equal(ctx.mbccLateSolve_([...rows,rows[0]]).best,null);
  const uncertain = rows.map(p => p.id === 'q' ? {...p,lock:'UNKNOWN',kickoff:null} : p);
  const partial = ctx.mbccLateSolve_(uncertain);
  assert.equal(partial.best.assignment[0].id,'q');
  assert.equal(partial.delta,null);
  assert(partial.best.assignment.some(p=>p.id==='replacement'));
  console.log('CONTROL_CENTER_LATE_SWAP_OK: Thursday through Monday, observed zero, locked slots and bench, FLEX, BYE, postponement, inactive and missing late backup.');
}

{
  const hash = bytes => crypto.createHash('sha256').update(Buffer.from(bytes)).digest();
  ctx.Utilities.DigestAlgorithm = {SHA_256:'SHA_256'};
  ctx.Utilities.computeDigest = (_,bytes) => Array.from(hash(bytes));
  ctx.Utilities.newBlob = text => ({getBytes:()=>Buffer.from(text,'utf8')});
  const at = Date.parse('2026-12-06T18:00:00Z');
  const stamp = ms => new Date(ms).toISOString();
  const event = {playerId:'c',season:2026,week:13,kind:'DESIGNATION',value:'OUT',
    id:'official-out',quality:'OFFICIAL',sourceUrl:'https://www.chiefs.com/news/report',
    sourceHash:'3'.repeat(64),publishedAt:stamp(at-2000),acquiredAt:stamp(at-1000),expiresAt:stamp(at+3600000)};
  const body = {schemaVersion:1,season:2026,week:13,authorization:false,
    projectionAdjustment:null,generatedAt:stamp(at-500),events:[event],failures:[],
    availability:{c:{status:'UNAVAILABLE',driverId:event.id}}};
  const packed = data => {
    const payload = JSON.stringify(data);
    return ctx.mbccVerifyLive_(payload,hash(payload).toString('hex'),2026,13,at);
  };
  const condition = {code:'UNKNOWN',label:'Pendiente',blocked:false};
  const rows = fixture.rows.map(p=>({...p,kickoff:at+1000,lock:p.id==='bye'?'BYE':'OPEN',reference:p.adaptive ?? 3,
    reserve:false,absent:false}));
  rows.find(p=>p.id==='c').reference=50;
  assert(ctx.mbccLateSolve_(rows).best.assignment.some(p=>p.id==='c'));
  const medical = ctx.mbccApplyLive_(condition,'c',packed(body),at);
  assert.equal(medical.blocked,true);
  const updated = rows.map(p=>p.id==='c'?{...p,absent:medical.blocked}:p);
  assert(!ctx.mbccLateSolve_(updated).best.assignment.some(p=>p.id==='c'));
  assert.equal(updated.find(p=>p.id==='c').reference,50);
  const rumor = ctx.mbccApplyLive_(condition,'c',packed({...body,events:[{...event,quality:'UNCONFIRMED'}]}),at);
  assert.equal(rumor.blocked,false);
  const activeLimited = packed({...body,events:[{...event,value:'ACTIVE'},{...event,kind:'PARTICIPATION_LIMIT',value:'LIMITED',id:'limited'}],
    availability:{c:{status:'ACTIVE',driverId:event.id}}});
  const m = ctx.mbccApplyLive_(condition,'c',activeLimited,at);
  assert.equal(m.code,'AVAILABLE');
  assert.equal(m.workloadLimited,true);
  assert.throws(()=>ctx.mbccVerifyLive_(JSON.stringify(body),'bad',2026,13,at),/Hash/);
  assert.throws(()=>packed({...body,generatedAt:stamp(at-73*3600000)}),/desactualizada/);
  const displayed = ctx.mbccLateHtml_({rows:[{name:'c',medical}],lateSwap:{...ctx.mbccLateSolve_(updated),sources:[],
    observedAt:at,nextDeadline:at+1000,projectionVintage:'vintage',ownPoints:31,opponentPoints:26}});
  assert(displayed.includes('Reporte oficial') && displayed.includes('OUT'));
  console.log('CONTROL_CENTER_LIVE_EVIDENCE_OK: official OUT reoptimizes, rumor does not adjust, active with workload limit, source and hash verification.');
}

{
  const roster = {roster_id:1,players:['starter'],starters:['starter']};
  const rosters = [roster,...Array.from({length:9},(_,i)=>({roster_id:i+2}))];
  const m = {roster_id:1,starters:['starter'],matchup_id:1,points:0,players_points:{starter:0}};
  const matches = [m,...Array.from({length:9},(_,i)=>({roster_id:i+2,matchup_id:i+1,points:20}))];
  const l = {season:'2026',settings:{num_teams:10,best_ball:0,max_subs:0},
    roster_positions:['QB','RB','RB','WR','WR','TE','WRRB_FLEX','K','DEF','BN']};
  const games = [{week:13,date:'2026-12-03',home:'LAR',away:'KC',status:'complete',game_id:'1'},
    {week:13,date:'2026-12-06',home:'CAR',away:'MIN',status:'pre_game',game_id:'2'},
    {week:13,date:'2026-12-07',home:'SEA',away:'DAL',status:'delayed',game_id:'3'}];
  const csv = [['season','week','game_type','gameday','gametime','home_team','away_team'],
    ['2026','13','REG','2026-12-03','20:15','LA','KC'],
    ['2026','13','REG','2026-12-06','13:00','MIN','CAR'],
    ['2026','13','REG','2026-12-07','20:15','SEA','DAL']];
  ctx.Utilities.parseDate = date => new Date(date.replace(' ','T')+':00-05:00');
  ctx.Utilities.formatDate = instant => new Date(instant.getTime()-5*3600000).toISOString().slice(0,16).replace('T',' ');
  const at = Date.parse('2026-12-05T22:00:00Z');
  const load = (league=l,r=roster) => ctx.mbccLateInputs_(league,rosters,matches,games,csv,2026,13,r,at);
  const s = load();
  assert.equal(s.teams.KC.lock,'LOCKED');
  assert.equal(s.teams.KC.kickoff,Date.parse('2026-12-04T01:15:00Z'));
  assert.equal(s.teams.CAR.lock,'UNKNOWN');
  assert.equal(s.teams.DAL.lock,'UNKNOWN');
  assert.equal(s.ownPoints,0);
  assert.throws(()=>load({...l,settings:{...l.settings,max_subs:1}}),/AutoSubs/);
  assert.throws(()=>load(l,{...roster,starters:['other']}),/cambiaron/);
  console.log('CONTROL_CENTER_LATE_INPUTS_OK: corroborates dates and opponents, locks with timezone, preserves zeros, refuses unverified AutoSubs and roster drift.');
}

{
  const p={id:'sample',name:'Alternative',position:'RB',slot:'BANCA',lock:'OPEN',kickoff:100,
    reference:50,absent:true,medical:{blocked:true,label:'OUT',live:{id:'event',sourceUrl:'https://www.chiefs.com/news/report'}}};
  const rows=fixture.rows.map(r=>({...r,lock:r.id==='bye'?'BYE':'OPEN',kickoff:100,reference:r.adaptive??3}));
  rows.push(p);
  const result=ctx.mbccLateSolve_(rows);
  const change=ctx.mbccLiveChange_(rows,{sample:{code:'CLEAR',label:'Clear',blocked:false}},result);
  assert(change.before.some(row=>row.id==='sample'));
  assert(!change.after.some(row=>row.id==='sample'));
  assert(change.pendingDelta<0);
  assert.equal(change.referenceAdjustment,null);
  assert.equal(p.reference,50);
  console.log('CONTROL_CENTER_OFFICIAL_IMPACT_OK: compares the same slot locks before and after the official update.');
}

{
  const now = Date.parse('2026-12-02T04:00:00Z');
  const e={kind:'HEALTH',player_id:'42',summary:'<b>Reporte secundario</b>',
    source_url:'https://example.invalid/report',event_at:'2026-12-01T20:00:00Z',
    published_at:'2026-12-01T21:00:00Z',observed_at:'2026-12-01T22:00:00Z',value:'OUT'};
  const packet={schemaVersion:1,channel:'AUTOMATION_REVIEW',producer:'RADAR_MONEYBALL',season:2026,week:13,
    created_at:'2026-12-01T23:00:00Z',review_only:true,claims:[e]};
  function file(record, {hashMismatch=false,share='PRIVATE'}={}) {
    const payload = JSON.stringify(record);
    const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
    const text = JSON.stringify({payload:hashMismatch?payload+' ':payload,sha256});
    return {getName:()=>('_MBCC_NOTICE_'+sha256+'.json'),getSize:()=>Buffer.byteLength(text),
      getSharingAccess:()=>share,getEditors:()=>[],getViewers:()=>[],
      getBlob:()=>({getDataAsString:()=>text})};
  }
  const current=file(packet), repeat=file({...packet,producer:'MONEYBALL_PREKICKOFF'}),
    corrupt=file(packet,{hashMismatch:true}), shared=file(packet,{share:'PUBLIC'});
  const it=()=>{let i=0,rows=[current,repeat,corrupt,shared];return {hasNext:()=>i<rows.length,next:()=>rows[i++]};};
  ctx.DriveApp={Access:{PRIVATE:'PRIVATE'},getFolderById:()=>({getSharingAccess:()=>'PRIVATE',
    getEditors:()=>[],getViewers:()=>[],getFiles:it})};
  const res=ctx.mbccReadAutomationNotices_({automationInboxFolderId:'fake'},2026,13,now);
  assert.equal(res.notices.length,1);
  assert.equal(res.rejected,2);
  assert.equal(res.notices[0].status,'REVIEW_ONLY');
  assert.equal(res.notices[0].value,undefined);
  assert(!ctx.mbccAutomationHtml_(res).includes('<b>Reporte secundario</b>'));
  assert(ctx.mbccAutomationHtml_(res).includes('&lt;b&gt;'));
  assert.equal(ctx.mbccVerifyAutomationNotice_(current,2026,14,now).length,0);
  assert.equal(ctx.mbccVerifyAutomationNotice_(current,2026,13,now+100000000).length,0);
  assert.throws(()=>ctx.mbccVerifyAutomationNotice_(file({...packet,review_only:false}),2026,13,now),/Formato/);
  console.log('CONTROL_CENTER_AUTOMATION_INBOX_OK: owner-only readback, integrity, deduplication, stale handling, escaped display and separation from medical eligibility.');
}

{
  const rows=fixture.rows.map(r=>({...r,lock:r.id==='bye'?'BYE':'OPEN',kickoff:100,reference:r.adaptive??3}));
  const current=rows.find(p=>p.slot==='DEF');
  current.name='Pittsburgh';
  current.reference=5;
  const candidate=rows.find(p=>p.position==='DEF' && p.slot==='BANCA');
  candidate.name='New England';
  candidate.reference=10;
  const favorable=ctx.mbccLateSolve_(rows);
  assert.equal(favorable.best.assignment.find(x=>x.slot==='DEF').id,candidate.id);
  const guarded=ctx.mbccLateDefenseGuard_(rows);
  assert.equal(guarded.best.assignment.find(x=>x.slot==='DEF').id,current.id);
  assert.equal(guarded.defenseReview.recommendationAllowed,false);
  assert.match(guarded.defenseReview.reason,/GM-DEF-001/);
  current.lock='BYE';
  const emergency=ctx.mbccLateDefenseGuard_(rows);
  assert.equal(emergency.best.assignment.find(x=>x.slot==='DEF').id,candidate.id);
  assert.equal(emergency.authorization,false);
  console.log('CONTROL_CENTER_GM_DEF_001_OK: projected gain stays conditional with unresolved scoring, a verified bye leaves a legal contingency.');
}
