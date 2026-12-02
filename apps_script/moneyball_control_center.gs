/**
 * MONEYBALL CONTROL CENTER 1.0 — private read-only Apps Script web app.
 * Install in a NEW standalone Apps Script project. Deploy MYSELF only.
 * Define moneyballControlConfig_ in a private project file (never GitHub).
 * No Sleeper writes, triggers, API keys, or private data published.
 */
const MBCC_VERSION = '3.5.0';
const MBCC_BASE = 'https://raw.githubusercontent.com/Jors2002/moneyball-nfl-feed-2026/main/data/';
const MBCC_SLOTS = ['QB','RB1','RB2','WR1','WR2','TE','WRRB_FLEX','K','DEF'];

function mbccAssert_(ok, message) { if (!ok) throw new Error(message); }
function mbccConfig_() {
  mbccAssert_(typeof moneyballControlConfig_ === 'function', 'Falta la configuración privada.');
  const c = moneyballControlConfig_();
  mbccAssert_(c && typeof c.radarFileId === 'string' && c.radarFileId && Number.isInteger(c.rosterId) && c.rosterId > 0, 'Configuración inválida.');
  return c;
}
function mbccOwner_() {
  const active = Session.getActiveUser().getEmail();
  const effective = Session.getEffectiveUser().getEmail();
  mbccAssert_(active && effective && active.toLowerCase() === effective.toLowerCase(), 'Acceso denegado: solo propietario.');
}
function mbccHash_(bytes) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes).map(function(x){return ('0'+(x & 255).toString(16)).slice(-2);}).join('');
}
function mbccFetch_(path) {
  const r = UrlFetchApp.fetch(MBCC_BASE + path, {muteHttpExceptions:true,followRedirects:true});
  mbccAssert_(r.getResponseCode() === 200, 'Fuente pública no disponible: '+path);
  return {data:JSON.parse(r.getContentText('UTF-8')),hash:mbccHash_(r.getContent())};
}
function mbccNumber_(v) {return typeof v === 'number' && Number.isFinite(v);}
function mbccStamp_(v) {const n=Date.parse(v);mbccAssert_(Number.isFinite(n),'Fecha inválida.');return n;}
function mbccValidate_(radar, view, shadow, receipt, hashes, now) {
  mbccAssert_(radar.schemaVersion===1 && Array.isArray(radar.teams) && Array.isArray(radar.slots) &&
    JSON.stringify(radar.slots)===JSON.stringify(MBCC_SLOTS) && radar.executionAuthorized===false, 'Radar incompatible.');
  mbccAssert_(radar.teams.length===10 && new Set(radar.teams.map(t=>t.roster_id)).size===10 &&
    radar.scoring_settings && Object.keys(radar.scoring_settings).length>0, 'Cobertura de liga insuficiente.');
  mbccAssert_(view.schemaVersion===1 && view.status==='CONDITIONAL_RESEARCH_VIEW' && view.decisionAuthorized===false &&
    shadow.schemaVersion===1 && shadow.status==='ARCHIVED_PREGAME_SHADOW' && shadow.productionAuthorized===false &&
    ['SUCCESS','PARTIAL'].includes(receipt.status), 'Contratos públicos inválidos.');
  mbccAssert_(view.shadowSha256===hashes.shadow && view.coreReceiptSha256===hashes.receipt, 'Hashes públicos no coinciden; vuelve a cargar.');
  mbccAssert_(view.targetWeek===radar.week && shadow.targetWeek===radar.week && receipt.targetWeek===radar.week &&
    view.season===shadow.season && view.season===receipt.season &&
    view.asOfWeek===shadow.asOfWeek && view.asOfWeek===receipt.asOfWeek &&
    view.referenceVintage===shadow.referenceVintage && view.referenceVintage===receipt.forecastVintage &&
    view.shadowGeneratedAt===shadow.generatedAt, 'Semana o versión incompatible.');
  mbccAssert_(view.scoring && shadow.scoring && view.scoring.basis===shadow.scoring.basis &&
    view.scoring.pass_int_points===shadow.scoring.pass_int_points && view.scoring.pass_int_points===radar.scoring_settings.pass_int,
    'Scoring base incompatible.');
  const observed=mbccStamp_(radar.observedAt), generated=mbccStamp_(view.generatedAt),
    kickoff=mbccStamp_(view.earliestKickoff), shadowTime=mbccStamp_(shadow.generatedAt);
  mbccAssert_(observed<=now && generated<=now && shadowTime<=generated && shadowTime<kickoff &&
    kickoff===mbccStamp_(shadow.earliestKickoff), 'Fechas o kickoff incoherentes.');
  mbccAssert_(view.bySleeper && Object.keys(view.bySleeper).length===receipt.players, 'Cobertura del modelo incompatible.');
  const state = now-observed>3*3600000 ? 'RADAR_DESACTUALIZADO' :
    now>=kickoff ? 'REVISAR_BLOQUEOS' : now-generated>36*3600000 ? 'MODELO_DESACTUALIZADO' : 'REFERENCIAS_CONDICIONALES';
  return {state:state,observed:observed,generated:generated,kickoff:kickoff};
}
function mbccBuild_(radar,view,shadow,receipt,hashes,c,now) {
  const gate=mbccValidate_(radar,view,shadow,receipt,hashes,now);
  const own=radar.teams.find(t=>t.roster_id===c.rosterId);
  mbccAssert_(own && Array.isArray(own.players) && Array.isArray(own.starters) && own.starters.length===9 &&
    new Set(own.players).size===own.players.length && new Set(own.starters).size===9 &&
    own.starters.every(x=>own.players.includes(x)), 'Roster o titulares incompatibles.');
  const reserve=new Set(own.reserve||[]),health=mbcc35HealthSnapshot_(radar,now);
  const rows=own.players.map(function(id){
    const p=view.bySleeper[id], slot=own.starters.indexOf(id), fallback=(c.labels||{})[id];
    const state=reserve.has(id)?'IR':p?p.state:'SIN_MODELO';
    const allowed=gate.state==='REFERENCIAS_CONDICIONALES' && state==='CONDITIONAL_REFERENCE_ONLY' &&
      p && p.decisionAuthorized===false && mbccNumber_(p.adaptiveReference) && mbccNumber_(p.incumbentReference);
    return {id:id,name:p&&p.name||fallback||(/^[A-Z]{2,3}$/.test(id)?id+' DEF':'Jugador '+id),
      position:p&&p.position||(/^[A-Z]{2,3}$/.test(id)?'DEF':slot===7?'K':'N/D'),
      slot:slot>=0?MBCC_SLOTS[slot]:reserve.has(id)?'IR':'BANCA',state:state,medical:mbcc35Medical_(health,id),
      base:allowed?p.incumbentReference:null,adaptive:allowed?p.adaptiveReference:null,
      interval:allowed&&Array.isArray(p.adaptiveInterval80)&&p.adaptiveInterval80.length===2&&p.adaptiveInterval80.every(mbccNumber_)?p.adaptiveInterval80:null,
      precisionResearch:allowed?mbcc36Precision_(p.precisionResearch,p.position,p.adaptiveReference,view.precisionResearchStatus):null,
      last:radar.previousMatchups?.find(t=>t.roster_id===c.rosterId)?.players_points?.[id]??null,
      signals:p&&Array.isArray(p.roleSignals)?p.roleSignals:[]};
  }).sort((a,b)=>(MBCC_SLOTS.indexOf(a.slot)<0?99:MBCC_SLOTS.indexOf(a.slot))-(MBCC_SLOTS.indexOf(b.slot)<0?99:MBCC_SLOTS.indexOf(b.slot)));
  const st=own.settings||{};
  return {version:MBCC_VERSION,week:radar.week,gate:gate.state,observedAt:radar.observedAt,generatedAt:view.generatedAt,
    kickoff:view.earliestKickoff,record:st.wins+'-'+st.losses,priority:st.waiver_position,
    pf:mbccNumber_(st.fpts)&&mbccNumber_(st.fpts_decimal)?st.fpts+st.fpts_decimal/100:null,
    decisions:radar.registry?.structuredDecisions??null,scoringKeys:Object.keys(radar.scoring_settings).length,
    auditScoring:Object.fromEntries(['rec','pass_td','pass_int','fum_lost','rush_yd','rec_yd','pass_yd','rush_td','rec_td'].map(k=>[k,mbccNumber_(radar.scoring_settings[k])?radar.scoring_settings[k]:null])),
    rows:rows,counts:view.counts||{},previousWeek:radar.previousWeek,
    rosterCount:rows.length,decisionAuthorized:false,injuries:radar.injuryStatus,receiptStatus:receipt.status,
    sourceVintage:view.referenceVintage, suite:mbccSuiteData_(radar,view,c,gate.state)};
}
function mbccLoad_() {
  mbccOwner_();
  const c=mbccConfig_();
  const radar=JSON.parse(DriveApp.getFileById(c.radarFileId).getBlob().getDataAsString('UTF-8'));
  const v=mbccFetch_('learning/decision_view.json'), s=mbccFetch_('learning/latest_forecast.json'),
    r=mbccFetch_('_MONEYBALL8_PUBLICATION.json');
  const a=mbccBuild_(radar,v.data,s.data,r.data,{shadow:s.hash,receipt:r.hash},c,Date.now());
  try{a.gmReview=mbccGmReview_(a,mbccDecisionList_(mbccDocText_('decisions')).records,Date.now());}catch(e){a.gmReview={status:'UNAVAILABLE',reason:'No se pudo consultar el diario privado.'};}
  for(const p of a.rows)p.medical=mbcc35ApplyReport_(p.medical,a.gmReview,p.id);
  try{a.specialTeams=typeof mbstLoad_==='function'?mbstLoad_(a,radar,a.gate==='REVISAR_BLOQUEOS'):{status:'PENDING',reason:'Instala KDEF.gs.'};}catch(e){a.specialTeams={status:'PENDING',reason:'No se pudo verificar el archivo K/DEF: '+e.message};}
  if(a.specialTeams.status==='SHADOW')for(const p of a.rows){const v=a.specialTeams.byId[p.id];if(p.position==='N/D'&&v?.position==='K'&&p.slot==='BANCA')p.position='K';}
  const healthBeforeLive = Object.fromEntries(a.rows.map(p => [p.id,p.medical]));
  try{
    a.liveEvidence=mbccReadLive_(c, v.data.season, a.week, Date.now());
    for(const p of a.rows) p.medical=mbccApplyLive_(p.medical,p.id,a.liveEvidence,Date.now());
  }catch(e){a.liveEvidence={status:'UNVERIFIED',reason:e.message,events:[]};}
  try{a.lateSwap=mbccLoadLate_(a,radar,v.data,s.data,c,healthBeforeLive);}
  catch(e){a.lateSwap={status:'BLOQUEADO',reason:e.message};}
  try{a.automationNotices=mbccReadAutomationNotices_(c,v.data.season,a.week,Date.now());}
  catch(e){a.automationNotices={status:'UNVERIFIED',notices:[]};}
  return a;
}
function probarControlCenter() {
  const a=mbccLoad_();
  console.log('MBCC OK | S'+a.week+' | '+a.rosterCount+' jugadores | '+a.gate+' | '+a.scoringKeys+' reglas | '+a.decisions+' decisiones | sin movimientos');
}
function mbccEsc_(x) {return String(x===null||x===undefined?'—':x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function mbccFmt_(x) {return mbccNumber_(x)?x.toFixed(2):'N/D';}
function mbccHtml_(a) {
  const esc=mbccEsc_, fmt=mbccFmt_;
  const date=x=>esc(Utilities.formatDate(new Date(x),'America/Monterrey','dd/MM/yyyy HH:mm'));
  const state={CONDITIONAL_REFERENCE_ONLY:'Referencia condicional',EXCLUDED_BYE:'BYE',ROLE_REVIEW_REQUIRED:'Revisar rol',SCHEDULE_UNVERIFIED:'Calendario no verificado',SHADOW_MISSING:'Sin pronóstico',SIN_MODELO:'Sin modelo K/DEF u otro',IR:'IR',PREGAME_WINDOW_ENDED_RECHECK_LOCKS:'Revisar bloqueos'};
  const metrics=[['SEMANA',a.week],['RÉCORD',a.record],['WAIVER',a.priority],['PF',fmt(a.pf)],['ROSTER',a.rosterCount],['DECISIONES',a.decisions]];
  const tr=a.rows.map(p=>'<tr><td><span class="slot">'+esc(p.slot)+'</span></td><td><strong>'+esc(p.name)+'</strong><small>'+esc(p.position)+'</small></td><td>'+fmt(p.base)+'</td><td class="number">'+fmt(mbcc34Reference_(a,p).points)+'</td><td>'+ (mbcc34Reference_(a,p).interval?mbcc34Reference_(a,p).interval.map(fmt).join(' a '):'N/D')+'</td><td>'+fmt(p.last)+'</td><td>'+esc(mbcc34Reference_(a,p).label+' · '+mbcc34Status_(a,p).label)+'</td></tr>').join('');
  const options=a.rows.filter(p=>mbccNumber_(p.adaptive)&&['RB','WR'].includes(p.position)).map(p=>'<option value="'+esc(p.adaptive)+'" data-name="'+esc(p.name)+'">'+esc(p.name)+'</option>').join('');
  const cards=metrics.map(m=>'<div class="metric"><small>'+esc(m[0])+'</small><b>'+esc(m[1])+'</b></div>').join('');
  return '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+
    '*{box-sizing:border-box}body{margin:0;background:#0b1220;color:#e5edf7;font:14px system-ui,sans-serif}main{max-width:1220px;margin:auto;padding:28px}header{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}h1{letter-spacing:-1px;margin:0;font-size:30px}h2{font-size:19px;margin:0 0 12px}small{display:block;color:#9daec5;font-size:11px;margin-top:4px}.tag{color:#76e0b6;font-weight:700;font-size:12px;letter-spacing:2px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:12px;margin:24px 0}.metric,section{background:#131e2f;border:1px solid #293a50;border-radius:14px;padding:16px}.metric b{display:block;font-size:27px;margin-top:9px}.alert{border-left:3px solid #e6af57;padding:12px 16px;background:#201e20;border-radius:8px;margin:16px 0;color:#f4ddb6}section{margin:16px 0}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap}th,td{text-align:left;padding:13px 11px;border-bottom:1px solid #293a50}th{font-size:11px;color:#9daec5;text-transform:uppercase}.slot{font-size:11px;font-weight:bold;color:#b5c4d7}.number{color:#79dfb7;font-weight:700}button,select{font:inherit;background:#1d2e42;color:#f2f6fb;border:1px solid #3a526f;border-radius:7px;padding:10px}button{cursor:pointer}a{color:#79dfb7}.compare{display:flex;align-items:center;gap:12px;flex-wrap:wrap}footer{color:#9daec5;font-size:12px;padding:14px 0}p{line-height:1.6;margin:8px 0}@media(max-width:600px){main{padding:16px}h1{font-size:25px}}</style></head><body><main>'+
    '<header><div><div class="tag">FOOTBALL INTELLIGENCE</div><h1>MONEYBALL OMEGA</h1><p>Control Center · v'+esc(a.version)+'</p></div></header>'+
    '<div class="grid">'+cards+'</div><div class="alert"><b>'+esc(a.gate)+'</b><p>Radar: '+date(a.observedAt)+' MTY · Modelo: '+date(a.generatedAt)+' MTY. No hay autorización de alineación. Lesiones e inactivos requieren revisión independiente. Scoring estadístico no equivale al scoring BRR completo.</p></div>'+
    '<section><h2>Roster y alineación actual</h2><div class="scroll"><table><thead><tr><th>Slot</th><th>Jugador</th><th>Base</th><th>Adaptativo</th><th>Intervalo 80%</th><th>S'+esc(a.previousWeek)+' real</th><th>Control</th></tr></thead><tbody>'+tr+'</tbody></table></div></section>'+
    '<section><h2>Comparador de sensibilidad RB / WR</h2><p>Contrasta referencias disponibles. No es optimización legal ni pronóstico médico.</p><div class="compare"><select id="p1">'+options+'</select><select id="p2">'+options+'</select><label>Reducción A <input id="risk" type="range" min="0" max="50" value="0"> <span id="pct">0%</span></label></div><p id="delta" aria-live="polite"></p></section>'+
    mbccOptimizerHtml_(a)+
    mbccCommitteeHtml_()+
    '<section><h2>Integridad y aprendizaje</h2><p>'+esc(a.scoringKeys)+' reglas de scoring · Recibo '+esc(a.receiptStatus)+' · '+esc(a.decisions)+' decisiones registradas en radar.</p><p><a target="_blank" rel="noopener noreferrer" href="https://github.com/Jors2002/moneyball-nfl-feed-2026/blob/main/data/learning/latest_report.json">Informe histórico y prospectivo del motor</a> · <a target="_blank" rel="noopener noreferrer" href="https://github.com/Jors2002/moneyball-nfl-feed-2026/blob/main/data/learning/decision_view.json">Vista de referencia validada</a></p><p>Comité IA: intercambio manual y archivo privado; no API conectada. K/DEF: referencias experimentales cuando vigentes. Disponibilidad no certificada.</p></section>'+
    '<footer>Solo lectura · Sin movimientos en Sleeper · Vintage '+esc(a.sourceVintage)+'</footer></main><script>'+
    'const A=document.getElementById("p1"),B=document.getElementById("p2"),R=document.getElementById("risk");if(B.options.length>1)B.selectedIndex=1;function calc(){document.getElementById("pct").textContent=R.value+"%";const out=document.getElementById("delta");if(!A.value||!B.value){out.textContent="Sin dos referencias utilizables.";return}const x=Number(A.value)*(1-Number(R.value)/100),y=Number(B.value);out.textContent="A: "+x.toFixed(2)+" · B: "+y.toFixed(2)+" · Diferencia A−B: "+(x-y).toFixed(2)+" puntos";}for(const el of [A,B,R])el.addEventListener("input",calc);calc();</script></body></html>';
}
function doGet() {
  try {return HtmlService.createHtmlOutput(mbccSuiteHtml_(mbccLoad_(),ScriptApp.getService().getUrl())).setTitle('Moneyball Omega | Control Center').addMetaTag('viewport','width=device-width, initial-scale=1');}
  catch(e){return HtmlService.createHtmlOutput('<h1>Moneyball · Control de seguridad</h1><p>'+mbccEsc_(e.message)+'</p><p>No se muestran datos ni se autoriza ninguna decisión. Verifica cuenta y fuentes.</p>').setTitle('Moneyball | Revisión requerida');}
}

/** Conditional offensive optimizer. K and DEF stay fixed; never authorize a lineup. */
function mbccOptimizer_(a, risk, excluded) {
  risk=risk||{};excluded=excluded||[];
  const out={status:'CONDICIONADO',authorization:false,count:0,missing:[],excluded:[],fixed:[],current:null,central:null,robust:null,top:[],reason:''};
  const num=x=>typeof x==='number'&&Number.isFinite(x);
  if(a.gate!=='REFERENCIAS_CONDICIONALES'||(a.kickoff&&(Date.now()>=Date.parse(a.kickoff)||Date.now()-Date.parse(a.observedAt)>3*3600000||Date.now()-Date.parse(a.generatedAt)>36*3600000))){out.status='BLOQUEADO';out.reason='Fuentes desactualizadas o ventana pregame cerrada.';return out;}
  const slots=['QB','RB1','RB2','WR1','WR2','TE','WRRB_FLEX'];
  const allowed=[['QB'],['RB'],['RB'],['WR'],['WR'],['TE'],['RB','WR']];
  if(!Array.isArray(a.rows)||a.rows.length>15||new Set(a.rows.map(p=>p.id)).size!==a.rows.length){out.status='BLOQUEADO';out.reason='Roster incompatible.';return out;}
  const ids=new Set(a.rows.map(p=>p.id));
  if(Object.keys(risk||{}).some(id=>!ids.has(id)||!num(risk[id])||risk[id]<0||risk[id]>100)||
     (excluded||[]).some(id=>!ids.has(id))){out.status='BLOQUEADO';out.reason='Escenario inválido.';return out;}
  const omit=new Set(excluded||[]);
  const pool=[];
  for(const p of a.rows){
    if(p.state==='EXCLUDED_BYE'||p.slot==='IR'||p.state==='IR'){out.excluded.push({name:p.name,reason:p.state==='EXCLUDED_BYE'?'BYE':'IR'});continue;}
    if(p.medical?.blocked===true){out.excluded.push({name:p.name,reason:'Designación de ausencia en Sleeper'});continue;}
    if(omit.has(p.id)){out.excluded.push({name:p.name,reason:'Exclusión hipotética manual'});continue;}
    if(['K','DEF'].includes(p.position)){continue;}
    if(!['QB','RB','WR','TE'].includes(p.position)||p.state!=='CONDITIONAL_REFERENCE_ONLY'||!num(p.base)||!num(p.adaptive)){
      out.missing.push(p.name);continue;
    }
    pool.push(p);
  }
  for(const slot of ['K','DEF']){
    const p=a.rows.find(x=>x.slot===slot);
    if(!p||p.position!==slot||p.state==='EXCLUDED_BYE'||p.state==='IR'||p.medical?.blocked===true||omit.has(p.id)){out.missing.push(slot+' fijo no verificable');continue;}
    out.fixed.push({slot:slot,name:p.name});
  }
  const current=slots.map(s=>a.rows.find(p=>p.slot===s));
  const unique=new Map();
  function score(list){
    return {base:list.reduce((s,p)=>s+p.base,0),adaptive:list.reduce((s,p)=>s+p.adaptive,0),
      stress:list.reduce((s,p)=>s+p.adaptive-Math.abs(p.adaptive)*(risk[p.id]||0)/100,0)};
  }
  function visit(i,list,used){
    if(i===slots.length){
      const key=list.map(p=>p.id).sort().join('|');
      const matches=list.reduce((n,p,j)=>n+(p.slot===slots[j]?1:0),0);
      const previous=unique.get(key);
      if(!previous||matches>previous.matches)unique.set(key,{key:key,matches:matches,
        assignment:list.map((p,j)=>({slot:slots[j],id:p.id,name:p.name})),totals:score(list)});
      return;
    }
    for(const p of pool)if(!used.has(p.id)&&allowed[i].includes(p.position)){
      used.add(p.id);list.push(p);visit(i+1,list,used);list.pop();used.delete(p.id);
    }
  }
  visit(0,[],new Set());
  const rows=Array.from(unique.values());
  out.count=rows.length;
  if(!rows.length){out.status='SIN_COMBINACION';out.reason='No hay siete titulares ofensivos con referencias utilizables.';return out;}
  const keys=['base','adaptive','stress'];
  const best=Object.fromEntries(keys.map(k=>[k,Math.max(...rows.map(r=>r.totals[k]))]));
  for(const x of rows){
    x.regret=Math.max(...keys.map(k=>best[k]-x.totals[k]));
    x.floor=Math.min(...keys.map(k=>x.totals[k]));
  }
  const rank=(x,y)=>y.totals.adaptive-x.totals.adaptive||x.key.localeCompare(y.key);
  rows.sort(rank);
  out.central=rows[0];
  out.robust=rows.slice().sort((x,y)=>x.regret-y.regret||rank(x,y))[0];
  out.top=rows.slice(0,5);
  if(current.every((p,i)=>p&&pool.some(q=>q.id===p.id)&&allowed[i].includes(p.position))&&new Set(current.map(p=>p.id)).size===7){
    out.current=score(current);
    out.centralDelta=out.central.totals.adaptive-out.current.adaptive;
    out.robustDelta=out.robust.totals.adaptive-out.current.adaptive;
  }
  out.status=out.missing.length||out.fixed.length!==2?'COBERTURA_INCOMPLETA':'OPTIMO_OFENSIVO_CONDICIONAL';
  out.reason='Solo siete ofensivos; K/DEF fijos sin puntos. No certifica salud, scoring BRR completo, late swap, rival ni probabilidad de victoria. Estrés manual no calibrado.';
  return out;
}
function mbccOptimizerHtml_(a){
  const esc=mbccEsc_;
  const rows=a.rows.map(p=>({id:p.id,name:p.name,position:p.position,slot:p.slot,state:p.state,medical:{blocked:p.medical?.blocked===true},base:p.base,adaptive:p.adaptive}));
  const specialRefs=a.rows.filter(p=>['K','DEF'].includes(p.position)).map(p=>({id:p.id,name:p.name,position:p.position,slot:p.slot,points:mbcc34Reference_(a,p).points}));
  const payload=JSON.stringify({week:a.week,gate:a.gate,observedAt:a.observedAt,generatedAt:a.generatedAt,kickoff:a.kickoff,rows:rows,specialRefs,sourceVintage:a.sourceVintage}).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  const controls=rows.filter(p=>['QB','RB','WR','TE'].includes(p.position)&&mbccNumber_(p.adaptive)).map(p=>'<tr><td>'+esc(p.name)+'</td><td><input aria-label="Reducción '+esc(p.name)+'" data-risk="'+esc(p.id)+'" type="number" min="0" max="100" step="5" value="0"> %</td><td><input type="checkbox" data-omit="'+esc(p.id)+'" aria-label="Excluir '+esc(p.name)+'"></td></tr>').join('');
  return '<section id="optimizer"><h2>Lineup Optimizer · Fase 2</h2><p>Enumera combinaciones ofensivas de siete posiciones. K y DEF se muestran fijos, no se comparan ni se cuentan como cero. Ajusta riesgos hipotéticos; no ejecuta cambios.</p><details><summary>Escenarios de reducción y exclusión hipotética</summary><div class="scroll"><table><thead><tr><th>Jugador</th><th>Reducción de producción</th><th>Excluir</th></tr></thead><tbody>'+controls+'</tbody></table></div></details><p><button id="mbccRun">Calcular escenarios</button> <button id="mbccReset">Restablecer</button></p><div id="mbccResult" aria-live="polite"></div><h2 style="margin-top:22px">Comparación IA · paquete con proyecciones (opcional)</h2><p>Genera evidencia sin revelar nuestra recomendación, récord, identidad de liga ni ID de Drive. Los nombres de los candidatos pueden revelar nuestro roster; decide tú si deseas compartirlos. No se envía nada a Claude ni a otro proveedor.</p><button id="mbccPacket">Preparar paquete</button><textarea id="mbccPacketText" readonly rows="9" style="display:block;width:100%;margin-top:10px;background:#0b1220;color:#e5edf7;border:1px solid #3a526f;border-radius:7px;padding:10px" placeholder="Paquete privado listo para copiar manualmente"></textarea></section>'+
    '<script type="application/json" id="mbccData">'+payload+'</script><script>(function(){const A=JSON.parse(document.getElementById("mbccData").textContent);const solve='+mbccOptimizer_.toString()+';'+
    'const riskInputs=Array.from(document.querySelectorAll("[data-risk]")),omitInputs=Array.from(document.querySelectorAll("[data-omit]"));const root=document.getElementById("mbccResult");function el(tag,t){const x=document.createElement(tag);x.textContent=t;return x;}function points(x){return typeof x==="number"?x.toFixed(2):"N/D";}function totals(x){return x?"Base "+points(x.base)+" | Adaptativo "+points(x.adaptive)+" | Estrés "+points(x.stress):"N/D";}function render(){const risk=Object.fromEntries(riskInputs.map(x=>[x.dataset.risk,x.value.trim()===""?NaN:Number(x.value)])),omit=omitInputs.filter(x=>x.checked).map(x=>x.dataset.omit);const R=solve(A,risk,omit);root.replaceChildren();root.append(el("h3",R.status+" · "+R.count+" combinaciones ofensivas"),el("p",R.reason));if(R.missing.length)root.append(el("p","Sin referencia: "+R.missing.join(", ")));if(R.excluded.length)root.append(el("p","Excluidos: "+R.excluded.map(x=>x.name+" ("+x.reason+")").join(", ")));if(R.fixed.length)root.append(el("p","Fijos sin estimar: "+R.fixed.map(x=>x.name).join(", ")));if(!R.central)return;root.append(el("p","Alineación actual: "+totals(R.current)));for(const [label,v] of [["Mayor referencia adaptativa",R.central],["Menor arrepentimiento máximo",R.robust]]){root.append(el("h3",label),el("p",v.assignment.map(x=>x.slot+": "+x.name).join(" · ")),el("p",totals(v.totals)+" | Regret máximo "+points(v.regret)));}root.append(el("p","Diferencia adaptativa vs actual: "+points(R.centralDelta)+" puntos."));const table=document.createElement("table"),head=document.createElement("tr");for(const t of ["Top 5 ofensivas","Base","Adaptativo","Estrés","Regret"])head.append(el("th",t));table.append(head);for(const v of R.top){const tr=document.createElement("tr");for(const t of [v.assignment.map(x=>x.name).join(", "),points(v.totals.base),points(v.totals.adaptive),points(v.totals.stress),points(v.regret)])tr.append(el("td",t));table.append(tr);}const wrap=document.createElement("div");wrap.className="scroll";wrap.append(table);root.append(wrap);}document.getElementById("mbccRun").onclick=render;document.getElementById("mbccReset").onclick=()=>{riskInputs.forEach(x=>x.value=0);omitInputs.forEach(x=>x.checked=false);render();};document.getElementById("mbccPacket").onclick=()=>{const rows=A.rows.filter(p=>["QB","RB","WR","TE"].includes(p.position)).map(p=>({name:p.name,position:p.position,state:p.state,base:p.base,adaptive:p.adaptive})).sort((a,b)=>a.name.localeCompare(b.name));document.getElementById("mbccPacketText").value="AUDITORIA INDEPENDIENTE MONEYBALL. Semana "+A.week+". Fuentes: "+A.generatedAt+"; estado "+A.gate+". Investiga noticias oficiales, lesiones, rol, utilización, eficiencia, matchup y calendario. Analiza todos los candidatos, explica contraargumentos y evidencia fechada. 7 slots ofensivos QB/2RB/2WR/TE/FLEX RB-WR. No asumas disponibilidad ni scoring BRR completo; K/DEF fuera. No inventes probabilidades. Devuelve tesis, alternativas, gatillos y plazos. No se proporcionan titulares actuales ni recomendación del GM. Datos de referencia: "+JSON.stringify(rows,null,2);};render();})();</script>';
}
function probarOptimizadorControlCenter(){
  const a=mbccLoad_(), r=mbccOptimizer_(a,{},[]);
  console.log('MBCC OPTIMIZER | S'+a.week+' | '+r.status+' | '+r.count+' combinaciones ofensivas | K/DEF fijos sin estimar | sin movimientos');
}

/** Blind independent review. Model responses are unverified claims, not commands. */
const MBCC_AUDIT_FOLDER='MONEYBALL_OMEGA_PRIVATE_COMMITTEE';
const MBCC_AUDIT_SLOTS=['QB','RB1','RB2','WR1','WR2','TE','FLEX'];
const MBCC_AUDIT_POS=[['QB'],['RB'],['RB'],['WR'],['WR'],['TE'],['RB','WR']];
function mbccAuditHash_(value){return mbccHash_(Utilities.newBlob(JSON.stringify(value)).getBytes());}
function mbccAuditContext_(a){
  mbccAssert_(a.gate==='REFERENCIAS_CONDICIONALES','Auditoría bloqueada: revisa frescura o kickoffs.');
  mbccAssert_(a.rows.every(p=>['QB','RB','WR','TE','K','DEF'].includes(p.position)),'Posición de un candidato no verificada.');
  const candidates=a.rows.filter(p=>['QB','RB','WR','TE'].includes(p.position)).sort((x,y)=>x.id.localeCompare(y.id)).map((p,i)=>({
    code:'P'+String(i+1).padStart(2,'0'),name:p.name,position:p.position,
    restriction:p.state==='EXCLUDED_BYE'?'BYE':p.slot==='IR'||p.state==='IR'?'IR':'AVAILABILITY_UNVERIFIED'
  }));
  const identity={schemaVersion:1,week:a.week,referenceVintage:a.sourceVintage,candidates:candidates,scoring:a.auditScoring||{}};
  return {packetId:mbccAuditHash_(identity),week:a.week,candidates:candidates,referenceVintage:a.sourceVintage,scoring:identity.scoring};
}
function mbccAuditPrompt_(c){
  const share={schemaVersion:1,packetId:c.packetId,week:c.week,candidates:c.candidates,scoring:c.scoring};
  return 'AUDITORIA INDEPENDIENTE MONEYBALL. No tienes la alineación actual ni los pronósticos de Moneyball. Investiga con fuentes verificables y fechadas; no uses una proyección como evidencia de salud. Usa los valores de scoring incluidos; null significa no verificado, no cero. Este resumen no certifica todas las reglas. Evalúa los siete slots QB/2RB/2WR/TE/FLEX RB-WR. No elijas BYE o IR. Analiza TODOS los candidatos, incluso excluidos, según talento, conversión, oportunidades premium, uso reciente, rival, salud y contexto. Si no puedes navegar, decláralo y no inventes noticias ni enlaces. No calcules odds. Devuelve exclusivamente JSON válido sin markdown, con las claves exactas del ejemplo; usa los códigos de los candidatos, y lineup null si no tienes evidencia suficiente. Cada fuente debe ser una URL https real. Las fechas deben ser ISO 8601 con zona cuando se conocen. No incluyas datos personales ni credenciales. '+JSON.stringify(share,null,2)+'\nESQUEMA (rellenar TODOS los códigos):\n'+JSON.stringify({schemaVersion:1,packetId:c.packetId,analyst:'Nombre y versión del modelo si conocida',researchStatus:'RESEARCHED o LIMITED',lineup:null,analysis:c.candidates.map(p=>({code:p.code,assessment:'Tesis individual y contraargumento',sources:[]})),counterargument:'Qué podría invalidar la selección',triggers:'Qué comprobar antes del bloqueo',},null,2)+'\nSi hay evidencia suficiente sustituye lineup:null por un objeto con las claves QB,RB1,RB2,WR1,WR2,TE,FLEX y códigos Pxx distintos. No presentes la disponibilidad como confirmada si no lo está.';
}
function mbccAuditValidate_(raw,c){
  mbccAssert_(typeof raw==='string'&&raw.length>0&&raw.length<=50000,'Respuesta vacía o superior a 50 KB.');
  let x;try{x=JSON.parse(raw);}catch(e){throw new Error('Pega únicamente JSON válido, sin cercas Markdown.');}
  const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(o,k));
  const txt=(v,n)=>typeof v==='string'&&v.trim().length>0&&v.length<=n;
  mbccAssert_(exact(x,['schemaVersion','packetId','analyst','researchStatus','lineup','analysis','counterargument','triggers'])&&x.schemaVersion===1&&x.packetId===c.packetId,'Paquete distinto, caducado o esquema incompatible.');
  mbccAssert_(txt(x.analyst,160)&&['RESEARCHED','LIMITED'].includes(x.researchStatus)&&txt(x.counterargument,4000)&&txt(x.triggers,4000),'Metadatos incompletos.');
  const map=new Map(c.candidates.map(p=>[p.code,p]));
  mbccAssert_(Array.isArray(x.analysis)&&x.analysis.length===map.size,'Falta analizar algún candidato.');
  const seen=new Set();
  for(const p of x.analysis){
    mbccAssert_(exact(p,['code','assessment','sources'])&&map.has(p.code)&&!seen.has(p.code)&&txt(p.assessment,3000),'Candidato duplicado, desconocido o sin tesis.');
    seen.add(p.code);
    mbccAssert_(Array.isArray(p.sources)&&p.sources.length<=12&&p.sources.every(u=>typeof u==='string'&&u.length<=1500&&/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#][^\s]*)?$/i.test(u)),'Fuentes deben ser URLs HTTPS; no se verifica su contenido automáticamente.');
  }
  if(x.lineup!==null){
    mbccAssert_(x.researchStatus==='RESEARCHED'&&exact(x.lineup,MBCC_AUDIT_SLOTS),'La alineación requiere investigación declarada y siete slots.');
    const used=new Set();
    MBCC_AUDIT_SLOTS.forEach((slot,i)=>{
      const code=x.lineup[slot],p=map.get(code);
      mbccAssert_(p&&!used.has(code)&&p.restriction==='AVAILABILITY_UNVERIFIED'&&MBCC_AUDIT_POS[i].includes(p.position),'Alineación ilegal, duplicada, BYE o IR.');
      used.add(code);
    });
    mbccAssert_(x.analysis.some(p=>p.sources.length>0),'La alineación requiere fuentes declaradas.');
  }
  return {schemaVersion:1,packetId:c.packetId,analyst:x.analyst.trim(),researchStatus:x.researchStatus,
    lineup:x.lineup===null?null:Object.fromEntries(MBCC_AUDIT_SLOTS.map(s=>[s,x.lineup[s]])),
    analysis:x.analysis.map(p=>({code:p.code,assessment:p.assessment,sources:p.sources})).sort((a,b)=>a.code.localeCompare(b.code)),
    counterargument:x.counterargument,triggers:x.triggers};
}
function mbccAuditFolder_(create){
  const root=DriveApp.getRootFolder(),matches=root.getFoldersByName(MBCC_AUDIT_FOLDER);
  let folder=matches.hasNext()?matches.next():null;
  mbccAssert_(!matches.hasNext(),'Carpetas de comité duplicadas; revisar manualmente.');
  if(!folder&&create)folder=root.createFolder(MBCC_AUDIT_FOLDER);
  if(folder){
    mbccAssert_(folder.getSharingAccess()===DriveApp.Access.PRIVATE&&folder.getEditors().length===0&&folder.getViewers().length===0,'La carpeta del comité no es exclusivamente privada.');
  }
  return folder;
}
function mbccAuditRecord_(raw,c,a,now){
  const review=mbccAuditValidate_(raw,c),id=mbccAuditHash_(review);
  const rec={schemaVersion:1,auditId:id,savedAt:now,week:c.week,packetId:c.packetId,referenceVintage:c.referenceVintage,
    rosterObservedAt:a.observedAt,candidates:c.candidates,scoring:c.scoring,review:review,
    claimsVerified:false,decisionAuthorized:false,externalTransferByApp:false};
  return {...rec,recordHash:mbccAuditHash_(rec)};
}
function mbccAuditRead_(f){
  mbccAssert_(f.getSharingAccess()===DriveApp.Access.PRIVATE&&f.getEditors().length===0&&f.getViewers().length===0,'Archivo de comité no exclusivamente privado.');
  const rec=JSON.parse(f.getBlob().getDataAsString('UTF-8'));
  const {recordHash,...material}=rec;
  mbccAssert_(recordHash===mbccAuditHash_(material)&&rec.packetId===mbccAuditHash_({schemaVersion:1,week:rec.week,referenceVintage:rec.referenceVintage,candidates:rec.candidates,scoring:rec.scoring})&&rec.review.packetId===rec.packetId,'Integridad del informe inválida.');
  mbccAssert_(rec.schemaVersion===1&&rec.claimsVerified===false&&rec.decisionAuthorized===false&&rec.externalTransferByApp===false&&
    rec.auditId===mbccAuditHash_(rec.review)&&f.getName()==='_MBCC_AUDIT_'+rec.auditId+'.json','Archivo de auditoría incompatible.');
  return rec;
}
function prepararAuditoriaControlCenter(){
  const a=mbccLoad_(),c=mbccAuditContext_(a);
  return {packetId:c.packetId,prompt:mbccAuditPrompt_(c),week:c.week};
}
function guardarAuditoriaControlCenter(raw,packetId){
  mbccOwner_();
  const lock=LockService.getScriptLock();mbccAssert_(lock.tryLock(10000),'Comité ocupado; reintenta.');
  try{
    const a=mbccLoad_(),c=mbccAuditContext_(a);
    mbccAssert_(packetId===c.packetId,'Cambió el roster o vintage. Genera un paquete nuevo.');
    const rec=mbccAuditRecord_(raw,c,a,new Date().toISOString()),folder=mbccAuditFolder_(true);
    const name='_MBCC_AUDIT_'+rec.auditId+'.json',files=folder.getFilesByName(name);
    if(files.hasNext()){
      const old=mbccAuditRead_(files.next());mbccAssert_(!files.hasNext(),'Auditoría duplicada.');
      return {auditId:old.auditId,savedAt:old.savedAt,duplicate:true,status:'RECIBIDO_NO_VERIFICADO'};
    }
    const payload=JSON.stringify(rec),f=folder.createFile(name,payload,'application/json');
    mbccAssert_(f.getBlob().getDataAsString('UTF-8')===payload,'Escritura de auditoría no conciliada.');
    mbccAuditRead_(f);
    return {auditId:rec.auditId,savedAt:rec.savedAt,duplicate:false,status:'RECIBIDO_NO_VERIFICADO'};
  }finally{lock.releaseLock();}
}
function listarAuditoriasControlCenter(){
  mbccOwner_();
  const folder=mbccAuditFolder_(false);if(!folder)return [];
  const files=folder.getFiles(),records=[];let scanned=0;
  while(files.hasNext()){
    const f=files.next();if(!/^_MBCC_AUDIT_[a-f0-9]{64}\.json$/.test(f.getName()))continue;
    mbccAssert_(++scanned<=500,'Más de 500 auditorías; revisar archivo por lotes.');
    const r=mbccAuditRead_(f);records.push({auditId:r.auditId,savedAt:r.savedAt,week:r.week,
      analyst:r.review.analyst,researchStatus:r.review.researchStatus,hasLineup:r.review.lineup!==null,status:'RECIBIDO_NO_VERIFICADO'});
  }
  return records.sort((a,b)=>b.savedAt.localeCompare(a.savedAt)).slice(0,20);
}
function leerAuditoriaControlCenter(auditId){
  mbccOwner_();mbccAssert_(typeof auditId==='string'&&/^[a-f0-9]{64}$/.test(auditId),'ID inválido.');
  const folder=mbccAuditFolder_(false);mbccAssert_(folder,'No existe archivo de comité.');
  const it=folder.getFilesByName('_MBCC_AUDIT_'+auditId+'.json');mbccAssert_(it.hasNext(),'Auditoría no encontrada.');
  const r=mbccAuditRead_(it.next());mbccAssert_(!it.hasNext(),'Auditoría duplicada.');
  return JSON.stringify(r,null,2);
}
function mbccCommitteeHtml_(){
  return '<section id="committee"><h2>Segunda opinión · Auditor independiente</h2><p>Auditoría ciega: no comparte nuestros titulares ni proyecciones. Tú eliges el proveedor y copias el paquete. Los nombres pueden revelar el roster; no se transmite nada desde la app. Los informes se archivan en tu Drive privado como evidencia NO VERIFICADA.</p><p><button id="ccPrepare">Generar auditoría ciega</button> <button id="ccHistory">Ver historial</button></p><textarea id="ccPrompt" readonly rows="8" style="width:100%;background:#0b1220;color:#e5edf7" placeholder="Paquete para copiar manualmente"></textarea><p>Pega aquí la respuesta JSON del auditor.</p><textarea id="ccAnswer" rows="9" style="width:100%;background:#0b1220;color:#e5edf7" placeholder="JSON de Claude u otro auditor"></textarea><p><button id="ccSave" disabled>Guardar auditoría privada</button></p><p id="ccStatus" aria-live="polite"></p><div id="ccList"></div><textarea id="ccRead" readonly rows="8" style="width:100%;background:#0b1220;color:#e5edf7" placeholder="Informe archivado"></textarea></section>'+
  '<script>(function(){const $=id=>document.getElementById(id);let packet=null;const status=t=>$("ccStatus").textContent=t;const fail=e=>{status("Error: "+(e.message||String(e)));$("ccPrepare").disabled=false;$("ccSave").disabled=!packet;$("ccHistory").disabled=false;};$("ccPrepare").onclick=()=>{packet=null;$("ccSave").disabled=true;$("ccPrepare").disabled=true;$("ccPrompt").value="";status("Consultando Moneyball...");google.script.run.withFailureHandler(fail).withSuccessHandler(r=>{packet=r.packetId;$("ccPrompt").value=r.prompt;$("ccSave").disabled=false;$("ccPrepare").disabled=false;status("Paquete S"+r.week+" listo. No se ha enviado.");}).prepararAuditoriaControlCenter();};$("ccSave").onclick=()=>{if(!packet)return;$("ccSave").disabled=true;status("Archivando...");google.script.run.withFailureHandler(fail).withSuccessHandler(r=>{$("ccSave").disabled=false;status(r.status+" | "+(r.duplicate?"Ya existía":"Guardada")+" | "+r.auditId.slice(0,12));}).guardarAuditoriaControlCenter($("ccAnswer").value,packet);};$("ccHistory").onclick=()=>{$("ccHistory").disabled=true;status("Leyendo historial...");google.script.run.withFailureHandler(fail).withSuccessHandler(rows=>{$("ccHistory").disabled=false;const list=$("ccList");list.replaceChildren();for(const r of rows){const b=document.createElement("button");b.textContent="S"+r.week+" | "+r.analyst+" | "+r.savedAt.slice(0,10);b.onclick=()=>google.script.run.withFailureHandler(fail).withSuccessHandler(t=>{$("ccRead").value=t;status("Informe externo no verificado.");}).leerAuditoriaControlCenter(r.auditId);const p=document.createElement("p");p.append(b);list.append(p);}status(rows.length+" auditorías recientes.");}).listarAuditoriasControlCenter();};})();</script>';
}
function probarComiteControlCenter(){
  const a=mbccLoad_(),c=mbccAuditContext_(a),p=mbccAuditPrompt_(c);
  mbccAssert_(p.includes(c.packetId)&&!p.includes(a.sourceVintage),'Contrato de paquete inválido.');
  console.log('MBCC COMMITTEE OK | S'+a.week+' | '+c.candidates.length+' candidatos | auditoría ciega | sin envío ni escritura');
}

/** Suite: current private radar + public validated references, without new predictive claims. */
function mbccSuiteData_(radar,view,c,gate){
  const n=x=>typeof x==='number'&&Number.isFinite(x);
  const points=(s,k,d)=>n(s[k])&&n(s[d])?s[k]+s[d]/100:null;
  const standings=radar.teams.map(t=>({id:t.roster_id,name:t.roster_id===c.rosterId?'Nuestro equipo':((c.teamLabels||{})[t.roster_id]||'Equipo '+t.roster_id),
    own:t.roster_id===c.rosterId,wins:t.settings?.wins??null,losses:t.settings?.losses??null,ties:t.settings?.ties??null,
    pf:points(t.settings||{},'fpts','fpts_decimal'),pa:points(t.settings||{},'fpts_against','fpts_against_decimal')}));
  const rankable=standings.every(t=>[t.wins,t.losses,t.ties,t.pf].every(n));
  if(rankable)standings.sort((x,y)=>(y.wins+y.ties/2)-(x.wins+x.ties/2)||y.pf-x.pf||x.id-y.id);
  const own=radar.teams.find(t=>t.roster_id===c.rosterId),owned=new Set(radar.teams.flatMap(t=>[...(t.players||[]),...(t.reserve||[]),...(t.taxi||[])]));
  const complete=radar.teams.every(t=>Array.isArray(t.players)&&Array.isArray(t.reserve)&&Array.isArray(t.taxi));
  const free=complete&&gate==='REFERENCIAS_CONDICIONALES'?Object.entries(view.bySleeper).filter(([id,p])=>!owned.has(id)&&p.state==='CONDITIONAL_REFERENCE_ONLY'&&n(p.adaptiveReference)).map(([id,p])=>({name:p.name,position:p.position,team:p.team,projection:p.adaptiveReference})).sort((x,y)=>y.projection-x.projection):[];
  const st=radar.league_settings||{};
  const pm=radar.previousMatchups?.find(t=>t.roster_id===c.rosterId);
  const opp=pm&&radar.previousMatchups.find(t=>t.matchup_id===pm.matchup_id&&t.roster_id!==c.rosterId);
  return {standings,rankable,rank:rankable?standings.findIndex(t=>t.own)+1:null,free,complete,priority:own?.settings?.waiver_position??null,
    playoffTeams:st.playoff_teams??null,playoffStart:st.playoff_week_start??null,tradeDeadline:st.trade_deadline??null,waiverType:st.waiver_type??null,
    irUsed:own?.reserve?.length??null,irSlots:st.reserve_slots??null,
    last:pm?{points:pm.points??null,against:opp?.points??null,closure:radar.closure}:null,
    injuryStatus:radar.injuryStatus,claimability:radar.claimability};
}
function mbccDocText_(key){
  mbccOwner_();const c=mbccConfig_(),id=c.docs&&c.docs[key];
  mbccAssert_(typeof id==='string'&&/^[A-Za-z0-9_-]{20,}$/.test(id),'Configura el documento privado '+key+'.');
  const doc=DocumentApp.openById(id);return doc.getBody().getText().replace(/\u000b/g,'\n');
}
function mbccDecisionList_(s){
  const begin='BEGIN_MONEYBALL_DECISIONS_JSON',end='END_MONEYBALL_DECISIONS_JSON';
  mbccAssert_(s.split(begin).length===2&&s.split(end).length===2&&s.indexOf(begin)<s.indexOf(end),'Registro estructurado ambiguo.');
  const j=JSON.parse(s.split(begin)[1].split(end)[0]);
  mbccAssert_(Array.isArray(j.decisions)&&new Set(j.decisions.map(d=>d.id)).size===j.decisions.length,'Diario incompatible.');
  return {count:j.decisions.length,records:j.decisions.slice(-30).reverse().map(d=>({id:String(d.id),date:String(d.decided_at||''),kind:String(d.kind||''),status:String(d.status||''),why:String(d.why||''),source:String(d.source||''),result:String(d.result||''),reversal:String(d.reversal||'')}))};
}
function leerModuloControlCenter(key){
  mbccOwner_();
  if(key==='journal')return mbccDecisionList_(mbccDocText_('decisions'));
  if(['scout','usage','agents','state','changes'].includes(key)){
    const s=mbccDocText_(key);return {text:s.slice(0,40000),truncated:s.length>40000};
  }
  if(key==='learning'){
    const a=mbccLoad_(),r=mbccFetch_('learning/latest_report.json').data;
    mbccAssert_(r.schemaVersion===1&&r.referenceVintage===a.sourceVintage&&r.productionAuthorized===false&&r.retrospective,'Informe desalineado con el modelo.');
    const periods=Object.entries(r.retrospective).map(([year,positions])=>({year,rows:Object.entries(positions).map(([pos,p])=>({pos,n:p.n,base:p.metrics?.opportunity_ridge?.mae??null,position:p.metrics?.position_ridge?.mae??null,adaptive:p.metrics?.adaptive_ensemble?.mae??null,efficiency:p.metrics?.efficiency_ridge?.mae??null,coverage:p.interval80_coverage??null}))}));
    return {periods,target85:mbcc34AccuracyData_(a,r),coverage:r.coverage,prospective:(r.prospective||[]).slice(-20),feedback:(r.asIssuedFeedback||[]).slice(-20),generatedAt:r.generatedAt,limitations:r.limitations||[]};
  }
  throw new Error('Módulo no permitido.');
}
function mbccRefreshLink_(url){
  // Explicit user-activated top-level navigation, never reload the sandbox iframe.
  if(typeof url!=='string'||!/^https:\/\/script\.google\.com\/(?:macros|a\/macros\/[A-Za-z0-9.-]+)\/s\/[A-Za-z0-9_-]+\/(?:exec|dev)$/.test(url))
    return '<span class="muted">Recarga la pestaña del navegador</span>';
  return '<a class="mb-refresh" href="'+mbccEsc_(url)+'" target="_top">Actualizar</a>';
}
function mbccSuiteHtml_(a,refreshUrl){
  const esc=mbccEsc_,fmt=mbccFmt_,s=a.suite||{},active=a.gate==='REFERENCIAS_CONDICIONALES';
  const slotNames={WRRB_FLEX:'FLEX',BANCA:'Banca'};
  const offense=a.rows.filter(p=>mbccNumber_(p.adaptive)&&!['BANCA','IR'].includes(p.slot)).sort((x,y)=>y.adaptive-x.adaptive);
  const top=offense.slice(0,5),scale=Math.max(25,...top.map(p=>p.adaptive));
  const bars=top.map(p=>'<div class="mb-bar-row"><div>'+esc(p.name)+'</div><b>'+fmt(p.adaptive)+'</b><div class="mb-track"><i style="width:'+Math.max(0,Math.min(100,p.adaptive/scale*100))+'%"></i></div></div>').join('');
  const metrics=[['Récord',a.record],['Posición estimada',s.rank==null?'N/D':s.rank+'°'],['Waiver',a.priority==null?'N/D':'#'+a.priority],['Semana',a.week]];
  const stats=metrics.map(([k,v])=>'<div class="mb-metric"><small>'+esc(k)+'</small><strong>'+esc(v)+'</strong></div>').join('');
  const nav=[['lineup','♙','Alineación','Compara titulares y alternativas'],['scout','◎','Estado del roster','Jugadores y alertas de datos'],['waivers','⇄','Waivers','Explora candidatos libres'],['playoff','♜','Playoffs','Tu posición y la competencia'],['committee','◇','Segunda opinión','Auditor independiente'],['journal','▤','Historial GM','Decisiones y sus motivos'],['learning','↗','Aprendizaje','Precisión del modelo'],['market','▥','Mercado','Compara fuentes externas']];
  const buttons=nav.map(([id,icon,name,sub])=>'<button class="mb-tile" data-page="'+id+'"><span>'+icon+'</span><strong>'+name+'</strong><small>'+sub+'</small></button>').join('');
  const notices=[];
  if(!active)notices.push('Referencias bloqueadas: revisa frescura y kickoffs.');
  if(a.rows.some(p=>p.state==='EXCLUDED_BYE'))notices.push('BYE: '+a.rows.filter(p=>p.state==='EXCLUDED_BYE').map(p=>p.name).join(', ')+'.');
  notices.push('Salud: '+(a.injuries==='SLEEPER_DAILY_SNAPSHOT'?'fotografía diaria de Sleeper; revisar noticias e inactivos':'sin fotografía médica vigente')+'. K y DEF requieren revisión separada.');
  const starter=a.rows.filter(p=>!['BANCA','IR'].includes(p.slot));
  const strows=starter.map(p=>'<div class="mb-player"><span>'+esc(slotNames[p.slot]||p.slot)+'</span><strong>'+esc(p.name)+'</strong><b>'+fmt(mbcc34Reference_(a,p).points)+'</b></div>').join('');
  const stand=(s.standings||[]).map((t,i)=>'<tr'+(t.own?' class="mb-own"':'')+'><td>'+esc(s.rankable?i+1:'—')+'</td><td>'+esc(t.name)+'</td><td>'+esc(t.wins)+'-'+esc(t.losses)+(t.ties?'-'+esc(t.ties):'')+'</td><td>'+fmt(t.pf)+'</td><td>'+fmt(t.pa)+'</td></tr>').join('');
  const free=(s.free||[]).map(p=>'<article class="ux-mini mb34-tone" data-tone="info" data-waiver-pos="'+esc(p.position)+'"><div class="ux-eyebrow">'+esc(p.position)+' · '+esc(p.team)+'</div><h3>'+esc(p.name)+'</h3><div class="ux-big">'+fmt(p.projection)+'</div><small>Referencia adaptativa · disponibilidad no confirmada</small></article>').join('');
  const sourcePanel=(key,title)=>'<details><summary>'+esc(title)+'</summary><button data-doc="'+key+'">Cargar fuente</button><pre id="doc-'+key+'" class="mb-source">Fuente privada; pulsa para consultar.</pre></details>';
  const legacy=mbccHtml_(a);
  const start=legacy.indexOf('<section><h2>Roster y alineación actual'),end=legacy.indexOf('<footer>');
  mbccAssert_(start>=0&&end>start,'Componentes de interfaz incompatibles.');
  const body=legacy.slice(start,end);
  const comp=body.indexOf('<section id="committee">'),integ=body.indexOf('<section><h2>Integridad y aprendizaje');
  mbccAssert_(comp>0&&integ>comp,'Componentes de comité incompatibles.');
  const lineup=body.slice(0,comp),committee=body.slice(comp,integ);
  const uxLineup=mbcc31Lineup_(a), uxHome=mbcc32Home_(a), uxScout=mbcc34Roster_(a), uxPlayoff=mbccUxPlayoff_(a);
  const legacyJs=legacy.slice(legacy.indexOf('<script>',legacy.indexOf('<footer>')),legacy.indexOf('</body>'));
  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+
  ':root{color-scheme:dark;--bg:#0a111c;--card:#141e2b;--line:#293848;--muted:#a8b7c9;--green:#45d3a3}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:#edf4fb;font:15px system-ui,sans-serif}main{max-width:1100px;margin:auto;padding:24px}header{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:18px}h1{font-size:28px;letter-spacing:-1px;margin:2px 0}h2{font-size:20px;margin:0 0 12px}h3{font-size:16px;margin:16px 0 8px}p{line-height:1.55;margin:8px 0}small,.muted{color:var(--muted)}button,select,input,textarea{font:inherit;color:inherit;background:#1d2b3b;border:1px solid #35485c;border-radius:8px;padding:10px}button{cursor:pointer}a.mb-refresh{display:inline-block;text-decoration:none;color:inherit;background:#1d2b3b;border:1px solid #35485c;border-radius:8px;padding:10px}a.mb-refresh:hover{border-color:var(--green)}button:disabled{opacity:.5;cursor:default}button:hover:not(:disabled){border-color:var(--green)}button:focus-visible,a:focus-visible{outline:2px solid var(--green);outline-offset:3px}a{color:var(--green)}section,.mb-card{background:var(--card);border:1px solid var(--line);border-radius:13px;padding:18px;margin:12px 0}.mb-tag{font-size:11px;color:var(--green);font-weight:700;letter-spacing:2px}.mb-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.mb-metric{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}.mb-metric strong{display:block;font-size:25px;margin-top:6px}.mb-metric small{font-size:12px}.mb-alert{border-left:3px solid #d8a95b;background:#221f24;padding:12px 15px;margin:12px 0;border-radius:8px;color:#eed8b5}.mb-bar-row{display:grid;grid-template-columns:1fr auto;gap:6px;margin-top:14px}.mb-bar-row b{font-variant-numeric:tabular-nums}.mb-track{grid-column:1/-1;height:9px;background:#283545;border-radius:9px;overflow:hidden}.mb-track i{display:block;height:100%;background:var(--green);border-radius:9px}.mb-nav{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}.mb-tile{padding:18px;text-align:left;background:var(--card);border:1px solid var(--line);border-radius:13px;min-height:110px}.mb-tile span{color:var(--green);font-size:25px;display:block}.mb-tile strong{display:block;font-size:17px;margin:6px 0}.mb-tile small{display:block;font-size:12px}.mb-player{display:grid;grid-template-columns:60px 1fr auto;gap:10px;border-bottom:1px solid var(--line);padding:10px 0}.mb-player span{color:var(--muted)}.mb-player b,.number{color:var(--green)}.mb-own{background:#17352e}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap}th,td{text-align:left;padding:11px 9px;border-bottom:1px solid var(--line)}th{font-size:11px;color:var(--muted);text-transform:uppercase}td small{display:block}.slot{font-size:11px;color:var(--muted)}.compare{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.mb-source{white-space:pre-wrap;overflow-wrap:anywhere;max-height:500px;overflow:auto;color:#d8e2ee;font:13px/1.6 system-ui}.mb-back{margin-bottom:12px}.mb-page[hidden]{display:none!important}summary{cursor:pointer;margin:12px 0}footer{color:var(--muted);font-size:12px;padding:15px 0}textarea{max-width:100%}.mb-tile small,.mb-player span{font-size:12px}@media(max-width:600px){main{padding:13px}.mb-stats{grid-template-columns:repeat(2,1fr)}.mb-tile{padding:13px;min-height:96px}.mb-tile strong{font-size:15px}section,.mb-card{padding:13px}h1{font-size:24px}}'+
  mbccUxCss_()+mbcc31Css_()+mbcc32Css_()+mbcc34Css_()+mbcc35Css_()+'</style></head><body><div class="mb32-shell">'+mbcc32Nav_(nav,a.version)+'<main id="mb32-main"><header><div><div class="mb-tag">FOOTBALL INTELLIGENCE</div><h1>MONEYBALL OMEGA</h1><small>Control Center · v'+esc(a.version)+' · Radar '+esc(a.observedAt)+' UTC</small></div><div><button data-page="home">Inicio</button> '+mbccRefreshLink_(refreshUrl)+'</div></header>'+
  '<div class="mb-page" id="page-home"><div class="mb-stats">'+stats+'</div>'+uxHome+'<div class="mb32-secondary"><details class="mb-source-details"><summary>Estado de los datos</summary><div class="mb-alert"><b>'+esc(active?'Datos disponibles · decisiones condicionadas':'Revisión necesaria')+'</b><p>'+esc(notices.join(' '))+'</p><small>Radar: '+esc(a.observedAt)+' · Modelo: '+esc(a.generatedAt)+' (UTC)</small></div></details><details class="mb-source-details"><summary>Inteligencia predictiva · ver gráficas</summary><section><p class="muted">Modelo adaptativo · S'+esc(a.week)+' · Puntos estadísticos condicionales</p>'+(bars||'<p>Sin referencias vigentes.</p>')+'</section></details><details class="mb-source-details"><summary>Ver alineación actual de Sleeper</summary><section>'+strows+'<p><button data-page="lineup">Ver análisis de alineación</button></p></section></details></div></div>'+
  '<div class="mb-page" id="page-lineup" hidden><button class="mb-back" data-page="home">← Inicio</button><h2>Tu alineación</h2><p class="muted">Compara tu equipo actual con las alternativas del modelo. Tú decides cuándo hacer un cambio.</p>'+mbccLateHtml_(a)+mbccAutomationHtml_(a.automationNotices)+uxLineup+'<details class="mb-source-details"><summary>Herramientas avanzadas y datos completos</summary>'+lineup+'</details></div>'+
  '<div class="mb-page" id="page-scout" hidden><button data-page="home">← Inicio</button><section><h2>Estado del roster</h2>'+uxScout+'<details class="mb-source-details"><summary>Fuentes y notas de scouting</summary><p>'+esc(notices.join(' '))+'</p><p>Estado médico: '+esc(s.injuryStatus||'No verificado')+'. Los documentos son fotografías fechadas.</p>'+sourcePanel('scout','Scout y estadísticas')+sourcePanel('usage','Utilización, calendario y riesgos')+sourcePanel('changes','Cambios recientes')+'</details></section></div>'+
  '<div class="mb-page" id="page-learning" hidden><button data-page="home">← Inicio</button>'+mbcc34Accuracy_(a)+'<section><h2>Aprendizaje del modelo</h2><p>Error medio en puntos: menor es mejor. Comparación histórica cronológica, no prueba de superioridad futura.</p><button data-learn="learning">Consultar resultados</button><div id="learn-learning"></div></section></div>'+
  '<div class="mb-page" id="page-playoff" hidden><button data-page="home">← Inicio</button><section><h2>Camino a playoffs</h2>'+uxPlayoff+'<p>Inicio S'+esc(s.playoffStart)+' · '+esc(s.playoffTeams)+' equipos · Orden estimado por récord y PF, no bracket oficial.</p><div class="scroll"><table><thead><tr><th>#</th><th>Equipo</th><th>Récord</th><th>PF</th><th>PA</th></tr></thead><tbody>'+stand+'</tbody></table></div>'+sourcePanel('state','Estado y calendario de liga')+'<p>No se calculan probabilidades sin un modelo calibrado y bracket verificado.</p></section></div>'+
  '<div class="mb-page" id="page-committee" hidden><button data-page="home">← Inicio</button>'+committee+'</div>'+
  '<div class="mb-page" id="page-market" hidden><button data-page="home">← Inicio</button><section><h2>Comparación de mercado</h2><p>Comparación interna verificada; superioridad comercial no demostrada. Las proyecciones externas requieren capturas fechadas y scoring comparable.</p><button data-learn="market">Ver evidencia disponible</button><div id="learn-market"></div><p><a target="_blank" rel="noopener noreferrer" href="https://www.fantasypros.com/nfl/rankings/ppr-flex.php">FantasyPros</a> · <a target="_blank" rel="noopener noreferrer" href="https://www.fantasylife.com/nfl/utilization-report/season-stats">Fantasy Life</a> · <a target="_blank" rel="noopener noreferrer" href="https://www.draftsharks.com/">Draft Sharks</a></p>'+mbccMarketHtml_(a)+'</section></div>'+
  '<div class="mb-page" id="page-waivers" hidden><button data-page="home">← Inicio</button><section><h2>Waivers</h2><p>Prioridad #'+esc(s.priority)+' · IR '+esc(s.irUsed)+'/'+esc(s.irSlots)+' · Fecha límite trade S'+esc(s.tradeDeadline)+'</p><p>Solo candidatos del modelo sin dueño en la fotografía. No confirma reclamabilidad ni recomienda altas/bajas.</p><label>Posición <select id="waiverFilter"><option value="">Todas</option><option>QB</option><option>RB</option><option>WR</option><option>TE</option></select></label><div class="ux-roster">'+free+'</div>'+(!free?'<p>Sin candidatos verificables en esta vista.</p>':'')+sourcePanel('agents','Catálogo completo de agentes libres')+'</section></div>'+
  '<div class="mb-page" id="page-journal" hidden><button data-page="home">← Inicio</button><section><h2>Historial GM · Decision Journal</h2><p>Memoria canónica de Moneyball. Lectura directa, independiente del chat.</p><button id="journalLoad">Consultar decisiones vigentes</button> <label>Filtrar <select id="journalFilter"><option value="">Todas</option></select></label><div id="journalRecords" class="ux-timeline"></div></section></div>'+
  '<footer>Solo lectura en Sleeper · Comité guarda informes privados por acción explícita. No hay ejecución de movimientos.</footer></main></div>'+legacyJs+mbcc31Script_()+
  '<script>(function(){const $=id=>document.getElementById(id);function page(id){for(const p of document.querySelectorAll(".mb-page"))p.hidden=p.id!=="page-"+id;for(const b of document.querySelectorAll("[data-page]")){if(b.dataset.page===id)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");}window.scrollTo(0,0);const h=$("page-"+id).querySelector("h2");if(h){h.tabIndex=-1;h.focus({preventScroll:true});}}for(const b of document.querySelectorAll("[data-page]"))b.onclick=()=>page(b.dataset.page);function node(tag,text){const x=document.createElement(tag);x.textContent=text;return x;}function fail(target,e){target.textContent="No disponible: "+(e.message||String(e));}for(const b of document.querySelectorAll("[data-doc]"))b.onclick=()=>{const out=$("doc-"+b.dataset.doc);out.textContent="Cargando...";google.script.run.withFailureHandler(e=>fail(out,e)).withSuccessHandler(r=>{out.textContent=r.text+(r.truncated?" | Texto truncado":"");}).leerModuloControlCenter(b.dataset.doc);};$("waiverFilter").onchange=()=>{const v=$("waiverFilter").value;for(const r of document.querySelectorAll("[data-waiver-pos]"))r.hidden=!!v&&r.dataset.waiverPos!==v;};$("journalLoad").onclick=()=>{const out=$("journalRecords");out.textContent="Cargando...";google.script.run.withFailureHandler(e=>fail(out,e)).withSuccessHandler(r=>{out.replaceChildren(node("p",r.count+" decisiones registradas; últimas 30."));const filter=$("journalFilter");filter.replaceChildren();for(const k of ["",...new Set(r.records.map(d=>d.kind).filter(Boolean))]){const opt=node("option",k||"Todas");opt.value=k;filter.append(opt);}for(const d of r.records){const e=document.createElement("details");e.dataset.kind=d.kind;e.className="mb34-tone";e.dataset.tone=d.status==="APROBADA"?"positive":d.status==="DESCARTADA"?"danger":d.status==="CONDICIONADA"?"pending":"neutral";e.append(node("summary",d.date+" | "+d.status+" | "+d.id),node("p",d.why),node("p","Resultado: "+(String(d.result).startsWith("MBCC_GM_REVIEW_JSON:")?"Revisión semanal estructurada; consultar Resumen mientras esté vigente.":d.result)),node("p","Reversión: "+d.reversal),node("p","Fuentes: "+d.source));out.append(e);}filter.onchange=()=>{for(const e of out.querySelectorAll("[data-kind]"))e.hidden=!!filter.value&&e.dataset.kind!==filter.value;};}).leerModuloControlCenter("journal");};for(const b of document.querySelectorAll("[data-learn]"))b.onclick=()=>{const out=$("learn-"+b.dataset.learn);out.textContent="Cargando...";google.script.run.withFailureHandler(e=>fail(out,e)).withSuccessHandler(r=>{out.replaceChildren(node("p","Corte "+r.generatedAt+" | Cobertura "+JSON.stringify(r.coverage)));if(b.dataset.learn==="learning")mbcc34RenderAccuracy_(r.target85);for(const y of r.periods.slice(-1)){const table=document.createElement("table");const h=document.createElement("tr");for(const t of ["Pos","N","Volumen","Por posición","Eficiencia","Adaptativo","Cobertura 80%"])h.append(node("th",t));table.append(h);for(const p of y.rows){const tr=document.createElement("tr");for(const v of [p.pos,p.n,p.base,p.position,p.efficiency,p.adaptive,p.coverage===null?null:(100*p.coverage).toFixed(1)+"%"])tr.append(node("td",typeof v==="number"?v.toFixed(2):v===null?"N/D":String(v)));table.append(tr);}const w=document.createElement("div");w.className="scroll";w.append(table);const chart=document.createElement("div");chart.className="ux-learning";for(const p of y.rows){const card=document.createElement("div");card.className="ux-mini";card.append(node("h3",p.pos),node("p",typeof p.adaptive==="number"?p.adaptive.toFixed(2)+" pts de error medio":"Sin muestra"));const max=Math.max(1,...[p.base,p.position,p.adaptive].filter(v=>typeof v==="number"));for(const [label,v] of [["Volumen",p.base],["Por posición",p.position],["Adaptativo",p.adaptive]]){if(typeof v!=="number")continue;const bar=document.createElement("div");bar.className="ux-track";const fill=document.createElement("i");fill.style.width=(100*v/max)+"%";bar.append(fill);card.append(node("small",label+" · "+v.toFixed(2)),bar);}chart.append(card);}const detail=document.createElement("details");detail.append(node("summary","Ver métricas técnicas"),w);out.append(node("h3",y.year),chart,detail);}out.append(node("p","Vintages evaluados prospectivamente: "+r.prospective.length),node("p","Feedback de resultados archivados: "+r.feedback.length));for(const x of r.limitations)out.append(node("p",x));}).leerModuloControlCenter("learning");};})();</script>'+mbcc34Script_()+'</body></html>';
}
function probarSuiteControlCenter(){
  const a=mbccLoad_(),html=mbccSuiteHtml_(a),r=mbccOptimizer_(a,{},[]);
  mbccAssert_(['lineup','scout','learning','playoff','committee','market','waivers','journal'].every(x=>html.includes('id="page-'+x+'"')),'Faltan módulos.');
  const d=mbccDecisionList_(mbccDocText_('decisions'));
  console.log('MBCC SUITE OK | v'+a.version+' | S'+a.week+' | 8 módulos | '+d.count+' decisiones | '+r.count+' combinaciones | sin movimientos');
}

/** Manual market captures, strictly before first kickoff. No external API or scraping. */
function mbccMarketRecord_(a,input,now){
  const txt=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
  mbccAssert_(a.gate==='REFERENCIAS_CONDICIONALES'&&mbccStamp_(now)<mbccStamp_(a.kickoff),'Captura bloqueada: fuera de ventana pregame.');
  mbccAssert_(input&&txt(input.provider,100)&&txt(input.scoring,500)&&txt(input.url,1500)&&/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#][^\s]*)?$/i.test(input.url),'Proveedor, URL HTTPS y scoring requeridos.');
  mbccAssert_(txt(input.issuedAt,100)&&/([zZ]|[+-]\d\d:\d\d)$/.test(input.issuedAt)&&mbccStamp_(input.issuedAt)<=mbccStamp_(now),'Fecha de emisión inválida; incluye zona horaria.');
  mbccAssert_(Array.isArray(input.points)&&input.points.length>0&&input.points.length<=a.rows.length,'Agrega al menos una referencia.');
  const seen=new Set(),rows=[];
  for(const x of input.points){
    const p=a.rows.find(p=>p.id===x.id);
    mbccAssert_(p&&!seen.has(x.id)&&p.state==='CONDITIONAL_REFERENCE_ONLY'&&mbccNumber_(p.base)&&mbccNumber_(p.adaptive)&&mbccNumber_(x.points)&&Math.abs(x.points)<=150,'Referencia inválida o no comparable.');
    seen.add(x.id);rows.push({id:p.id,name:p.name,position:p.position,external:x.points,base:p.base,adaptive:p.adaptive});
  }
  rows.sort((x,y)=>x.id.localeCompare(y.id));
  const identity={schemaVersion:1,week:a.week,provider:input.provider.trim(),url:input.url.trim(),scoring:input.scoring.trim(),issuedAt:input.issuedAt,referenceVintage:a.sourceVintage,rows:rows};
  const record={...identity,marketId:mbccAuditHash_(identity),capturedAt:now,earliestKickoff:a.kickoff,scoringComparableVerified:false,sourceVerified:false,decisionAuthorized:false};
  return {...record,recordHash:mbccAuditHash_(record)};
}
function mbccMarketRead_(f){
  mbccAssert_(f.getSharingAccess()===DriveApp.Access.PRIVATE&&f.getEditors().length===0&&f.getViewers().length===0,'Archivo de mercado no exclusivamente privado.');
  const rec=JSON.parse(f.getBlob().getDataAsString('UTF-8')), {recordHash,...body}=rec;
  mbccAssert_(recordHash===mbccAuditHash_(body)&&f.getName()==='_MBCC_MARKET_'+rec.marketId+'.json'&&rec.schemaVersion===1&&rec.decisionAuthorized===false&&rec.scoringComparableVerified===false&&rec.sourceVerified===false,'Integridad de captura inválida.');
  return rec;
}
function guardarMercadoControlCenter(input){
  mbccOwner_();const lock=LockService.getScriptLock();mbccAssert_(lock.tryLock(10000),'Archivo ocupado.');
  try{
    const a=mbccLoad_(),rec=mbccMarketRecord_(a,input,new Date().toISOString()),folder=mbccAuditFolder_(true);
    const name='_MBCC_MARKET_'+rec.marketId+'.json',it=folder.getFilesByName(name);
    if(it.hasNext()){const old=mbccMarketRead_(it.next());mbccAssert_(!it.hasNext(),'Captura duplicada.');return {id:old.marketId,duplicate:true,n:old.rows.length};}
    const payload=JSON.stringify(rec),f=folder.createFile(name,payload,'application/json');
    mbccAssert_(f.getBlob().getDataAsString('UTF-8')===payload,'Escritura no conciliada.');mbccMarketRead_(f);
    return {id:rec.marketId,duplicate:false,n:rec.rows.length};
  }finally{lock.releaseLock();}
}
function mbccMarketGrade_(rec,radar,rosterId){
  if(rec.week!==radar.previousWeek)return {status:'SIN_RESULTADO_DE_ESTA_SEMANA_EN_RADAR',n:0};
  const p=radar.previousMatchups?.find(x=>x.roster_id===rosterId)?.players_points||{};
  const pairs=rec.rows.filter(x=>mbccNumber_(p[x.id]));
  const mae=k=>pairs.length?pairs.reduce((s,x)=>s+Math.abs(x[k]-p[x.id]),0)/pairs.length:null;
  return {status:'EXPLORATORIO_SCORING_Y_FUENTE_NO_CERTIFICADOS',n:pairs.length,external:mae('external'),base:mae('base'),adaptive:mae('adaptive'),closure:radar.closure};
}
function listarMercadoControlCenter(){
  mbccOwner_();const c=mbccConfig_(),radar=JSON.parse(DriveApp.getFileById(c.radarFileId).getBlob().getDataAsString('UTF-8'));
  const folder=mbccAuditFolder_(false);if(!folder)return [];
  const files=folder.getFiles(),rows=[];let n=0;
  while(files.hasNext()){const f=files.next();if(!/^_MBCC_MARKET_[a-f0-9]{64}\.json$/.test(f.getName()))continue;mbccAssert_(++n<=500,'Demasiadas capturas; revisar por lotes.');
    const r=mbccMarketRead_(f);rows.push({id:r.marketId,provider:r.provider,week:r.week,capturedAt:r.capturedAt,n:r.rows.length,grade:mbccMarketGrade_(r,radar,c.rosterId)});}
  return rows.sort((x,y)=>y.capturedAt.localeCompare(x.capturedAt)).slice(0,20);
}
function mbccMarketHtml_(a){
  const esc=mbccEsc_,eligible=a.rows.filter(p=>p.state==='CONDITIONAL_REFERENCE_ONLY'&&mbccNumber_(p.adaptive)&&mbccNumber_(p.base));
  const rows=eligible.map(p=>'<tr><td>'+esc(p.name)+'</td><td>'+mbccFmt_(p.adaptive)+'</td><td><input aria-label="Puntos externos '+esc(p.name)+'" data-market-id="'+esc(p.id)+'" type="number" min="-150" max="150" step="0.01" placeholder="N/D" style="width:100px"></td></tr>').join('');
  return '<details><summary>Registrar proyecciones externas antes del partido</summary><p>Introduce referencias de una sola fuente. No se verifica automáticamente su scoring, fecha o contenido. La comparación posterior usa puntos observados del radar y es exploratoria, no prueba de superioridad.</p><p><label>Proveedor <input id="marketProvider" placeholder="Proveedor"></label></p><p><label>URL <input id="marketUrl" type="url" placeholder="https://..."></label></p><p><label>Fecha de emisión con zona <input id="marketIssued" placeholder="2026-12-01T12:00:00-06:00"></label></p><p><label>Scoring declarado <input id="marketScoring" placeholder="PPR, reglas y diferencias"></label></p><div class="scroll"><table><thead><tr><th>Jugador</th><th>Moneyball</th><th>Fuente externa</th></tr></thead><tbody>'+rows+'</tbody></table></div><button id="marketSave"'+(eligible.length?'':' disabled')+'>Archivar captura privada</button></details><button id="marketHistory">Ver capturas y resultados disponibles</button><p id="marketStatus" aria-live="polite"></p><div id="marketList"></div>'+
  '<script>(function(){const $=id=>document.getElementById(id),status=t=>$("marketStatus").textContent=t;const fail=e=>{status("Error: "+(e.message||String(e)));$("marketSave").disabled=false;$("marketHistory").disabled=false;};$("marketSave").onclick=()=>{const p={provider:$("marketProvider").value,url:$("marketUrl").value,issuedAt:$("marketIssued").value,scoring:$("marketScoring").value,points:Array.from(document.querySelectorAll("[data-market-id]")).filter(x=>x.value.trim()!=="").map(x=>({id:x.dataset.marketId,points:Number(x.value)}))};$("marketSave").disabled=true;status("Archivando...");google.script.run.withFailureHandler(fail).withSuccessHandler(r=>{$("marketSave").disabled=false;status((r.duplicate?"Ya existía":"Guardada")+" | "+r.n+" jugadores | fuente y scoring no verificados");}).guardarMercadoControlCenter(p);};$("marketHistory").onclick=()=>{$("marketHistory").disabled=true;google.script.run.withFailureHandler(fail).withSuccessHandler(rows=>{$("marketHistory").disabled=false;const out=$("marketList");out.replaceChildren();for(const r of rows){const p=document.createElement("p"),g=r.grade;const fmt=x=>typeof x==="number"?x.toFixed(2):"N/D";p.textContent="S"+r.week+" | "+r.provider+" | "+r.n+" capturados | "+g.status+" | "+g.n+" pares | MAE externo "+fmt(g.external)+" / adaptativo "+fmt(g.adaptive)+" / base "+fmt(g.base);out.append(p);}status(rows.length+" capturas recientes.");}).listarMercadoControlCenter();};})();</script>';
}

/** UX 3.0: visual presentation, same decision gates and optimizer. */
function mbccUxState_(p){
  return ({EXCLUDED_BYE:'Descanso (BYE)',IR:'Reserva de lesionados',ROLE_REVIEW_REQUIRED:'Revisar rol',SCHEDULE_UNVERIFIED:'Calendario sin verificar',SHADOW_MISSING:'Sin pronóstico',SIN_MODELO:'Sin modelo',PREGAME_WINDOW_ENDED_RECHECK_LOCKS:'Revisar bloqueos',CONDITIONAL_REFERENCE_ONLY:'Salud por confirmar'})[p.state]||'Revisión pendiente';
}
function mbccUxHome_(a){
  const esc=mbccEsc_,fmt=mbccFmt_,r=mbccOptimizer_(a,{},[]);
  const ready=r.status==='OPTIMO_OFENSIVO_CONDICIONAL'&&r.current&&r.central;
  const delta=ready?r.centralDelta:null;
  const text=ready?(delta<1?'La diferencia estadística es pequeña.':'Hay una alternativa estadística para revisar.'):'La comparación necesita datos adicionales.';
  return '<section class="ux-hero"><div class="ux-eyebrow">TU EQUIPO · SEMANA '+esc(a.week)+'</div><h2>'+esc(text)+'</h2><p>'+esc(ready?'Revisa salud, rol y horarios antes de cambiar titulares.':'No se propone una alineación definitiva con información incompleta.')+'</p><div class="ux-hero-stats"><div><small>Ofensiva actual</small><strong>'+fmt(ready?r.current.adaptive:null)+'</strong><small>Puntos de referencia</small></div><div><small>Mejor diferencia matemática</small><strong>'+(delta===null?'N/D':'+'+fmt(delta))+'</strong><small>Sin ajuste médico</small></div></div><button class="ux-primary" data-page="lineup">Comparar alineaciones →</button><p class="ux-note">K y DEF no incluidos en los puntos. Sin autorización de cambios.</p></section>';
}
function mbccUxLineup_(a){
  const esc=mbccEsc_;
  const options=a.rows.filter(p=>['QB','RB','WR','TE'].includes(p.position)&&p.state==='CONDITIONAL_REFERENCE_ONLY'&&mbccNumber_(p.adaptive)).map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join('');
  const everyone=a.rows.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join('');
  return '<section class="ux-workbench"><h2>Compara antes de decidir</h2><p class="muted">Elige un jugador y simula qué pasaría si su producción bajara o no jugara. No es una predicción de lesión.</p><div class="ux-controls"><label>Jugador a evaluar<select id="uxRiskPlayer"><option value="">Sin reducción</option>'+options+'</select></label><label>Reducción hipotética <output id="uxRiskValue">0%</output><input id="uxRisk" type="range" min="0" max="50" step="5" value="0"></label><label class="ux-check"><input id="uxOut" type="checkbox"> Simular que no juega</label><button id="uxReset">Restablecer</button></div><div id="uxResults" aria-live="polite"></div><details><summary>¿Cómo calcula Moneyball?</summary><p>Prueba cada selección de siete jugadores ofensivos sin duplicados y con posiciones válidas. Compara el modelo original, el adaptativo y el escenario que elegiste. Menor pérdida máxima significa estar más cerca de la mejor alternativa en los tres supuestos; no significa menor probabilidad de lesión. No estima K/DEF, horarios individuales ni probabilidad de victoria.</p></details></section><section><h2>¿Por qué este jugador?</h2><label>Consulta cualquier jugador<select id="uxExplainPlayer">'+everyone+'</select></label><div id="uxExplain" aria-live="polite"></div></section>';
}
function mbccUxScout_(a){
  const esc=mbccEsc_,fmt=mbccFmt_;
  return '<div class="ux-roster">'+a.rows.map(p=>'<article class="ux-mini"><div class="ux-eyebrow">'+esc(p.position)+' · '+esc(p.slot==='WRRB_FLEX'?'FLEX':p.slot)+'</div><h3>'+esc(p.name)+'</h3><span class="ux-chip">'+esc(mbccUxState_(p))+'</span><div class="ux-pair"><div><small>S'+esc(a.previousWeek)+' real</small><strong>'+fmt(p.last)+'</strong></div><div><small>Referencia S'+esc(a.week)+'</small><strong>'+fmt(p.adaptive)+'</strong></div></div>'+(p.signals&&p.signals.length?'<details><summary>Señales del modelo</summary><pre class="mb-source">'+esc(JSON.stringify(p.signals,null,2))+'</pre></details>':'')+'</article>').join('')+'</div>';
}
function mbccUxPlayoff_(a){
  const s=a.suite||{},esc=mbccEsc_,fmt=mbccFmt_;
  if(!s.rankable||!Array.isArray(s.standings))return '<p>Clasificación no verificable con estos datos.</p>';
  const own=s.standings.find(t=>t.own),second=s.standings[1],cut=s.playoffTeams;
  const validCut=Number.isInteger(cut)&&cut>0&&cut<=s.standings.length;
  const track=s.standings.map((t,i)=>'<div class="ux-seed'+(t.own?' ux-seed-own':'')+(validCut&&i<cut?' ux-seed-in':'')+'" title="'+esc(t.name)+'">'+(i+1)+'</div>').join('');
  return '<div class="ux-mini mb34-tone" data-tone="info"><div class="ux-eyebrow">POSICIÓN ESTIMADA</div><div class="ux-big">'+esc(s.rank)+'° <small>de '+s.standings.length+'</small></div><div class="ux-seeds">'+track+'</div><p>'+esc(validCut?(s.rank<=cut?'Dentro del corte actual.':'Fuera del corte actual.'):'Corte de playoffs no verificado.')+' No garantiza clasificación.</p><p>PF propio '+fmt(own?.pf)+' · PF del segundo '+fmt(second?.pf)+'</p></div>';
}
function mbccUxCss_(){
  return 'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;background:#0a1019}main{max-width:1050px;padding:32px}h1{font-size:32px;letter-spacing:-1.3px}h2{font-size:22px;letter-spacing:-.4px}section,.mb-card,.mb-metric,.mb-tile{border-radius:20px;padding:22px;background:#151e2a;border-color:#263442}.mb-nav{gap:14px}.mb-tile{min-height:118px;transition:background .15s}.mb-tile:hover{background:#1d2b3b}.mb-tile strong{font-size:18px}.mb-tile small{font-size:13px}.mb-stats{gap:12px}.mb-metric strong{font-size:30px;letter-spacing:-1px;font-variant-numeric:tabular-nums}.ux-hero{background:linear-gradient(135deg,#182c37,#141e2b);padding:25px}.ux-hero h2{font-size:clamp(23px,4vw,34px);line-height:1.2;max-width:650px}.ux-eyebrow{font-size:11px;letter-spacing:1.4px;font-weight:700;color:#7cdbc0;margin-bottom:9px}.ux-hero-stats,.ux-pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:18px 0}.ux-hero-stats strong,.ux-big{display:block;font-size:36px;letter-spacing:-1.2px;font-weight:700}.ux-hero-stats small,.ux-pair small{display:block}.ux-primary{background:#53d6ad;color:#08241d;border:0;font-weight:700;padding:12px 18px}.ux-note{font-size:12px;color:#a8b7c9}.ux-controls{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:end;margin:20px 0}.ux-controls label,section>label{display:block;color:#bccbd9;font-size:13px}.ux-controls select,section>label select{display:block;width:100%;margin-top:8px}.ux-controls input[type=range]{display:block;width:100%;accent-color:#53d6ad;padding:0;margin:14px 0}.ux-controls output{float:right;color:#edf4fb;font-weight:700}.ux-check{display:flex!important;align-items:center;gap:8px}.ux-results,.ux-learning,.ux-roster{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:14px 0}.ux-mini{background:#101923;border:1px solid #2a3949;border-radius:16px;padding:16px;min-width:0}.ux-mini h3{margin:4px 0 12px;font-size:17px}.ux-chip{font-size:12px;color:#d8c4a0}.ux-pair strong{font-size:22px;display:block;font-variant-numeric:tabular-nums}.ux-track{height:7px;border-radius:10px;background:#283545;overflow:hidden;margin:7px 0 11px}.ux-track i{display:block;height:100%;border-radius:10px;background:#53d6ad}.ux-seeds{display:flex;gap:5px;margin:16px 0}.ux-seed{flex:1;text-align:center;background:#283545;border-radius:7px;padding:8px 0;color:#a8b7c9}.ux-seed-in{border-bottom:2px solid #53d6ad}.ux-seed-own{background:#53d6ad;color:#08241d;font-weight:700}.ux-source-details,.mb-source-details{margin:15px 0;color:#b8c6d5}.ux-source-details summary,.mb-source-details summary{padding:10px 0}.ux-mini .mb-player{grid-template-columns:42px 1fr auto}.ux-mini .mb-player strong{font-size:13px}.ux-mini .mb-player b{font-size:13px}.ux-mini .mb-player span{font-size:11px}.ux-mini .mb-player:last-child{border:0}button,input,select,textarea,a.mb-refresh{min-height:44px}input[type=checkbox],input[type=range]{min-height:0}button:focus-visible,select:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid #53d6ad;outline-offset:3px}@media(max-width:600px){main{padding:14px}section,.mb-card,.mb-metric,.mb-tile{padding:15px;border-radius:16px}.ux-results,.ux-learning{grid-template-columns:1fr}.ux-roster{gap:8px}.ux-mini{padding:12px}.ux-controls{grid-template-columns:1fr}.ux-hero-stats strong{font-size:30px}.mb-tile strong{font-size:15px}.mb-tile small{font-size:12px}}';
}
function mbccUxScript_(){
  return '<script>('+mbccUxClient_.toString()+')('+mbccOptimizer_.toString()+','+mbccUxState_.toString()+');</script>';
}
function mbccUxClient_(solve,stateLabel){
  const $=id=>document.getElementById(id),A=JSON.parse($('mbccData').textContent);
  const node=(tag,t,cl)=>{const e=document.createElement(tag);if(t!==undefined)e.textContent=t;if(cl)e.className=cl;return e;};
  const fmt=x=>typeof x==='number'&&Number.isFinite(x)?x.toFixed(2):'N/D';
  const signed=x=>typeof x==='number'&&Number.isFinite(x)?(x>=0?'+':'')+fmt(x):'N/D';
  const pmap=new Map(A.rows.map(p=>[p.id,p])),currentIds=new Set(A.rows.filter(p=>!['BANCA','IR','K','DEF'].includes(p.slot)).map(p=>p.id));
  const slot=x=>x==='WRRB_FLEX'?'FLEX':x;
  const change=(v)=>{const selected=new Set(v.assignment.map(p=>p.id));return {in:v.assignment.filter(p=>!currentIds.has(p.id)).map(p=>p.name),out:Array.from(currentIds).filter(id=>!selected.has(id)).map(id=>pmap.get(id).name)};};
  function bar(label,val,scale){const block=node('div');block.append(node('small',label+' · '+fmt(val)));const track=node('div',undefined,'ux-track'),fill=node('i');fill.style.width=(Math.max(0,Math.min(100,val/scale*100)))+'%';track.append(fill);block.append(track);return block;}
  function makeCard(title,v,R){const c=node('article',undefined,'ux-mini');const ch=change(v);c.append(node('div',title,'ux-eyebrow'),node('div',fmt(v.totals.adaptive),'ux-big'),node('small','Puntos ofensivos adaptativos · '+signed(R.current?v.totals.adaptive-R.current.adaptive:null)+' vs. actual'),node('p',ch.in.length?'Entran: '+ch.in.join(', ')+' · Salen: '+ch.out.join(', '):'Mismos jugadores que la alineación actual'));const scale=Math.max(1,R.current?.adaptive||0,...[R.central,R.robust].flatMap(x=>[x.totals.base,x.totals.adaptive,x.totals.stress]));c.append(bar('Modelo original',v.totals.base,scale),bar('Modelo adaptativo',v.totals.adaptive,scale),bar('Escenario elegido',v.totals.stress,scale));const d=node('details');d.append(node('summary','Ver selección ofensiva y K/DEF disponibles'));for(const p of [...v.assignment,...R.fixed]){const rr=node('div',undefined,'mb-player');rr.append(node('span',slot(p.slot)),node('strong',p.name),node('b',fmt(pmap.get(p.id)?.adaptive)));d.append(rr);}c.append(d);return c;}
  let result=null;
  function explain(){const p=pmap.get($('uxExplainPlayer').value),out=$('uxExplain');out.replaceChildren();if(!p)return;out.append(node('h3',p.name+' · '+p.position),node('p',stateLabel(p)),node('p','Referencia adaptativa '+fmt(p.adaptive)+' · Modelo original '+fmt(p.base)));if(result&&result.central){const selected=result.central.assignment.some(q=>q.id===p.id);if(['QB','RB','WR','TE'].includes(p.position))out.append(node('p',selected?'Incluido en la selección de máxima referencia adaptativa.':'No incluido en la selección de máxima referencia adaptativa bajo los filtros actuales.'));}out.append(node('p','Esto explica la comparación estadística, no certifica talento, salud ni una decisión del GM.','ux-note'));}
  function render(){const id=$('uxRiskPlayer').value,pct=Number($('uxRisk').value),omit=id&&$('uxOut').checked?[id]:[],risk=id?{[id]:pct}:{};$('uxRiskValue').value=pct+'%';$('uxRisk').disabled=!id||omit.length>0;$('uxOut').disabled=!id;const R=solve(A,risk,omit);result=R;const root=$('uxResults');root.replaceChildren();root.append(node('p',R.count+' selecciones ofensivas comparadas · '+(R.status==='OPTIMO_OFENSIVO_CONDICIONAL'?'Referencias condicionales':R.status==='COBERTURA_INCOMPLETA'?'Datos incompletos':'Comparación no disponible')));if(R.missing.length)root.append(node('p','Faltan referencias: '+R.missing.join(', ')));if(R.excluded.length)root.append(node('p','Excluidos: '+R.excluded.map(p=>p.name+' ('+p.reason+')').join(', ')));if(!R.central){root.append(node('p',R.reason));explain();return;}if(R.current){const actual=node('article',undefined,'ux-mini');actual.append(node('div','ALINEACIÓN ACTUAL','ux-eyebrow'),node('div',fmt(R.current.adaptive),'ux-big'),node('p','Escenario elegido: '+fmt(R.current.stress)+' puntos. K y DEF no sumados.'));root.append(actual);}else root.append(node('p','La alineación actual no es comparable en este escenario.'));const grid=node('div',undefined,'ux-results');grid.append(makeCard('MAYOR PROYECCIÓN',R.central,R),makeCard('MENOR PÉRDIDA ENTRE SUPUESTOS',R.robust,R));root.append(grid,node('p','K y DEF fijos sin estimar. Los escenarios no constituyen probabilidades ni decisiones aprobadas.','ux-note'));explain();}
  for(const id of ['uxRiskPlayer','uxRisk','uxOut'])$(id).addEventListener('input',render);
  $('uxReset').onclick=()=>{$('uxRiskPlayer').value='';$('uxRisk').value=0;$('uxOut').checked=false;render();};
  $('uxExplainPlayer').onchange=explain;render();
}

/** Dated human review from private decision registry. Not a health model. */
function mbccGmReview_(a,records,now){
  const fail=reason=>({status:'UNAVAILABLE',reason});
  const d=records.find(x=>typeof x.id==='string'&&x.id.startsWith('GM_UI_REVIEW_'));
  const marker='MBCC_GM_REVIEW_JSON:';
  if(!d||d.status!=='CONDICIONADA'||typeof d.result!=='string'||!d.result.startsWith(marker))return fail('Falta una revisión vigente del GM.');
  let p;try{p=JSON.parse(d.result.slice(marker.length));}catch(e){return fail('Revisión ilegible.');}
  const time=x=>typeof x==='string'&&/([zZ]|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;
  const stamp=time(p.reviewedAt),expiry=time(p.expiresAt);
  if(p.schemaVersion!==1||p.week!==a.week||p.referenceVintage!==a.sourceVintage||!Number.isFinite(stamp)||!Number.isFinite(expiry)||stamp>now||expiry<=now||expiry-stamp>48*3600000||a.gate!=='REFERENCIAS_CONDICIONALES'||now>=Date.parse(a.kickoff))return fail('La revisión caducó o cambiaron los datos. Solicita una nueva revisión.');
  if(!Array.isArray(p.rosterIds)||JSON.stringify(p.rosterIds.slice().sort())!==JSON.stringify(a.rows.map(x=>x.id).sort()))return fail('Cambió el roster; revisar antes de recomendar.');
  const by=new Map(a.rows.map(x=>[x.id,x])),pos=[['QB'],['RB'],['RB'],['WR'],['WR'],['TE'],['RB','WR'],['K'],['DEF']];
  if(!Array.isArray(p.lineup)||p.lineup.length!==9||new Set(p.lineup).size!==9||!p.lineup.every((id,i)=>{const x=by.get(id);return x&&pos[i].includes(x.position)&&x.slot!=='IR'&&x.state!=='IR'&&!x.medical?.blocked&&x.state!=='EXCLUDED_BYE'&&(i>=7||(x.state==='CONDITIONAL_REFERENCE_ONLY'&&mbccNumber_(x.adaptive)));}))return fail('Selección guardada ilegal o sin referencias.');
  const txt=(x,n)=>typeof x==='string'&&x.trim().length>0&&x.length<=n;
  if(!txt(p.verdict,300)||!txt(p.nextCheck,500)||!Array.isArray(p.alerts)||!Array.isArray(p.hunches)||p.alerts.length>14||p.hunches.length>5)return fail('Revisión incompleta.');
  for(const x of p.alerts)if(!x||!by.has(x.id)||!txt(x.label,100)||!txt(x.reason,400)||!txt(x.source,1000))return fail('Alerta incompatible.');
  for(const x of p.hunches)if(!x||!by.has(x.id)||by.get(x.id).state!=='CONDITIONAL_REFERENCE_ONLY'||!txt(x.reason,400)||!txt(x.counter,400)||!txt(x.source,1000))return fail('Corazonada incompatible.');
  if(new Set(p.hunches.map(x=>x.id)).size!==p.hunches.length)return fail('Corazonadas duplicadas.');
  return {...p,status:'CONDITIONAL_GM_REVIEW',decisionId:d.id,authorization:false};
}
function mbcc31Recommendation_(a){
  const g=a.gmReview||{},esc=mbccEsc_,fmt=mbccFmt_,valid=g.status==='CONDITIONAL_GM_REVIEW';
  const by=new Map(a.rows.map(p=>[p.id,p])),current=a.rows.filter(p=>!['IR','BANCA'].includes(p.slot));
  const ids=valid?g.lineup:current.map(p=>p.id),slots=['QB','RB1','RB2','WR1','WR2','TE','FLEX','K','DEF'];
  const off=ids.slice(0,7).map(id=>mbcc34Reference_(a,by.get(id)).points),points=off.length===7&&off.every(mbccNumber_)?off.reduce((sum,x)=>sum+x,0):null;
  const sp=id=>by.has(id)?mbcc34Reference_(a,by.get(id)).points:null;
  const k=sp(ids[7]),def=sp(ids[8]),full=ids.length===9&&points!==null&&k!==null&&def!==null?points+k+def:null;
  const rows=ids.map((id,i)=>{const p=by.get(id),status=mbcc34Status_(a,p),ref=mbcc34Reference_(a,p);return '<div class="mb31-person mb34-tone" data-tone="'+status.tone+'"><span class="mb31-pos">'+esc(valid?slots[i]:p.slot.replace('WRRB_',''))+'</span><div><strong>'+esc(p.name)+'</strong><small>'+esc(status.label)+'</small></div><b>'+fmt(ref.points)+'</b></div>';}).join('');
  return '<section class="mb31-feature"><div class="ux-eyebrow">SEMANA '+esc(a.week)+'</div><h2>'+(valid?'Mi alineación recomendada':'Alineación actual de Sleeper')+'</h2><p class="mb31-lead">'+esc(valid?g.verdict:g.reason||'Aún no hay revisión vigente del GM.')+'</p>'+(points!==null?'<div class="mb31-total"><strong>'+fmt(full===null?points:full)+'</strong><small>'+(full===null?'puntos ofensivos de referencia':'suma de nueve referencias · scoring mixto')+'</small></div>':'')+(valid?'<span class="mb31-pill">Recomendación provisional</span>':'')+'<div class="mb31-lineup">'+rows+'</div>'+(valid?'<details><summary>Cuándo volver a revisar</summary><p>'+esc(g.nextCheck)+'</p><small>Revisión: '+esc(g.reviewedAt)+' · Vence: '+esc(g.expiresAt)+' (UTC)</small></details>':'')+'<p class="ux-note">La suma completa, cuando disponible, es experimental y de scoring mixto. Salud y bloqueos por confirmar. Sin autorización de cambios.</p></section>';
}
function mbcc31Alerts_(a){
  const esc=mbccEsc_,g=a.gmReview||{},alerts=g.status==='CONDITIONAL_GM_REVIEW'?g.alerts:[],by=new Map(a.rows.map(p=>[p.id,p]));
  const cards=alerts.map(x=>'<article class="mb31-alert mb34-tone" data-tone="'+mbcc34Status_(a,by.get(x.id)).tone+'"><strong>'+esc(by.get(x.id).name)+'</strong><span class="mb31-pill">'+esc(x.label)+'</span><p>'+esc(x.reason)+'</p><details><summary>Fuente</summary><p class="mb31-wrap">'+esc(x.source)+'</p></details></article>').join('');
  const medical=a.rows.filter(p=>['ABSENT','Q','D','RECOVERY','OTHER'].includes(p.medical?.code)&&p.state!=='EXCLUDED_BYE').sort((a,b)=>Number(b.medical.blocked)-Number(a.medical.blocked)).map(p=>'<article class="mb31-alert mb34-tone" data-tone="'+(p.medical.blocked?'danger':p.medical.code==='Q'?'pending':'risk')+'"><strong>'+esc(p.name)+'</strong><span class="mb31-pill">'+esc(p.medical.label)+'</span>'+mbcc35MedicalHtml_(p)+'</article>').join('');
  const byes=a.rows.filter(p=>p.state==='EXCLUDED_BYE').map(p=>'<article class="mb31-alert mb34-tone" data-tone="calendar"><strong>'+esc(p.name)+'</strong><span class="mb31-pill">BYE</span><p>No juega esta semana.</p></article>').join('');
  return '<section><h2>En qué estar atentos</h2>'+(medical||cards?'':'<p>Sin alertas médicas visibles; no equivale a activos confirmados.</p>')+medical+cards+byes+'</section>';
}
function mbcc31Hunch_(a){
  const esc=mbccEsc_,fmt=mbccFmt_,g=a.gmReview||{},h=g.status==='CONDITIONAL_GM_REVIEW'?g.hunches:[],by=new Map(a.rows.map(p=>[p.id,p]));
  const scale=Math.max(1,...h.flatMap(x=>[by.get(x.id).adaptive,by.get(x.id).last]).filter(mbccNumber_));
  const bar=(n,label)=>'<div class="mb31-bar-label"><small>'+label+'</small><b>'+fmt(n)+'</b></div>'+(mbccNumber_(n)&&n>=0?'<div class="ux-track"><i style="width:'+Math.min(100,n/scale*100)+'%"></i></div>':'');
  return '<section><h2>Jugadores a seguir</h2><p class="muted">Corazonadas con argumentos y riesgos, no probabilidades ni ranking de talento.</p>'+(h.length?h.map(x=>{const p=by.get(x.id);return '<article class="mb31-hunch mb34-tone" data-tone="watch"><h3>'+esc(p.name)+'</h3><p>'+esc(x.reason)+'</p>'+bar(p.last,'S'+esc(a.previousWeek)+' real')+bar(p.adaptive,'S'+esc(a.week)+' referencia')+'<details><summary>Qué podría salir mal</summary><p>'+esc(x.counter)+'</p><small class="mb31-wrap">'+esc(x.source)+'</small></details></article>';}).join(''):'<p>Sin corazonadas vigentes registradas.</p>')+'</section>';
}
function mbcc31Home_(a){return mbcc31Recommendation_(a)+ '<button class="ux-primary" data-page="lineup">Ver escenarios de alineación →</button>'+mbcc31Alerts_(a)+mbcc31Hunch_(a);}
function mbcc31Lineup_(a){
  const esc=mbccEsc_,opts=a.rows.filter(p=>['QB','RB','WR','TE'].includes(p.position)&&p.state==='CONDITIONAL_REFERENCE_ONLY'&&mbccNumber_(p.adaptive)).map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join('');
  return mbcc31Recommendation_(a)+mbcc35FullHtml_(a)+'<section><h2>¿Y si cambia el panorama?</h2><p>Elige un jugador y toca un escenario.</p><label>Jugador<select id="mb31Player"><option value="">Selecciona un jugador</option>'+opts+'</select></label><div class="mb31-segment" role="group" aria-label="Escenario"><button data-case="normal" aria-pressed="true">Normal</button><button data-case="limited" aria-pressed="false">Limitado</button><button data-case="out" aria-pressed="false">Fuera</button></div><div id="mb31Result" aria-live="polite"></div><details><summary>Cómo funciona</summary><p>Normal usa la referencia adaptativa. Limitado reduce hipotéticamente un 25% de su magnitud; Fuera excluye al jugador. Se vuelve a enumerar cada selección ofensiva legal. No es un cálculo médico. La alternativa completa añade las mejores referencias K/DEF disponibles sin aplicarles la reducción; no certifica elegibilidad.</p></details></section>'+mbcc31Alerts_(a);
}
function mbcc31Scenario_(a,id,mode,solve){
  if(!['normal','limited','out'].includes(mode)||id&&!a.rows.some(p=>p.id===id&&['QB','RB','WR','TE'].includes(p.position)&&p.state==='CONDITIONAL_REFERENCE_ONLY'&&typeof p.adaptive==='number'))return {status:'BLOQUEADO',reason:'Escenario inválido.'};
  if(!id&&mode!=='normal')return {status:'BLOQUEADO',reason:'Selecciona un jugador.'};
  const adjusted={...a,rows:a.rows.map(p=>p.id===id&&mode==='limited'?{...p,adaptive:p.adaptive-Math.abs(p.adaptive)*.25}:p)};
  return solve(adjusted,{},mode==='out'?[id]:[]);
}
function mbcc31Script_(){return '<script>('+mbcc31Client_.toString()+')('+mbccOptimizer_.toString()+','+mbcc31Scenario_.toString()+');</script>';}
function mbcc31Client_(solve,scenario){
  const $=id=>document.getElementById(id),A=JSON.parse($('mbccData').textContent),select=$('mb31Player'),root=$('mb31Result'),buttons=Array.from(document.querySelectorAll('[data-case]'));
  let mode='normal';
  const node=(tag,t,cls)=>{const e=document.createElement(tag);e.textContent=t;if(cls)e.className=cls;return e;};
  const fmt=x=>typeof x==='number'&&Number.isFinite(x)?x.toFixed(2):'N/D';
  const current=new Set(A.rows.filter(p=>!['BANCA','IR','K','DEF'].includes(p.slot)).map(p=>p.id));
  function render(){
    const id=select.value;buttons.forEach(b=>{b.disabled=!id&&b.dataset.case!=='normal';b.setAttribute('aria-pressed',String(b.dataset.case===mode));});
    root.replaceChildren();const r=scenario(A,id,mode,solve);
    if(!r.central){root.append(node('p',r.reason||'No hay alternativa disponible.'));return;}
    const p=r.central,selected=new Set(p.assignment.map(x=>x.id)),ins=p.assignment.filter(x=>!current.has(x.id)),outs=A.rows.filter(x=>current.has(x.id)&&!selected.has(x.id));
    root.append(node('small',r.status==='COBERTURA_INCOMPLETA'?'Datos incompletos':'Alternativa matemática · '+r.count+' selecciones'),node('div',fmt(p.totals.adaptive),'ux-big'),node('p','Puntos ofensivos bajo este supuesto.'));
    if(ins.length)root.append(node('p','Entra: '+ins.map(x=>x.name).join(', ')),node('p','Sale: '+outs.map(x=>x.name).join(', ')));else root.append(node('p','Mismos jugadores que tu alineación actual.'));
    if(r.current)root.append(node('p','Tu alineación bajo este supuesto: '+fmt(r.current.adaptive)));
    else root.append(node('p','Tu alineación actual no es comparable bajo este supuesto.'));
    if(r.missing.length)root.append(node('p','Faltan datos: '+r.missing.join(', ')));
    const detail=node('details','');detail.append(node('summary','Ver alineación del escenario'));
    for(const x of p.assignment)detail.append(node('p',(x.slot==='WRRB_FLEX'?'FLEX':x.slot)+' · '+x.name));
    const known=(A.specialRefs||[]).filter(x=>typeof x.points==='number'&&Number.isFinite(x.points));
    const best=pos=>known.filter(x=>x.position===pos).sort((a,b)=>b.points-a.points||a.id.localeCompare(b.id))[0];
    const k=best('K'),d=best('DEF'),currentK=known.find(x=>x.slot==='K'),currentD=known.find(x=>x.slot==='DEF');
    if(k&&d){
      const total=p.totals.adaptive+k.points+d.points;
      root.append(node('h3','Equipo completo · scoring mixto'),node('div',fmt(total)+' pts','ux-big'),node('p','K: '+k.name+' · DEF: '+d.name));
      if(r.current&&currentK&&currentD)root.append(node('p','Diferencia frente a actual bajo este supuesto: '+fmt(total-r.current.adaptive-currentK.points-currentD.points)+' pts'));
      for(const x of [k,d])detail.append(node('p',x.position+' · '+x.name+' · '+fmt(x.points)));
    }else{for(const x of r.fixed)detail.append(node('p',x.slot+' · '+x.name+' (sin comparación completa)'));root.append(node('small','Sin nueve referencias vigentes; subtotal ofensivo únicamente.'));}
    root.append(detail,node('small','No reemplaza la recomendación del GM. Salud y horarios sin certificar; K/DEF experimentales.'));
  }
  select.onchange=()=>{mode='normal';render();};buttons.forEach(b=>b.onclick=()=>{mode=b.dataset.case;render();});render();
}
function mbcc31Css_(){
  return 'main{max-width:920px}body{background:#f3f5f8;color:#182635;color-scheme:light}section,.mb-card,.mb-metric,.mb-tile,.ux-mini{background:#fff;border:1px solid #e4e9ef;box-shadow:0 5px 18px #172f4210;color:#182635}small,.muted,.ux-note,.mb-source-details,.ux-controls label,section>label{color:#586879}.mb-tag,.ux-eyebrow,.mb-tile span,.number,.mb-player b{color:#087b68}.mb31-feature{background:linear-gradient(145deg,#e3f5ec,#fff 75%);border-color:#d4e8de}.mb31-lead{font-size:17px;font-weight:600}.mb31-total{display:flex;align-items:baseline;gap:12px;margin:14px 0}.mb31-total strong{font-size:40px;letter-spacing:-2px}.mb31-pill{display:inline-block;border-radius:20px;padding:5px 10px;background:#fff0d8;color:#805015;font-size:12px;font-weight:600;margin:5px 0}.mb31-lineup{margin:12px 0}.mb31-person{display:grid;grid-template-columns:52px 1fr auto;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid #e2e8ed}.mb31-person small{display:block;margin-top:4px}.mb31-pos{font-size:11px;font-weight:700;color:#546679}.mb31-warn{color:#8d5318!important}.mb31-person b{font-variant-numeric:tabular-nums}.mb31-alert,.mb31-hunch{border:1px solid #e2e7ee;background:#f9fafc;border-radius:16px;padding:14px;margin:10px 0}.mb31-alert strong{display:block;font-size:16px}.mb31-hunch h3{margin:0;font-size:18px}.mb31-bar-label{display:flex;justify-content:space-between;gap:10px}.ux-track{background:#e1e8ed}.ux-track i{background:#199d85}.mb31-wrap{overflow-wrap:anywhere}.mb31-segment{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;background:#e6ebf0;border-radius:14px;padding:5px;margin:16px 0}.mb31-segment button{border:0;background:transparent;color:#334155;font-weight:600}.mb31-segment button[aria-pressed=true]{background:#fff;box-shadow:0 2px 6px #21384720;color:#087b68}button,select,input,a.mb-refresh{background:#edf2f6;color:#182635;border-color:#d7e0e8}button:hover:not(:disabled),a.mb-refresh:hover{background:#e1ede8}.mb-tile:hover{background:#e8f6ef}.mb-alert{background:#fff4e2;color:#70491c}.mb-source{color:#334155}.mb-player{border-color:#e2e8ed}.mb-player span,.slot,th,footer{color:#59697b}td,th{border-color:#e1e7ed}.mb-own{background:#ddf4e8}.ux-chip{color:#805015}.ux-seed{background:#e3e9ef;color:#334155}.ux-seed-own{background:#168b75;color:white}.mb-track{background:#e1e8ed}.mb-track i{background:#199d85}.ux-primary{background:#097e69;color:white}.ux-big{font-size:34px}textarea{color-scheme:dark}a{color:#087b68}@media(max-width:600px){.mb31-total strong{font-size:34px}.mb31-person{gap:8px;grid-template-columns:42px 1fr auto}.mb31-feature{padding:16px}.mb31-segment button{padding:9px 3px}}';
}

/** Responsive desktop shell; presentation only, all recommendations remain dated. */
function mbcc32Icon_(id){
  const paths={
    home:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    lineup:'<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 3v18M16 3v18M3 12h18"/>',
    scout:'<circle cx="12" cy="12" r="9"/><path d="M3 12h5l2-5 4 10 2-5h5"/>',
    waivers:'<path d="M4 7h16l-4-4M20 17H4l4 4M20 7l-4 4M4 17l4-4"/>',
    playoff:'<path d="M8 3h8v7a4 4 0 0 1-8 0V3ZM8 5H4v2a4 4 0 0 0 4 4M16 5h4v2a4 4 0 0 1-4 4M12 14v5M8 21h8"/>',
    committee:'<path d="M20 15a2 2 0 0 1-2 2H9l-5 4V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2zM8 8h8M8 12h5"/>',
    journal:'<rect x="5" y="3" width="15" height="18" rx="2"/><path d="M9 7h7M9 11h7M9 15h5M3 7h3M3 12h3M3 17h3"/>',
    learning:'<path d="M3 3v18h18M6 15l4-5 4 3 6-7"/>',
    market:'<path d="M3 21h18M5 21V11h3v10M11 21V6h3v15M17 21V3h3v18"/>'
  };
  return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(paths[id]||paths.home)+'</svg>';
}
function mbcc32Nav_(nav,version){
  const items=[['home','','Resumen','Vista general'],...nav];
  return '<aside class="mb32-sidebar"><div class="mb32-brand"><div class="mb32-logo">'+mbcc32Icon_('lineup')+'</div><div><strong>Moneyball</strong><small>OMEGA</small></div></div><nav class="mb32-nav" aria-label="Navegación principal">'+items.map(([id,icon,name,sub])=>'<button title="'+mbccEsc_(name)+'" aria-label="'+mbccEsc_(name)+'" data-page="'+mbccEsc_(id)+'"'+(id==='home'?' aria-current="page"':'')+'>'+mbcc32Icon_(id)+'<span>'+mbccEsc_(name)+'</span></button>').join('')+'</nav><div class="mb32-sidefoot"><small>CONTROL CENTER</small><strong>v'+mbccEsc_(version)+'</strong><small>Acceso privado · Solo lectura</small></div></aside>';
}
function mbcc32Home_(a){
  return '<div class="mb32-dashboard"><div class="mb32-primary">'+mbcc31Recommendation_(a)+'<button class="ux-primary mb32-cta" data-page="lineup">Explorar escenarios '+ '<span aria-hidden="true">→</span></button></div><div class="mb32-alerts">'+mbcc31Alerts_(a)+'</div><div class="mb32-watch">'+mbcc31Hunch_(a)+mbcc35FullHtml_(a)+'</div></div>';
}
function mbcc32Css_(){
  return 'body{background:#f3f5f8}.mb32-shell{display:grid;grid-template-columns:216px minmax(0,1fr);min-height:100vh;max-width:1920px;margin:auto}.mb32-sidebar{height:100vh;position:sticky;top:0;display:flex;flex-direction:column;min-width:0;padding:26px 15px;background:#fff;border-right:1px solid #e1e7ec;overflow-y:auto;z-index:2}.mb32-brand{display:flex;gap:11px;align-items:center;padding:0 9px 30px}.mb32-logo{width:40px;height:40px;flex-shrink:0;display:grid;place-items:center;background:#087b68;color:white;border-radius:13px}.mb32-brand strong{font-size:19px;letter-spacing:-.65px;display:block}.mb32-brand small{display:block;font-size:10px;letter-spacing:2px;font-weight:700;color:#087b68}.mb32-nav{display:flex;flex-direction:column;gap:5px}.mb32-nav button{display:flex;align-items:center;gap:11px;text-align:left;background:transparent;border:0;border-radius:10px;padding:11px;color:#536475;min-width:0;white-space:nowrap;font-size:14px;min-height:44px}.mb32-nav button svg{flex-shrink:0}.mb32-nav button[aria-current=page]{background:#e4f3ed;color:#087b68;font-weight:700}.mb32-nav button:hover{background:#eef4f1}.mb32-sidefoot{margin-top:auto;padding:22px 10px 0;display:grid;gap:5px}.mb32-sidefoot small{font-size:10px}.mb32-shell>main{max-width:none;width:100%;min-width:0;margin:0;padding:30px clamp(18px,2.2vw,38px)}.mb32-shell header{margin-bottom:22px}.mb32-shell header h1{font-size:clamp(24px,2.3vw,32px)}.mb32-shell .mb-stats{gap:14px;margin-bottom:18px}.mb32-shell .mb-metric{padding:16px 20px;margin:0}.mb32-dashboard{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:18px;align-items:start}.mb32-primary,.mb32-alerts,.mb32-watch,.mb32-secondary{min-width:0}.mb32-dashboard section{margin:0}.mb32-watch{grid-column:1/-1}.mb32-primary .mb31-feature{padding:22px}.mb32-primary .mb31-lead{font-size:15px;line-height:1.5}.mb32-primary .mb31-total strong{font-size:40px}.mb32-primary .mb31-lineup{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.mb32-primary .mb31-person{display:grid;grid-template-columns:1fr auto;align-content:start;align-items:start;gap:4px 8px;background:#ffffffb8;border:1px solid #e2e9e6;border-radius:12px;padding:10px;min-width:0}.mb32-primary .mb31-pos{grid-column:1/-1;font-size:10px;letter-spacing:.6px}.mb32-primary .mb31-person strong{font-size:13px;line-height:1.25;display:block;overflow-wrap:anywhere}.mb32-primary .mb31-person small{font-size:10px;line-height:1.3}.mb32-primary .mb31-person b{font-size:14px;color:#087b68;white-space:nowrap}.mb32-cta{width:100%;margin-top:10px;display:flex;justify-content:space-between;align-items:center}.mb32-alerts .mb31-alert{padding:12px;margin:8px 0}.mb32-alerts .mb31-alert p{font-size:13px;line-height:1.45;margin:4px 0}.mb32-alerts .mb31-alert strong{font-size:14px}.mb32-alerts .mb31-pill{font-size:11px;margin:3px 0;padding:3px 8px}.mb32-alerts details summary,.mb32-watch details summary{font-size:12px;margin:6px 0 0}.mb32-watch>section{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}.mb32-watch>section>h2,.mb32-watch>section>p{grid-column:1/-1;margin:0}.mb32-watch .mb31-hunch{margin:0;min-width:0;background:#f8fafb}.mb32-watch .mb31-hunch p{font-size:13px;line-height:1.5}.mb32-watch .mb31-hunch h3{font-size:17px}.mb32-secondary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:16px;align-items:start}.mb32-secondary>details{background:#fff;border:1px solid #e2e8ed;border-radius:13px;padding:0 14px;margin:0;min-width:0}.mb32-secondary>details>summary{font-size:13px}.mb32-secondary section{box-shadow:none;padding:12px;margin:8px 0}.mb32-shell #page-lineup:not([hidden]){display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:16px;align-items:start}.mb32-shell #page-lineup>h2,.mb32-shell #page-lineup>p,.mb32-shell #page-lineup>button,.mb32-shell #page-lineup>details,.mb32-shell #page-lineup>section:nth-of-type(3){grid-column:1/-1;margin:0}.mb32-shell #page-lineup>button{justify-self:start}.mb32-shell #page-lineup>section{min-width:0;margin:0}.mb32-shell .ux-roster{grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr))}.mb32-shell .ux-learning{grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))}.mb32-shell [hidden]{display:none!important}.mb32-shell .mb32-nav button:focus-visible{outline:2px solid #087b68}.mb32-shell .ux-note{line-height:1.5}.mb32-shell footer{margin-top:12px}@media(min-width:1500px){.mb32-primary .mb31-lineup{grid-template-columns:repeat(3,minmax(0,1fr))}.mb32-alerts>section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.mb32-alerts>section>h2,.mb32-alerts>section>p{grid-column:1/-1}.mb32-alerts .mb31-alert{margin:0;min-width:0}.mb32-shell{grid-template-columns:232px minmax(0,1fr)}}@media(max-width:1100px){.mb32-shell{grid-template-columns:72px minmax(0,1fr)}.mb32-sidebar{padding:20px 10px}.mb32-brand{padding:0 5px 22px}.mb32-brand>div:nth-child(2),.mb32-nav button span,.mb32-sidefoot{display:none}.mb32-nav button{justify-content:center;padding:12px}.mb32-dashboard{gap:12px}.mb32-primary .mb31-lineup{grid-template-columns:1fr}.mb32-secondary{grid-template-columns:1fr}.mb32-shell #page-lineup:not([hidden]){grid-template-columns:1fr}}@media(max-width:760px){.mb32-shell{display:block}.mb32-sidebar{height:auto;position:static;display:block;padding:10px 12px;border-right:0;border-bottom:1px solid #e1e7ec;overflow:visible}.mb32-brand{display:none}.mb32-nav{display:flex;flex-direction:row;overflow-x:auto;gap:6px;scrollbar-width:thin;padding-bottom:4px}.mb32-nav button{flex-shrink:0;gap:6px;padding:8px 10px;font-size:12px}.mb32-nav button span{display:inline}.mb32-nav button svg{width:17px;height:17px}.mb32-shell>main{padding:15px 12px}.mb32-shell header{margin-bottom:12px}.mb32-shell header h1{font-size:23px}.mb32-shell .mb-stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:12px}.mb32-shell .mb-metric{padding:12px}.mb32-dashboard{grid-template-columns:minmax(0,1fr)}.mb32-primary .mb31-lineup{grid-template-columns:repeat(2,minmax(0,1fr))}.mb32-watch>section{grid-template-columns:1fr}.mb32-shell #page-lineup:not([hidden]){display:block}.mb32-shell #page-lineup>section{margin:12px 0}.mb32-shell #page-lineup>h2{margin-top:12px}}@media(max-width:360px){.mb32-primary .mb31-lineup{grid-template-columns:1fr}}';
}

/** Presentation only: resolves the existing source gates, never changes optimizer inputs. */
function mbcc34Reference_(a,p){
 const empty=label=>({points:null,interval:null,label});
 if(a.gate!=='REFERENCIAS_CONDICIONALES')return empty('Actualizar referencias');
 if(p.slot==='IR'||p.state==='IR')return empty('En IR');
 if(p.state==='EXCLUDED_BYE')return empty('BYE');
 if(p.medical?.blocked===true)return empty('No disponible · referencia no utilizable');
 if(['K','DEF'].includes(p.position)){
  const m=a.specialTeams||{},v=m.status==='SHADOW'?m.byId?.[p.id]:null;
  if(v?.state==='CONDITIONAL_REFERENCE_ONLY'&&v.position===p.position&&v.decisionAuthorized===false&&mbccNumber_(v.points))return {points:v.points,interval:Array.isArray(v.interval80)&&v.interval80.length===2&&v.interval80.every(mbccNumber_)?v.interval80:null,label:'Modelo experimental',opponent:v.opponent,sample:v.sample,recent:v.recentActual};
  return empty(m.status==='STALE'?'Actualizar K/DEF':v?.state==='BYE_OR_SCHEDULE_UNVERIFIED'?'Calendario por verificar':'Sin referencia K/DEF');
 }
 if(p.state==='CONDITIONAL_REFERENCE_ONLY'&&mbccNumber_(p.adaptive))return {points:p.adaptive,interval:p.interval,label:'Proyección provisional'};
 return empty(p.state==='ROLE_REVIEW_REQUIRED'?'Revisar rol':p.state==='SCHEDULE_UNVERIFIED'?'Calendario por verificar':'Sin referencia');
}
function mbcc34Status_(a,p){
 const g=a.gmReview||{},valid=g.status==='CONDITIONAL_GM_REVIEW',alert=valid?g.alerts.find(x=>x.id===p.id):null,watch=valid?g.hunches.find(x=>x.id===p.id):null,ref=mbcc34Reference_(a,p);
 const status=(tone,label)=>({tone,label,alert,watch,ref,recommended:valid&&g.lineup.includes(p.id)});
 const m=p.medical||{};
 if(m.blocked===true)return status('danger',m.label);
 if(p.slot==='IR'||p.state==='IR')return status('neutral','En IR fantasy');
 if(p.state==='EXCLUDED_BYE')return status('calendar','Descanso (BYE)');
 if(m.code==='Q')return status('pending',m.label);
 if(m.code==='D'||m.code==='RECOVERY'||m.code==='OTHER')return status('risk',m.label);
 if(alert){
  // Free-form GM labels are dated observations, not official availability codes.
  const label=alert.label;
  if(/lesi[oó]n|pantorrilla|questionable|hombro|revisar pie|revisar rol|injury|dolor|doubtful|out\b|conmoci[oó]n/i.test(label))return status('risk',label);
  if(/lunes|horario|partido/i.test(label)&&m.code!=='CLEAR')return status('calendar',label);
  if(m.code==='CLEAR'&&/lunes|horario|partido/i.test(label))return status('positive','Healthy · sin lesión reportada');
  return status('pending',label);
 }
 if(p.state==='ROLE_REVIEW_REQUIRED')return status('risk','Revisar rol');
 if(m.code==='CLEAR')return status('positive',m.label||'Healthy · sin lesión reportada');
 if(!mbccNumber_(ref.points))return status('neutral',ref.label);
 if(p.position==='DEF')return status('info','Salud individual no aplica a DEF');
 if(p.position==='K')return status('info','Disponibilidad no verificada');
 // A watchlist is not medical clearance. Keep unknown health explicit.
 if(watch)return status('watch','A seguir · salud por confirmar');
 return status('pending','Salud por confirmar');
}
/** Optional Precision Lab panel. Read-only; no changes to mbcc34Reference_ or optimizer. */
function mbcc36Precision_(x,pos,points,status){
 if(status!=='EXPERIMENTAL_DISPLAY_ONLY'||!x||!['QB','RB','WR','TE'].includes(pos)||x.position!==pos||x.points!==points||!mbccNumber_(points)||x.decisionAuthorized!==false||x.method!==(pos==='QB'?'symmetric':'conditional')||!Number.isInteger(x.calibrationN)||x.calibrationN<60)return null;
 const a=x.interval50,b=x.interval80,valid=v=>Array.isArray(v)&&v.length===2&&v.every(mbccNumber_);
 if(!valid(a)||!valid(b)||!(b[0]<=a[0]&&a[0]<=a[1]&&a[1]<=b[1]))return null;
 return {method:x.method,interval50:a.slice(),interval80:b.slice(),calibrationN:x.calibrationN,decisionAuthorized:false};
}
function mbcc36PrecisionHtml_(a,p,r){
 const x=p.precisionResearch,m=p.medical||{};
 if(a.gate!=='REFERENCIAS_CONDICIONALES'||!x||!mbccNumber_(r.points)||p.state!=='CONDITIONAL_REFERENCE_ONLY'||p.slot==='IR'||m.blocked===true)return '';
 const f=v=>v.map(mbccFmt_).join(' a ');
 return '<details><summary>Precision Lab · experimental</summary><small>Rango central 50%: '+f(x.interval50)+'</small><small>Rango de riesgo 80%: '+f(x.interval80)+'</small><small>'+mbccEsc_(x.method==='symmetric'?'Simétrico QB':'Condicional por nivel de producción')+' · '+mbccEsc_(x.calibrationN)+' casos de calibración.</small><p class="muted">Condicionado a partido registrado; no incorpora probabilidad de disponibilidad ni modifica el pronóstico o las decisiones del GM.</p></details>';
}
function mbcc34Roster_(a){
 const esc=mbccEsc_,fmt=mbccFmt_,entries=a.rows.map(p=>({p,s:mbcc34Status_(a,p)}));
 const card=({p,s})=>{
  const r=s.ref,kind=p.slot==='BANCA'?'bench':p.slot==='IR'?'ir':'starter';
  const attrs=' data-roster-card data-group="'+kind+'" data-pos="'+esc(p.position)+'" data-risk="'+(s.tone==='risk'||s.tone==='danger'||p.medical?.code==='Q')+'" data-watch="'+Boolean(s.watch)+'" data-bye="'+(p.state==='EXCLUDED_BYE')+'"';
  const interval=r.interval&&mbccNumber_(r.points)?'<small>Intervalo nominal 80%: '+r.interval.map(fmt).join(' a ')+'</small>':'';
  return '<article class="mb34-player mb34-tone" data-tone="'+s.tone+'"'+attrs+'><div class="mb34-top"><span class="ux-eyebrow">'+esc(p.position)+' · '+esc(p.slot==='WRRB_FLEX'?'FLEX':p.slot)+'</span><span class="mb34-avatar" aria-hidden="true">'+esc(p.position)+'</span></div><h3>'+esc(p.name)+'</h3><span class="mb34-status"><span aria-hidden="true">●</span> '+esc(s.label)+'</span><div class="mb34-tags">'+(s.recommended?'<span class="mb34-chip">GM provisional</span>':'')+(s.watch?'<span class="mb34-chip mb34-purple">A seguir</span>':'')+(s.alert?'<span class="mb34-chip mb34-context">'+esc(s.alert.label)+'</span>':'')+'</div><div class="ux-pair"><div><small>S'+esc(a.previousWeek)+' real</small><strong>'+fmt(p.last)+'</strong></div><div><small>Referencia S'+esc(a.week)+'</small><strong>'+fmt(r.points)+'</strong></div></div><small>'+esc(r.label)+(r.opponent?' · vs. '+esc(r.opponent):'')+'</small>'+interval+mbcc36PrecisionHtml_(a,p,r)+mbcc35MedicalHtml_(p)+(s.alert?'<p class="mb34-note">'+esc(s.alert.reason)+'</p>':'')+(s.watch?'<details><summary>Tesis de scouting</summary><p>'+esc(s.watch.reason)+'</p><p>Riesgo: '+esc(s.watch.counter)+'</p><small>'+esc(s.watch.source)+'</small></details>':'')+(s.alert?'<details><summary>Fuente y revisión</summary><small>'+esc(s.alert.source)+'</small></details>':'')+(p.signals?.length?'<details><summary>Señales del modelo</summary><pre class="mb-source">'+esc(JSON.stringify(p.signals,null,2))+'</pre></details>':'')+'</article>';
 };
 const groups=[['starter','Titulares'],['bench','Banca'],['ir','Reserva de lesionados']];
 const count=t=>entries.filter(x=>x.s.tone===t).length;
 return '<div class="mb34-summary"><div><strong>'+entries.length+'</strong><small>Jugadores</small></div><div data-tone="risk" class="mb34-tone"><strong>'+entries.filter(x=>['risk','danger'].includes(x.s.tone)||x.p.medical?.code==='Q').length+'</strong><small>Riesgos señalados</small></div><div data-tone="calendar" class="mb34-tone"><strong>'+entries.filter(x=>x.p.state==='EXCLUDED_BYE').length+'</strong><small>BYE confirmado por modelo</small></div><div data-tone="info" class="mb34-tone"><strong>'+entries.filter(x=>mbccNumber_(x.s.ref.points)).length+'/'+entries.length+'</strong><small>Con referencia</small></div></div><p class="muted">Healthy = sin lesión reportada en la foto vigente de Sleeper, no activo confirmado. Reportes del GM, rol y corazonadas siguen visibles por separado.</p><div class="mb34-filter"><label>Vista <select id="mb34Group"><option value="">Todos</option><option value="starter">Titulares</option><option value="bench">Banca</option><option value="ir">IR</option><option value="risk">Riesgos señalados</option><option value="bye">BYE</option><option value="watch">A seguir</option></select></label><label>Posición <select id="mb34Pos"><option value="">Todas</option>'+['QB','RB','WR','TE','K','DEF'].map(x=>'<option>'+x+'</option>').join('')+'</select></label><span id="mb34Count" aria-live="polite">'+entries.length+' jugadores</span></div>'+groups.map(([key,label])=>{const e=entries.filter(({p})=>(p.slot==='BANCA'?'bench':p.slot==='IR'?'ir':'starter')===key);return '<div data-roster-group><h3 class="mb34-group-title">'+label+' <small>'+e.length+'</small></h3><div class="mb34-grid">'+e.map(card).join('')+'</div></div>';}).join('')+'<p id="mb34Empty" hidden>No hay jugadores que coincidan con estos filtros.</p>';
}
function mbcc34AccuracyData_(a,r){
 const year=String(r?.season||Object.keys(r?.retrospective||{}).sort().at(-1)||''),period=r?.retrospective?.[year]||{},special=a.specialTeams?.status==='SHADOW'?a.specialTeams.metrics:{};
 return ['QB','RB','WR','TE','K','DEF'].map(pos=>{
  const st=['K','DEF'].includes(pos),p=st?special?.[pos]:period[pos],m=st?p?.pointAccuracy?.adaptive:p?.pointAccuracy?.adaptive_ensemble;
  return {pos,n:m?.n??null,rates:m?.rates??null,hits:m?.hits??null,mae:st?p?.mae?.adaptive??null:p?.metrics?.adaptive_ensemble?.mae??null,baseline:st?p?.mae?.season??null:p?.metrics?.season_mean?.mae??null,basis:st?'Sleeper · histórico rostered':'NFLverse · PPR ajustado',year:st?a.specialTeams?.season??null:year||null};
 });
}
function mbcc34Accuracy_(a){
 return '<section class="mb34-accuracy"><div class="mb34-accuracy-head"><div><div class="ux-eyebrow">TARGET 85</div><h2>¿Qué tan precisos somos?</h2><p>Meta: superar 85% de aciertos a ±5 puntos. No es probabilidad de éxito.</p></div><strong class="mb34-goal">85%+</strong></div><p class="muted">Histórico retrospectivo. Las bases ofensivas y K/DEF son diferentes; no se calcula un global BRR. Resultados prospectivos se muestran por separado cuando existan.</p><label>Tolerancia de evaluación <select id="mb34Tolerance"><option value="3">±3 pts</option><option value="5" selected>±5 pts · principal</option><option value="7">±7 pts</option></select></label><div id="mb34AccuracyCards" class="mb34-accuracy-grid" aria-live="polite"></div><p class="ux-note">Pulsa Consultar resultados para cargar las métricas ofensivas publicadas; si aún no están disponibles se mantienen N/D.</p><script type="application/json" id="mb34Initial">'+JSON.stringify(mbcc34AccuracyData_(a,null)).replace(/</g,'\\u003c')+'</script></section>';
}
function mbcc34Script_(){return '<script>'+mbcc34RenderAccuracy_.toString()+';('+mbcc34Client_.toString()+')();</script>';}
function mbcc34RenderAccuracy_(rows){
 const root=document.getElementById('mb34AccuracyCards'),select=document.getElementById('mb34Tolerance');if(!root||!select||!Array.isArray(rows))return;
 const node=(tag,t,cls)=>{const e=document.createElement(tag);e.textContent=t;if(cls)e.className=cls;return e;};
 function paint(){
  const t=select.value;root.replaceChildren();
  for(const p of rows){
   const rate=p.rates?.[t],valid=typeof rate==='number'&&Number.isFinite(rate)&&rate>=0&&rate<=1,card=node('article','','mb34-tone mb34-accuracy-card');card.dataset.tone=valid?'info':'neutral';
   card.append(node('h3',p.pos),node('strong',valid?(100*rate).toFixed(1)+'%':'N/D','mb34-score'));
   if(valid){const track=node('div','','mb34-target-track'),fill=node('i',''),mark=node('b','');fill.style.width=(100*rate)+'%';track.append(fill,mark);card.append(track,node('small',p.hits[t]+'/'+p.n+' aciertos · '+(rate>.85?'supera meta en muestra':rate===.85?'igual a meta':(85-100*rate).toFixed(1)+' pp debajo de meta')));}
   card.append(node('small',p.basis),node('small','MAE adaptativo '+(typeof p.mae==='number'?p.mae.toFixed(2):'N/D')+' · temporada '+(typeof p.baseline==='number'?p.baseline.toFixed(2):'N/D')));root.append(card);
  }
 }select.onchange=paint;paint();
}
function mbcc34Client_(){
 const $=id=>document.getElementById(id),g=$('mb34Group'),p=$('mb34Pos');
 if(g&&p){
  const filter=()=>{let count=0;for(const c of document.querySelectorAll('[data-roster-card]')){const k=g.value,ok=(!k||c.dataset.group===k||(['risk','bye','watch'].includes(k)&&c.dataset[k]==='true'))&&(!p.value||c.dataset.pos===p.value);c.hidden=!ok;if(ok)count++;}for(const x of document.querySelectorAll('[data-roster-group]'))x.hidden=!x.querySelector('[data-roster-card]:not([hidden])');$('mb34Count').textContent=count+' jugadores';$('mb34Empty').hidden=count!==0;};
  g.onchange=filter;p.onchange=filter;filter();
 }
 if($('mb34Initial'))mbcc34RenderAccuracy_(JSON.parse($('mb34Initial').textContent));
}
function mbcc34Css_(){
 return ':root{color-scheme:light;--mb34-ink:#172334;--mb34-bg:#f4f6fa;--mb34-accent:#087b68}body{background:var(--mb34-bg);color:var(--mb34-ink)}.mb34-tone{--tone-bg:#f1f5f9;--tone-text:#475569;--tone-border:#dce3eb}.mb34-tone[data-tone=pending]{--tone-bg:#fff8e5;--tone-text:#854d0e;--tone-border:#eddaa6}.mb34-tone[data-tone=risk]{--tone-bg:#fff0df;--tone-text:#9a3412;--tone-border:#f2c59e}.mb34-tone[data-tone=calendar]{--tone-bg:#e8effd;--tone-text:#1e40af;--tone-border:#c9d7f7}.mb34-tone[data-tone=watch]{--tone-bg:#f1eafe;--tone-text:#6b21a8;--tone-border:#ded0f4}.mb34-tone[data-tone=info]{--tone-bg:#e6f4fa;--tone-text:#075985;--tone-border:#c3e1ed}.mb34-tone[data-tone=positive]{--tone-bg:#e7f6ed;--tone-text:#166534;--tone-border:#bee2cb}.mb34-tone[data-tone=danger]{--tone-bg:#fde8e8;--tone-text:#991b1b;--tone-border:#edbcbc}.mb34-tone{background:var(--tone-bg)!important;border:1px solid var(--tone-border)!important;border-radius:14px}.mb34-tone .mb34-status,.mb34-tone .mb31-pill{color:var(--tone-text);background:transparent}.mb34-tone .ux-eyebrow,.mb34-tone .mb31-pos{color:var(--tone-text)}.mb34-tone .mb31-warn{color:var(--tone-text)!important}.mb34-summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:16px 0}.mb34-summary>div{padding:16px;border:1px solid #e2e8f0;border-radius:14px;background:#fff}.mb34-summary strong{display:block;font-size:28px;letter-spacing:-1px}.mb34-filter{display:flex;gap:12px;align-items:end;flex-wrap:wrap;margin:18px 0}.mb34-filter label{display:grid;gap:5px;font-size:12px;font-weight:600}.mb34-filter span{font-size:13px;color:#475569;padding:10px 0}.mb34-group-title{font-size:17px;margin:22px 0 10px}.mb34-group-title small{font-size:12px;margin-left:8px}.mb34-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:12px}.mb34-player{min-width:0;padding:15px;box-shadow:0 4px 12px #17233408;overflow-wrap:anywhere}.mb34-top{display:flex;align-items:center;justify-content:space-between;gap:8px}.mb34-avatar{display:grid;place-items:center;width:32px;height:32px;background:#ffffffb8;color:var(--tone-text);border:1px solid var(--tone-border);border-radius:10px;font-size:11px;font-weight:700}.mb34-player h3{margin:8px 0;font-size:16px}.mb34-status{display:block;font-size:12px;font-weight:650;line-height:1.45}.mb34-tags{display:flex;gap:4px;flex-wrap:wrap;margin:8px 0}.mb34-chip{border:1px solid #d0e3da;background:#f2faf5;border-radius:20px;padding:3px 7px;font-size:10px;color:#166534;font-weight:600}.mb34-purple{color:#6b21a8;background:#f5efff;border-color:#ded0f4}.mb34-player .ux-pair{margin:12px 0;gap:10px}.mb34-player .ux-pair strong{font-size:23px;letter-spacing:-.6px}.mb34-player small{color:#435268}.mb34-note{font-size:12px;line-height:1.45}.mb34-player details summary{font-size:12px;font-weight:600}.mb34-player details small{overflow-wrap:anywhere}.mb34-accuracy-head{display:flex;justify-content:space-between;align-items:center;gap:12px}.mb34-goal{font-size:38px;color:#087b68;letter-spacing:-2px}.mb34-accuracy-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:12px;margin:15px 0}.mb34-accuracy-card{padding:15px}.mb34-accuracy-card h3{margin:0}.mb34-score{display:block;font-size:30px;letter-spacing:-1px;margin:8px 0}.mb34-accuracy-card small{display:block;margin:5px 0}.mb34-target-track{position:relative;height:9px;background:#c6d5e0;border-radius:9px;margin:12px 0}.mb34-target-track i{height:100%;display:block;background:#087b68;border-radius:9px}.mb34-target-track b{position:absolute;left:85%;height:15px;top:-3px;width:2px;background:#172334}.mb32-shell .mb-metric:nth-child(1){background:#e7f6ed;border-color:#cee9d7}.mb32-shell .mb-metric:nth-child(2){background:#e8effd;border-color:#cfdbf7}.mb32-shell .mb-metric:nth-child(3){background:#fff5d9;border-color:#f0e0b5}.mb32-shell .mb-metric:nth-child(4){background:#f1eafe;border-color:#ded0f4}.mb32-watch .mb31-hunch .ux-track i{background:#8756c6}.ux-timeline details{padding:12px;margin:10px 0}.mb34-tone summary{color:var(--tone-text)}.mb-page h2:focus:not(:focus-visible){outline:none}.mb32-shell button,.mb32-shell select{transition:background .14s,border-color .14s}.mb32-shell :focus-visible{outline:2px solid #087b68;outline-offset:3px}.mb32-shell textarea{background:#f7f9fc!important;color:#172334!important;border-color:#cbd5e1!important;color-scheme:light}.mb32-shell #page-lineup>section:nth-of-type(2){grid-column:1/-1}.mb32-shell #page-lineup>section:nth-of-type(3){grid-column:1/2}.mb32-shell #page-lineup>section:nth-of-type(4){grid-column:2/3}.mb32-shell .mbst-full{grid-column:1/-1}.mb32-watch>.mbst-full{display:block;margin-top:14px}.mb32-watch>.mbst-full .ux-results{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.mb32-shell .ux-primary{background:#087b68;color:#fff}@media(max-width:1100px){.mb32-shell #page-lineup>section:nth-of-type(n){grid-column:1/-1}}@media(max-width:760px){.mb34-summary{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.mb34-summary>div{padding:12px}.mb34-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.mb34-player{padding:12px}.mb34-player .ux-pair strong{font-size:19px}.mb34-player .ux-pair{gap:6px}.mb34-goal{font-size:27px}.mb34-filter{gap:8px}.mb34-filter select{max-width:100%}.mb32-watch>.mbst-full .ux-results{grid-template-columns:1fr}}@media(max-width:420px){.mb34-grid{grid-template-columns:1fr}}@media(prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}';
}

/** Source date is acquisition time, not the time of an official practice report. */
function mbcc35HealthSnapshot_(radar,now){
 try{
  const r=radar.healthSnapshot;if(!r||radar.injuryStatus!=='SLEEPER_DAILY_SNAPSHOT')return null;
  const {hash,...body}=r,t=Date.parse(r.observedAt),radarTime=Date.parse(radar.observedAt);
  if(r.schemaVersion!==1||r.source!=='SLEEPER_DAILY_CATALOG'||r.authorization!==false||r.week!==radar.week||
    !Number.isFinite(t)||!Number.isFinite(radarTime)||t>radarTime||t>now||now-t>26*3600000||
    !r.byId||typeof r.byId!=='object'||Array.isArray(r.byId)||hash!==mbccAuditHash_(body))return null;
  return r;
 }catch(e){return null;}
}
function mbcc35Medical_(snapshot,id){
 const missing={code:'UNKNOWN',label:'Salud por confirmar',blocked:false};
 if(!snapshot||!Object.prototype.hasOwnProperty.call(snapshot.byId,id))return missing;
 const p=snapshot.byId[id];
 if(!p)return missing;
 const d=(p.designation||'').trim().toLowerCase(),status=String(p.rosterStatus||'').trim().toLowerCase();
 const result=(code,label,blocked=false)=>({code,label,blocked,observedAt:snapshot.observedAt,designation:p.designation,practice:p.practice,previousRisk:p.lastRisk,lastRiskAt:p.lastRiskAt});
 // Specific absence designations take precedence; NFL roster status is distinct from fantasy IR.
 if(['ir','injured reserve','pup','nfi','suspended','sus'].includes(d)||['ir','injured reserve','pup','nfi','suspended'].includes(status))return result('ABSENT',p.designation||p.rosterStatus,true);
 if(p.designationPresent!==true||!(p.designation===null||typeof p.designation==='string'))return missing;
 if(d==='out'||d==='o')return result('ABSENT','OUT · Sleeper',true);
 if(d==='doubtful'||d==='d')return result('D','Doubtful · Sleeper');
 if(d==='questionable'||d==='q')return result('Q','Questionable · Sleeper');
 if(d&&!['healthy','active','none'].includes(d))return result('OTHER','Revisar: '+p.designation);
 const stamp=Date.parse(p.lastRiskAt),observed=Date.parse(snapshot.observedAt);
 const active=p.active===true&&typeof p.team==='string'&&p.team.trim()&&(!status||status==='active');
 if(Number.isFinite(stamp)&&stamp<=observed&&observed-stamp<=7*86400000)return {...result('RECOVERY','Sin etiqueta actual · revisar recuperación'),clearable:Boolean(active)};
 if(active)return result('CLEAR','Healthy · sin lesión reportada');
 return result('UNKNOWN','Salud por confirmar');
}
function mbcc35MedicalHtml_(p){
 const m=p.medical;if(!m?.observedAt)return '';
 return '<div class="mb35-source"><small>'+mbccEsc_(m.label)+' · Sleeper</small><small>Consultado: '+mbccEsc_(m.observedAt)+' UTC</small>'+(m.practice?'<small>Práctica en catálogo: '+mbccEsc_(m.practice)+' (fecha del reporte no verificada)</small>':'')+(m.code==='RECOVERY'?'<small>Designación reciente: '+mbccEsc_(m.previousRisk||'N/D')+'</small>':'')+(m.report?'<details><summary>Reporte contrastado por GM</summary><small>'+mbccEsc_(m.report.reportedAt)+' · '+mbccEsc_(m.report.source)+'</small></details>':'')+'</div>';
}
function mbcc35FullHtml_(a){
 if(typeof mbstFullHtml_!=='function')return '';
 // Restrict comparison only; do not alter raw forecasts or archived Target85 data.
 return mbstFullHtml_({...a,rows:a.rows.map(p=>p.medical?.blocked===true?{...p,state:'IR'}:p)});
}
function mbcc35Css_(){
 return '.mb35-source{border-top:1px solid var(--tone-border,#dce3eb);padding-top:7px;margin-top:7px;display:grid;gap:3px}.mb34-player>small{display:block;margin-top:4px}.mb34-context{background:#fff7e9;border-color:#ead4b7;color:#854d0e}.mb34-player[data-tone=positive] .mb34-status{color:#166534}';
}

/** Optional dated, manually verified source from the private weekly GM review.
 * No inference of medical clearance from an undated practice field.
 */
function mbcc35ApplyReport_(medical,review,id){
 const m=medical||{code:'UNKNOWN',label:'Salud por confirmar',blocked:false};
 if(review?.status!=='CONDITIONAL_GM_REVIEW'||!Array.isArray(review.healthEvidence)||review.healthEvidence.length>28||m.blocked)return m;
 const reviewed=Date.parse(review.reviewedAt),events=review.healthEvidence.filter(e=>e&&e.id===id&&['CLEARED','FULL_PRACTICE_NO_DESIGNATION','INJURY_LIMITED','INJURY_DNP'].includes(e.kind)&&typeof e.source==='string'&&e.source.trim()&&e.source.length<=1000&&typeof e.reportedAt==='string'&&/([zZ]|[+-]\d\d:\d\d)$/.test(e.reportedAt)&&Number.isFinite(Date.parse(e.reportedAt))&&Date.parse(e.reportedAt)<=reviewed&&reviewed-Date.parse(e.reportedAt)<=48*3600000).sort((a,b)=>Date.parse(b.reportedAt)-Date.parse(a.reportedAt));
 if(!events.length)return m;
 const e=events[0],report={reportedAt:e.reportedAt,source:e.source};
 if(['INJURY_LIMITED','INJURY_DNP'].includes(e.kind)&&!['Q','D','OTHER'].includes(m.code)&&m.observedAt)return {...m,code:'OTHER',label:'Riesgo reportado · '+(e.kind==='INJURY_DNP'?'no entrenó por lesión':'práctica limitada por lesión'),report};
 if(['CLEARED','FULL_PRACTICE_NO_DESIGNATION'].includes(e.kind)&&['CLEAR','RECOVERY'].includes(m.code)&&(m.code==='CLEAR'||m.clearable===true&&Date.parse(e.reportedAt)>Date.parse(m.lastRiskAt)))return {...m,code:'CLEAR',label:'Healthy · reporte contrastado',report};
 return m;
}

/** Private read-only late swap. Archived projections retain their original vintage. */
function mbccLateInputs_(league, rosters, matchups, sleeperGames, csv, season, week, own, now) {
  const reject = reason => { throw new Error(reason); };
  const settings = league.settings || {};
  const slots = (league.roster_positions || []).filter(s => s !== 'BN');
  if (String(league.season) !== String(season) || settings.num_teams !== 10 ||
      settings.best_ball !== 0 || settings.max_subs !== 0 ||
      slots.join() !== 'QB,RB,RB,WR,WR,TE,WRRB_FLEX,K,DEF') reject('Reglas BRR o AutoSubs por verificar.');
  const roster = rosters.find(r => r.roster_id === own.roster_id);
  const match = matchups.find(m => m.roster_id === own.roster_id);
  if (!roster || !match || rosters.length !== 10 || matchups.length !== 10 ||
      new Set(rosters.map(r => r.roster_id)).size !== 10 ||
      new Set(matchups.map(m => m.roster_id)).size !== 10 ||
      JSON.stringify(roster.starters) !== JSON.stringify(own.starters) ||
      JSON.stringify(match.starters) !== JSON.stringify(own.starters) ||
      JSON.stringify([...roster.players].sort()) !== JSON.stringify([...own.players].sort()) ||
      JSON.stringify([...(roster.reserve || [])].sort()) !== JSON.stringify([...(own.reserve || [])].sort()))
    reject('Roster, IR o titulares cambiaron. Actualiza el radar.');
  const opponent = matchups.filter(m => m.matchup_id === match.matchup_id && m.roster_id !== own.roster_id);
  const normalize = t => ({LA:'LAR', JAC:'JAX', WSH:'WAS'}[t] || t);
  const key = (home, away) => normalize(home) + '/' + normalize(away);
  const games = sleeperGames.filter(g => g.week === week);
  const header = csv[0];
  const fields = ['season','game_type','week','gameday','gametime','home_team','away_team'];
  const ix = Object.fromEntries(fields.map(k => [k, header.indexOf(k)]));
  if (!games.length || fields.some(k => ix[k] < 0)) reject('Calendario sin cobertura.');
  const dated = csv.slice(1).filter(r => r[ix.season] === String(season) &&
    r[ix.game_type] === 'REG' && r[ix.week] === String(week));
  const teams = {};
  for (const g of games) {
    const pair = dated.filter(r => key(r[ix.home_team], r[ix.away_team]) === key(g.home, g.away));
    if (teams[normalize(g.home)] || teams[normalize(g.away)]) reject('Calendario duplicado.');
    let kickoff = null;
    if (pair.length === 1 && pair[0][ix.gameday] === g.date &&
        /^\d{4}-\d{2}-\d{2}$/.test(g.date) && /^\d{2}:\d{2}$/.test(pair[0][ix.gametime])) {
      const date = g.date + ' ' + pair[0][ix.gametime];
      const instant = Utilities.parseDate(date,'America/New_York','yyyy-MM-dd HH:mm');
      if (Utilities.formatDate(instant,'America/New_York','yyyy-MM-dd HH:mm') === date) kickoff = instant.getTime();
    }
    let lock = 'UNKNOWN';
    if (['complete','in_progress','in_game','live'].includes(g.status) && kickoff !== null && kickoff <= now) lock = 'LOCKED';
    if (g.status === 'pre_game' && kickoff !== null && kickoff > now) lock = 'OPEN';
    const entry = {lock, kickoff, gameStatus:g.status, sourceId:g.game_id};
    teams[normalize(g.home)] = entry;
    teams[normalize(g.away)] = entry;
  }
  return {teams, observedAt: now, points:match.players_points || {},
    ownPoints:match.custom_points ?? match.points ?? null,
    opponentPoints:opponent.length === 1 ? opponent[0].custom_points ?? opponent[0].points ?? null : null,
    scheduleCoverage:games.length === dated.length && dated.every(r => games.some(g =>
      key(g.home,g.away) === key(r[ix.home_team],r[ix.away_team])))};
}

function mbccLateSolve_(rows, keepDefense=false) {
  const slots = ['QB','RB1','RB2','WR1','WR2','TE','WRRB_FLEX','K','DEF'];
  const eligible = ['QB','RB','RB','WR','WR','TE','RB/WR','K','DEF'];
  const allowed = (p,i) => eligible[i].split('/').includes(p.position);
  const current = slots.map(s => rows.find(p => p.slot === s));
  const out = {status:'CONDICIONADO', count:0, current:null, best:null, alternatives:[],
    missing:[], planB:[], authorization:false};
  if (current.some(p => !p) || new Set(rows.map(p => p.id)).size !== rows.length) return out;
  // Keep started and uncertain starter slots intact. A missing clock on one
  // player does not stop legal swaps in unrelated positions.
  const fixed = current.map((p,i) => (keepDefense && p.slot === 'DEF' && !p.absent && p.lock !== 'BYE') || p.evidenceUnresolved || p.lock !== 'OPEN' && p.lock !== 'BYE' ||
    (!p.absent && p.lock === 'OPEN' && (!Number.isFinite(p.reference) || !allowed(p,i))));
  const fixedIds = new Set(current.filter((_,i) => fixed[i]).map(p => p.id));
  const candidates = rows.filter(p => p.lock === 'OPEN' && !p.absent && !p.reserve && !p.evidenceUnresolved &&
    Number.isFinite(p.reference) && !fixedIds.has(p.id));
  out.missing = rows.filter(p => p.evidenceUnresolved || p.lock === 'UNKNOWN' || p.lock === 'OPEN' &&
    !p.absent && !p.reserve && !Number.isFinite(p.reference)).map(p => p.name);
  const selections = new Map();
  const pendingTotal = lineup => {
    const future = lineup.filter(p => p.lock !== 'LOCKED');
    return future.every(p => p.lock === 'OPEN' && !p.absent && !p.evidenceUnresolved && Number.isFinite(p.reference))
      ? future.reduce((n,p) => n+p.reference,0) : null;
  };
  const remaining = lineup => lineup.filter((_,i) => !fixed[i]).reduce((n,p) => n+p.reference,0);
  const compare = (x,y) => y.comparable-x.comparable || y.flexKickoff-x.flexKickoff || y.matches-x.matches;
  const visit = (i,lineup,used) => {
    if (i === slots.length) {
      out.count++;
      const row = {assignment:lineup.map((p,j) => ({slot:slots[j],id:p.id,name:p.name,lock:p.lock})),
        pending:pendingTotal(lineup), comparable:remaining(lineup),
        flexKickoff:lineup[6].kickoff ?? -1, matches:lineup.filter((p,j) => p.id === current[j].id).length};
      const key = lineup.map(p => p.id).sort().join('|');
      const previous = selections.get(key);
      if (!previous || compare(row,previous) < 0) selections.set(key,row);
      return;
    }
    for (const p of fixed[i] ? [current[i]] : candidates)
      if (!used.has(p.id) && (fixed[i] || allowed(p,i))) {
        used.add(p.id);
        visit(i+1,[...lineup,p],used);
        used.delete(p.id);
      }
  };
  visit(0,[],new Set());
  const sorted = Array.from(selections.values()).sort(compare);
  out.best = sorted[0] || null;
  out.alternatives = sorted.slice(1,4);
  out.current = pendingTotal(current);
  out.delta = out.current !== null && out.best?.pending != null ? out.best.pending-out.current : null;
  const locked = current.filter(p => p.lock === 'LOCKED');
  out.lockedPoints = locked.every(p => Number.isFinite(p.actual)) ? locked.reduce((n,p) => n+p.actual,0) : null;
  if (out.best) {
    out.status = out.missing.length || current.some((p,i) => fixed[i] && (p.lock !== 'LOCKED' || !allowed(p,i)))
      ? 'COBERTURA_PARCIAL' : 'ESCENARIO_CONDICIONAL';
    for (const starter of out.best.assignment.filter(p => p.lock === 'OPEN')) {
      const p = rows.find(r => r.id === starter.id);
      if (!p.risk) continue;
      const i = slots.indexOf(starter.slot);
      const backup = candidates.filter(r => !r.risk && r.kickoff >= p.kickoff &&
        !out.best.assignment.some(s => s.id === r.id) && allowed(r,i)).sort((a,b) => b.reference-a.reference)[0];
      out.planB.push({starter:p.name, backup:backup?.name || null, deadline:p.kickoff});
    }
  }
  return out;
}

function mbccLoadLate_(a, radar, view, shadow, config, healthBeforeLive={}) {
  const id = String(config.leagueId || radar.league_id || radar.leagueId || '');
  if (!/^\d+$/.test(id)) throw Error('Configura leagueId en moneyballControlConfig_.');
  if (a.gate === 'RADAR_DESACTUALIZADO' || Date.now()-Date.parse(shadow.generatedAt)>168*3600000)
    throw Error('Actualiza radar y referencias.');
  const base = 'https://api.sleeper.app/v1/league/'+id;
  const urls = [base,base+'/rosters',base+'/matchups/'+a.week,
    'https://api.sleeper.app/schedule/nfl/regular/'+view.season,
    'https://raw.githubusercontent.com/nflverse/nfldata/master/data/games.csv'];
  const response = UrlFetchApp.fetchAll(urls.map(url => ({url,muteHttpExceptions:true,followRedirects:false})));
  const raw = response.map(r => {
    if (r.getResponseCode() !== 200) throw Error('Una fuente de bloqueos no respondió.');
    return r.getContentText('UTF-8');
  });
  const [league,rosters,matchups,games] = raw.slice(0,4).map(JSON.parse);
  if (String(league.league_id) !== id || JSON.stringify(Object.entries(league.scoring_settings).sort()) !==
      JSON.stringify(Object.entries(radar.scoring_settings).sort())) throw Error('Liga o scoring cambiaron.');
  const own = radar.teams.find(r => r.roster_id === config.rosterId);
  const snapshot = mbccLateInputs_(league,rosters,matchups,games,Utilities.parseCsv(raw[4]),
    view.season,a.week,own,Date.now());
  const health = mbcc35HealthSnapshot_(radar,snapshot.observedAt)?.byId || {};
  const rows = a.rows.map(p => {
    const v = view.bySleeper[p.id], frozen = shadow.bySleeper[p.id];
    const kdef = a.specialTeams?.status === 'SHADOW' ? a.specialTeams.byId?.[p.id] : null;
    const team = p.position === 'DEF' ? p.id : health[p.id]?.team || v?.team;
    const normalized = {LA:'LAR',JAC:'JAX',WSH:'WAS'}[team] || team;
    const game = snapshot.teams[normalized];
    const bye = !game && v?.state === 'EXCLUDED_BYE' && snapshot.scheduleCoverage;
    const offense = v?.team === team && ['CONDITIONAL_REFERENCE_ONLY','PREGAME_WINDOW_ENDED_RECHECK_LOCKS'].includes(v.state) &&
      frozen?.decisionAuthorized === false && frozen.position === p.position;
    const reference = offense ? frozen.adaptive :
      kdef?.state === 'CONDITIONAL_REFERENCE_ONLY' && kdef.position === p.position && kdef.decisionAuthorized === false ? kdef.points : null;
    return {...p, lock:game?.lock || (bye ? 'BYE' : 'UNKNOWN'), kickoff:game?.kickoff ?? null,
      reference, actual:snapshot.points[p.id], reserve:p.slot === 'IR', absent:p.medical?.blocked === true,
      evidenceUnresolved:p.medical?.evidenceUnresolved === true,
      risk:Boolean(p.medical?.workloadLimited || !['CLEAR','AVAILABLE'].includes(p.medical?.code))};
  });
  const result = mbccLateDefenseGuard_(rows);
  const change = mbccLiveChange_(rows,healthBeforeLive,result,true);
  const future = rows.filter(p => p.lock === 'OPEN').map(p => p.kickoff);
  return {...result, observedAt:snapshot.observedAt, ownPoints:snapshot.ownPoints, opponentPoints:snapshot.opponentPoints,
    sources:urls, projectionVintage:a.sourceVintage, nextDeadline:future.length ? Math.min(...future) : null,
    locks:rows.filter(p => p.lock !== 'OPEN').map(p => ({name:p.name,slot:p.slot,state:p.lock})),
    scoringReconciled:false, winProbability:null,change,evidenceStatus:a.liveEvidence?.status || 'NOT_CONFIGURED'};
}
function mbccLateDefenseGuard_(rows) {
  const mathematical = mbccLateSolve_(rows);
  const guarded = mbccLateSolve_(rows,true);
  const current = rows.find(row => row.slot === 'DEF');
  const alternative = mathematical.best?.assignment.find(row => row.slot === 'DEF');
  const result = (current?.absent || current?.lock === 'BYE') ? mathematical : guarded;
  if (alternative && current && alternative.id !== current.id && result === guarded) {
    result.defenseReview = {baseline:current.name,candidate:alternative.name,
      reason:'GM-DEF-001: faltan tres partidos DEF conciliados por eventos, evidencia reciente y ventaja ante el escenario adverso.',
      status:'CONDITIONED',recommendationAllowed:false};
  }
  return result;
}
function mbccLiveChange_(rows, before, after, keepDefense=false) {
  const affected = rows.filter(row => before[row.id] && (row.medical?.live || row.evidenceUnresolved));
  if (!affected.length) return null;
  const priorRows = rows.map(row => {
    const medical = before[row.id];
    return medical ? {...row,absent:medical.blocked === true,
      evidenceUnresolved:medical.evidenceUnresolved === true,
      risk:Boolean(medical.workloadLimited || !['CLEAR','AVAILABLE'].includes(medical.code))} : row;
  });
  const earlier = keepDefense ? mbccLateDefenseGuard_(priorRows) : mbccLateSolve_(priorRows);
  const previous = earlier.best?.pending ?? null;
  const updated = after.best?.pending ?? null;
  return {before:earlier.best?.assignment ?? null, after:after.best?.assignment ?? null,
    pendingBefore:previous,pendingAfter:updated,
    pendingDelta:mbccNumber_(previous)&&mbccNumber_(updated)?updated-previous:null,
    referenceAdjustment:null,
    evidence:affected.map(({id, name, medical}) => ({id,name,
      prior:before[id].label,current:medical.label,workloadLimited:medical.workloadLimited === true,
      source:medical.live?.sourceUrl ?? null, acquiredAt:medical.live?.acquiredAt ?? null,
      eventId:medical.live?.id ?? null})),
    reversal:'Revisar reporte oficial posterior, cambio de horario o ajuste del roster.'};
}
function mbccLateHtml_(a) {
  const r = a.lateSwap;
  if (!r) return '';
  const esc = mbccEsc_;
  if (!r.best) return '<section><h3>Late swap</h3><p>'+esc(r.reason || 'Sin combinación verificable con los datos actuales.')+'</p></section>';
  const clock = n => n === null ? 'N/D' : Utilities.formatDate(new Date(n),'America/Monterrey','dd/MM HH:mm');
  const points = mbccFmt_;
  const lineup = x => x.assignment.map(p => esc(p.slot+': '+p.name+(p.lock === 'LOCKED' ? ' (bloqueado)' : p.lock === 'UNKNOWN' ? ' (por verificar)' : ''))).join(' · ');
  return '<section><h3>Late swap · '+esc(r.status)+'</h3><p>Marcador Sleeper: '+points(r.ownPoints)+' a '+points(r.opponentPoints)+
    '. Puntos observados de titulares bloqueados: '+points(r.lockedPoints)+'.</p><p>'+lineup(r.best)+
    '</p><p>Referencias pendientes: '+points(r.best.pending)+' · Actual: '+points(r.current)+' · Diferencia: '+points(r.delta)+
    ' · Siguiente kickoff del roster: '+esc(clock(r.nextDeadline))+' MTY.</p>'+
    (r.defenseReview ? '<p>DEF actual: '+esc(r.defenseReview.baseline)+' · alternativa condicionada: '+
      esc(r.defenseReview.candidate)+'. '+esc(r.defenseReview.reason)+'</p>' : '')+
    (r.missing.length ? '<p>Por verificar: '+esc(r.missing.join(', '))+'.</p>' : '')+
    r.planB.map(p => '<p>'+esc(p.starter)+': '+esc(p.backup || 'sin suplente equivalente que conserve el horario')+'</p>').join('')+
    a.rows.filter(p => p.medical?.live).map(p => {
      const m = p.medical.live;
      return '<p>'+esc(p.name)+' · '+esc(m.kind+' '+m.value)+' · '+esc(m.eventDate)+' · <a href="'+
        esc(m.sourceUrl)+'" target="_blank" rel="noopener noreferrer">Reporte oficial</a></p>';
    }).join('')+
    (r.change ? '<details><summary>Impacto de reportes oficiales en la alineación</summary>'+
      '<p>Antes: '+(r.change.before?lineup({assignment:r.change.before}):'Sin combinación')+'</p>'+
      '<p>Puntos pendientes antes '+points(r.change.pendingBefore)+' y después '+points(r.change.pendingAfter)+
      ' · Variación '+points(r.change.pendingDelta)+'</p>'+
      r.change.evidence.map(e => '<p>'+esc(e.name)+' · '+esc(e.prior)+' → '+esc(e.current)+
        (e.acquiredAt?' · '+esc(e.acquiredAt):'')+'</p>').join('')+
      '<p>'+esc(r.change.reversal)+'</p></details>' : '')+
    '<details><summary>Alternativas y fuentes</summary>'+r.alternatives.map(x => '<p>'+lineup(x)+'</p>').join('')+
    '<p>Captura '+esc(clock(r.observedAt))+' MTY. Referencia '+esc(r.projectionVintage)+
    '. Evidencia médica: '+esc(r.evidenceStatus || 'N/D')+'. Verifica nuevos inactivos, cambios al calendario y períodos de bloqueo antes de mover.</p>'+
    r.sources.map(url => '<a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">'+esc(url)+'</a><br>').join('')+
    '</details></section>';
}

function mbccReadLive_(config, season, week, now) {
  if (!config.liveEvidenceFileId) return {status:'NOT_CONFIGURED',events:[]};
  const f = DriveApp.getFileById(config.liveEvidenceFileId);
  if (String(f.getSharingAccess()) !== 'PRIVATE' || f.getEditors().length || f.getViewers().length)
    throw Error('El archivo de evidencia debe ser privado.');
  const {payload,sha256} = JSON.parse(f.getBlob().getDataAsString('UTF-8'));
  return mbccVerifyLive_(payload,sha256,season,week,now);
}
function mbccVerifyLive_(payload, sha256, season, week, now) {
  if (typeof payload !== 'string' || mbccHash_(Utilities.newBlob(payload).getBytes()) !== sha256)
    throw Error('Hash de evidencia no coincide.');
  const ledger = JSON.parse(payload);
  const generated = Date.parse(ledger.generatedAt);
  if (ledger.schemaVersion !== 1 || ledger.authorization !== false || ledger.projectionAdjustment !== null ||
      ledger.season !== season || ledger.week !== week || !Number.isFinite(generated) ||
      generated > now || now-generated > 72*3600000 || !Array.isArray(ledger.events))
    throw Error('Evidencia desactualizada o incompatible.');
  const events = ledger.events.filter(e => e.quality === 'OFFICIAL' && e.season === season && e.week === week &&
    /^https:\/\/[a-z0-9.-]+\//i.test(e.sourceUrl) && /^[a-f0-9]{64}$/.test(e.sourceHash) &&
    Date.parse(e.publishedAt) <= Date.parse(e.acquiredAt) && Date.parse(e.acquiredAt) <= generated &&
    Date.parse(e.expiresAt) > now);
  return {status:ledger.failures?.length ? 'PARTIAL' : 'CURRENT',events,
    availability:ledger.availability || {}, observedAt:ledger.generatedAt};
}
function mbccApplyLive_(medical, id, evidence, now) {
  const rows = evidence.events.filter(e => e.playerId === id && Date.parse(e.expiresAt) > now);
  const state = evidence.availability?.[id];
  if (!rows.length && state?.status !== 'CONFLICT') return medical;
  if (state?.status === 'CONFLICT')
    return {...medical, code:medical.blocked ? medical.code : 'UNKNOWN',
      label:'Reportes contradictorios · '+medical.label, workloadLimited:true,evidenceUnresolved:true};
  const decisive = rows.find(e => e.id === state?.driverId);
  const workload = rows.find(e => e.kind === 'PARTICIPATION_LIMIT' || e.kind === 'PRACTICE' && ['LP','DNP'].includes(e.value));
  const live = decisive || workload || rows.find(e => e.kind === 'PRACTICE') || rows[0];
  const payload = {...medical,live,workloadLimited:Boolean(workload)};
  if (decisive && state.status === 'UNAVAILABLE')
    return {...payload,code:'ABSENT',blocked:true,label:decisive.value+' · parte oficial'};
  if (decisive && state.status === 'UNCERTAIN' && !medical.blocked)
    return {...payload,code:decisive.value === 'DOUBTFUL' ? 'D' : 'Q',label:decisive.value+' · parte oficial'};
  if (decisive && state.status === 'ACTIVE' && !medical.blocked)
    return {...payload,code:'AVAILABLE',label:'Activo · volumen por confirmar'};
  return payload;
}

function probarInteligenciaEnVivo() {
  const a = mbccLoad_();
  const r = a.lateSwap;
  console.log('MB LIVE | S'+a.week+' | '+(a.liveEvidence?.status || 'UNVERIFIED')+
    ' | '+(r?.status || 'BLOQUEADO')+' | '+(r?.count || 0)+' asignaciones');
}

/** Optional owner-only transport for alerts from existing automation jobs. */
function mbccVerifyAutomationNotice_(file, season, week, now) {
  const match = /^_MBCC_NOTICE_([a-f0-9]{64})\.json$/.exec(file.getName());
  if (!match || file.getSize() > 32768 || file.getSharingAccess() !== DriveApp.Access.PRIVATE ||
      file.getEditors().length || file.getViewers().length) throw Error('Recibo privado de automatización inválido.');
  const {payload,sha256} = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
  if (typeof payload !== 'string' || sha256 !== match[1] ||
      mbccHash_(Utilities.newBlob(payload).getBytes()) !== sha256) throw Error('Hash de recibo inválido.');
  const record = JSON.parse(payload);
  if (record.schemaVersion !== 1 || record.channel !== 'AUTOMATION_REVIEW' ||
      record.review_only !== true || !['RADAR_MONEYBALL','MONEYBALL_PREKICKOFF'].includes(record.producer) ||
      !Array.isArray(record.claims) || !record.claims.length || record.claims.length > 20)
    throw Error('Formato de automatización incompatible.');
  if (record.season !== season || record.week !== week) return [];
  const dateWithZone = value => typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
  const created = dateWithZone(record.created_at);
  if (!Number.isFinite(created) || created > now) throw Error('Fecha de aviso inválida.');
  if (now-created > 86400000) return [];
  return record.claims.map(claim => {
    const {kind,player_id,summary,source_url,event_at,published_at,observed_at} = claim;
    const [event,published,observed] = [event_at,published_at,observed_at].map(dateWithZone);
    if (!['HEALTH','LINEUP','WAIVERS','CALENDAR','ROLE'].includes(kind) ||
        typeof player_id !== 'string' || !/^[A-Z0-9]{1,12}$/.test(player_id) ||
        typeof summary !== 'string' || !summary.trim() || summary.length > 320 ||
        typeof source_url !== 'string' || !/^https:\/\/[a-z0-9.-]+(?:\/[^\s?#]*)?$/i.test(source_url) ||
        ![event,published,observed].every(Number.isFinite) ||
        !(event <= published && published <= observed && observed <= created))
      throw Error('Evidencia del aviso inválida.');
    return {kind,player_id,summary,source_url,event_at,published_at,observed_at,
            producer:record.producer,status:'REVIEW_ONLY'};
  });
}

function mbccReadAutomationNotices_(config, season, week, now) {
  if (!config.automationInboxFolderId) return {status:'NOT_CONFIGURED',notices:[]};
  const folder = DriveApp.getFolderById(config.automationInboxFolderId);
  if (folder.getSharingAccess() !== DriveApp.Access.PRIVATE ||
      folder.getEditors().length || folder.getViewers().length)
    throw Error('La bandeja de automatización debe ser privada.');
  const files = folder.getFiles();
  const notices = new Map();
  let count = 0, rejected = 0;
  while (files.hasNext()) {
    if (++count > 50) return {status:'CAPACITY_REVIEW',notices:[],rejected};
    const file = files.next();
    if (!file.getName().startsWith('_MBCC_NOTICE_')) continue;
    try {
      for (const claim of mbccVerifyAutomationNotice_(file,season,week,now)) {
        // Repeated publications of the same event do not multiply its weight.
        const key = [claim.kind,claim.player_id,Date.parse(claim.event_at),claim.summary.toLowerCase()].join('|');
        const previous = notices.get(key);
        if (!previous || Date.parse(claim.observed_at) > Date.parse(previous.observed_at))
          notices.set(key,claim);
      }
    } catch(e) { rejected++; }
  }
  return {status:rejected?'PARTIAL':'CURRENT',rejected,notices:Array.from(notices.values())
    .sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at)).slice(0,20)};
}

function mbccAutomationHtml_(inbox) {
  if (!inbox || inbox.status === 'NOT_CONFIGURED') return '';
  const esc = mbccEsc_;
  return '<details><summary>Avisos de automatización para revisar</summary><p>Estado '+esc(inbox.status)+
    ' · '+inbox.notices.length+' avisos</p>'+inbox.notices.map(n=>
    '<p>'+esc(n.summary)+' · '+esc(n.observed_at)+' · <a href="'+esc(n.source_url)+
    '" target="_blank" rel="noopener noreferrer">Fuente declarada</a></p>').join('')+'</details>';
}

function probarBandejaAutomatizaciones() {
  mbccOwner_();
  const config = mbccConfig_();
  const radar = JSON.parse(DriveApp.getFileById(config.radarFileId).getBlob().getDataAsString('UTF-8'));
  const season = Number(radar.season || mbccFetch_('learning/decision_view.json').data.season);
  const result = mbccReadAutomationNotices_(config,season,radar.week,Date.now());
  console.log('MB NOTICE INBOX | S'+radar.week+' | '+result.status+' | '+result.notices.length+' | REVIEW_ONLY');
}
