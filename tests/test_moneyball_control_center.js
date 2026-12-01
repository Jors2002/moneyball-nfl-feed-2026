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
