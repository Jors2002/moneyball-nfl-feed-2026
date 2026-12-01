/**
 * MONEYBALL CONTROL CENTER 1.0 — private read-only Apps Script web app.
 * Install in a NEW standalone Apps Script project. Deploy MYSELF only.
 * Define moneyballControlConfig_ in a private project file (never GitHub).
 * No Sleeper writes, triggers, API keys, or private data published.
 */
const MBCC_VERSION = '1.2.0';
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
  const reserve=new Set(own.reserve||[]);
  const rows=own.players.map(function(id){
    const p=view.bySleeper[id], slot=own.starters.indexOf(id), fallback=(c.labels||{})[id];
    const state=reserve.has(id)?'IR':p?p.state:'SIN_MODELO';
    const allowed=gate.state==='REFERENCIAS_CONDICIONALES' && state==='CONDITIONAL_REFERENCE_ONLY' &&
      p && p.decisionAuthorized===false && mbccNumber_(p.adaptiveReference) && mbccNumber_(p.incumbentReference);
    return {id:id,name:p&&p.name||fallback||(/^[A-Z]{2,3}$/.test(id)?id+' DEF':'Jugador '+id),
      position:p&&p.position||(/^[A-Z]{2,3}$/.test(id)?'DEF':slot===7?'K':'N/D'),
      slot:slot>=0?MBCC_SLOTS[slot]:reserve.has(id)?'IR':'BANCA',state:state,
      base:allowed?p.incumbentReference:null,adaptive:allowed?p.adaptiveReference:null,
      interval:allowed&&Array.isArray(p.adaptiveInterval80)&&p.adaptiveInterval80.length===2&&p.adaptiveInterval80.every(mbccNumber_)?p.adaptiveInterval80:null,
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
    sourceVintage:view.referenceVintage};
}
function mbccLoad_() {
  mbccOwner_();
  const c=mbccConfig_();
  const radar=JSON.parse(DriveApp.getFileById(c.radarFileId).getBlob().getDataAsString('UTF-8'));
  const v=mbccFetch_('learning/decision_view.json'), s=mbccFetch_('learning/latest_forecast.json'),
    r=mbccFetch_('_MONEYBALL8_PUBLICATION.json');
  return mbccBuild_(radar,v.data,s.data,r.data,{shadow:s.hash,receipt:r.hash},c,Date.now());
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
  const tr=a.rows.map(p=>'<tr><td><span class="slot">'+esc(p.slot)+'</span></td><td><strong>'+esc(p.name)+'</strong><small>'+esc(p.position)+'</small></td><td>'+fmt(p.base)+'</td><td class="number">'+fmt(p.adaptive)+'</td><td>'+ (p.interval?p.interval.map(fmt).join(' a '):'N/D')+'</td><td>'+fmt(p.last)+'</td><td>'+esc(state[p.state]||p.state)+'</td></tr>').join('');
  const options=a.rows.filter(p=>mbccNumber_(p.adaptive)&&['RB','WR'].includes(p.position)).map(p=>'<option value="'+esc(p.adaptive)+'" data-name="'+esc(p.name)+'">'+esc(p.name)+'</option>').join('');
  const cards=metrics.map(m=>'<div class="metric"><small>'+esc(m[0])+'</small><b>'+esc(m[1])+'</b></div>').join('');
  return '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+
    '*{box-sizing:border-box}body{margin:0;background:#0b1220;color:#e5edf7;font:14px system-ui,sans-serif}main{max-width:1220px;margin:auto;padding:28px}header{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}h1{letter-spacing:-1px;margin:0;font-size:30px}h2{font-size:19px;margin:0 0 12px}small{display:block;color:#9daec5;font-size:11px;margin-top:4px}.tag{color:#76e0b6;font-weight:700;font-size:12px;letter-spacing:2px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:12px;margin:24px 0}.metric,section{background:#131e2f;border:1px solid #293a50;border-radius:14px;padding:16px}.metric b{display:block;font-size:27px;margin-top:9px}.alert{border-left:3px solid #e6af57;padding:12px 16px;background:#201e20;border-radius:8px;margin:16px 0;color:#f4ddb6}section{margin:16px 0}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap}th,td{text-align:left;padding:13px 11px;border-bottom:1px solid #293a50}th{font-size:11px;color:#9daec5;text-transform:uppercase}.slot{font-size:11px;font-weight:bold;color:#b5c4d7}.number{color:#79dfb7;font-weight:700}button,select{font:inherit;background:#1d2e42;color:#f2f6fb;border:1px solid #3a526f;border-radius:7px;padding:10px}button{cursor:pointer}a{color:#79dfb7}.compare{display:flex;align-items:center;gap:12px;flex-wrap:wrap}footer{color:#9daec5;font-size:12px;padding:14px 0}p{line-height:1.6;margin:8px 0}@media(max-width:600px){main{padding:16px}h1{font-size:25px}}</style></head><body><main>'+
    '<header><div><div class="tag">FOOTBALL INTELLIGENCE</div><h1>MONEYBALL OMEGA</h1><p>Control Center · v'+esc(a.version)+'</p></div><button id="reload">Actualizar</button></header>'+
    '<div class="grid">'+cards+'</div><div class="alert"><b>'+esc(a.gate)+'</b><p>Radar: '+date(a.observedAt)+' MTY · Modelo: '+date(a.generatedAt)+' MTY. No hay autorización de alineación. Lesiones e inactivos requieren revisión independiente. Scoring estadístico no equivale al scoring BRR completo.</p></div>'+
    '<section><h2>Roster y alineación actual</h2><div class="scroll"><table><thead><tr><th>Slot</th><th>Jugador</th><th>Base</th><th>Adaptativo</th><th>Intervalo 80%</th><th>S'+esc(a.previousWeek)+' real</th><th>Control</th></tr></thead><tbody>'+tr+'</tbody></table></div></section>'+
    '<section><h2>Comparador de sensibilidad RB / WR</h2><p>Contrasta referencias disponibles. No es optimización legal ni pronóstico médico.</p><div class="compare"><select id="p1">'+options+'</select><select id="p2">'+options+'</select><label>Reducción A <input id="risk" type="range" min="0" max="50" value="0"> <span id="pct">0%</span></label></div><p id="delta" aria-live="polite"></p></section>'+
    mbccOptimizerHtml_(a)+
    mbccCommitteeHtml_()+
    '<section><h2>Integridad y aprendizaje</h2><p>'+esc(a.scoringKeys)+' reglas de scoring · Recibo '+esc(a.receiptStatus)+' · '+esc(a.decisions)+' decisiones registradas en radar.</p><p><a target="_blank" rel="noopener noreferrer" href="https://github.com/Jors2002/moneyball-nfl-feed-2026/blob/main/data/learning/latest_report.json">Informe histórico y prospectivo del motor</a> · <a target="_blank" rel="noopener noreferrer" href="https://github.com/Jors2002/moneyball-nfl-feed-2026/blob/main/data/learning/decision_view.json">Vista de referencia validada</a></p><p>Comité IA: intercambio manual y archivo privado; no API conectada. K/DEF y disponibilidad: no modelados aquí.</p></section>'+
    '<footer>Solo lectura · Sin movimientos en Sleeper · Vintage '+esc(a.sourceVintage)+'</footer></main><script>'+
    'const A=document.getElementById("p1"),B=document.getElementById("p2"),R=document.getElementById("risk");if(B.options.length>1)B.selectedIndex=1;function calc(){document.getElementById("pct").textContent=R.value+"%";const out=document.getElementById("delta");if(!A.value||!B.value){out.textContent="Sin dos referencias utilizables.";return}const x=Number(A.value)*(1-Number(R.value)/100),y=Number(B.value);out.textContent="A: "+x.toFixed(2)+" · B: "+y.toFixed(2)+" · Diferencia A−B: "+(x-y).toFixed(2)+" puntos";}for(const el of [A,B,R])el.addEventListener("input",calc);calc();document.getElementById("reload").addEventListener("click",()=>location.reload());</script></body></html>';
}
function doGet() {
  try {return HtmlService.createHtmlOutput(mbccHtml_(mbccLoad_())).setTitle('Moneyball Omega | Control Center').addMetaTag('viewport','width=device-width, initial-scale=1');}
  catch(e){return HtmlService.createHtmlOutput('<h1>Moneyball · Control de seguridad</h1><p>'+mbccEsc_(e.message)+'</p><p>No se muestran datos ni se autoriza ninguna decisión. Verifica cuenta y fuentes.</p>').setTitle('Moneyball | Revisión requerida');}
}

/** Conditional offensive optimizer. K and DEF stay fixed; never authorize a lineup. */
function mbccOptimizer_(a, risk, excluded) {
  risk=risk||{};excluded=excluded||[];
  const out={status:'CONDICIONADO',authorization:false,count:0,missing:[],excluded:[],fixed:[],current:null,central:null,robust:null,top:[],reason:''};
  const num=x=>typeof x==='number'&&Number.isFinite(x);
  if(a.gate!=='REFERENCIAS_CONDICIONALES'){out.status='BLOQUEADO';out.reason='Fuentes desactualizadas o ventana pregame cerrada.';return out;}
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
    if(omit.has(p.id)){out.excluded.push({name:p.name,reason:'Exclusión hipotética manual'});continue;}
    if(['K','DEF'].includes(p.position)){continue;}
    if(!['QB','RB','WR','TE'].includes(p.position)||p.state!=='CONDITIONAL_REFERENCE_ONLY'||!num(p.base)||!num(p.adaptive)){
      out.missing.push(p.name);continue;
    }
    pool.push(p);
  }
  for(const slot of ['K','DEF']){
    const p=a.rows.find(x=>x.slot===slot);
    if(!p||p.position!==slot||p.state==='EXCLUDED_BYE'||p.state==='IR'||omit.has(p.id)){out.missing.push(slot+' fijo no verificable');continue;}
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
  const rows=a.rows.map(p=>({id:p.id,name:p.name,position:p.position,slot:p.slot,state:p.state,base:p.base,adaptive:p.adaptive}));
  const payload=JSON.stringify({week:a.week,gate:a.gate,observedAt:a.observedAt,generatedAt:a.generatedAt,rows:rows,sourceVintage:a.sourceVintage}).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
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
  return '<section id="committee"><h2>AI Committee · Fase 3</h2><p>Auditoría ciega: no comparte nuestros titulares ni proyecciones. Tú eliges el proveedor y copias el paquete. Los nombres pueden revelar el roster; no se transmite nada desde la app. Los informes se archivan en tu Drive privado como evidencia NO VERIFICADA.</p><p><button id="ccPrepare">Generar auditoría ciega</button> <button id="ccHistory">Ver historial</button></p><textarea id="ccPrompt" readonly rows="8" style="width:100%;background:#0b1220;color:#e5edf7" placeholder="Paquete para copiar manualmente"></textarea><p>Pega aquí la respuesta JSON del auditor.</p><textarea id="ccAnswer" rows="9" style="width:100%;background:#0b1220;color:#e5edf7" placeholder="JSON de Claude u otro auditor"></textarea><p><button id="ccSave" disabled>Guardar auditoría privada</button></p><p id="ccStatus" aria-live="polite"></p><div id="ccList"></div><textarea id="ccRead" readonly rows="8" style="width:100%;background:#0b1220;color:#e5edf7" placeholder="Informe archivado"></textarea></section>'+
  '<script>(function(){const $=id=>document.getElementById(id);let packet=null;const status=t=>$("ccStatus").textContent=t;const fail=e=>{status("Error: "+(e.message||String(e)));$("ccPrepare").disabled=false;$("ccSave").disabled=!packet;$("ccHistory").disabled=false;};$("ccPrepare").onclick=()=>{packet=null;$("ccSave").disabled=true;$("ccPrepare").disabled=true;$("ccPrompt").value="";status("Consultando Moneyball...");google.script.run.withFailureHandler(fail).withSuccessHandler(r=>{packet=r.packetId;$("ccPrompt").value=r.prompt;$("ccSave").disabled=false;$("ccPrepare").disabled=false;status("Paquete S"+r.week+" listo. No se ha enviado.");}).prepararAuditoriaControlCenter();};$("ccSave").onclick=()=>{if(!packet)return;$("ccSave").disabled=true;status("Archivando...");google.script.run.withFailureHandler(fail).withSuccessHandler(r=>{$("ccSave").disabled=false;status(r.status+" | "+(r.duplicate?"Ya existía":"Guardada")+" | "+r.auditId.slice(0,12));}).guardarAuditoriaControlCenter($("ccAnswer").value,packet);};$("ccHistory").onclick=()=>{$("ccHistory").disabled=true;status("Leyendo historial...");google.script.run.withFailureHandler(fail).withSuccessHandler(rows=>{$("ccHistory").disabled=false;const list=$("ccList");list.replaceChildren();for(const r of rows){const b=document.createElement("button");b.textContent="S"+r.week+" | "+r.analyst+" | "+r.savedAt.slice(0,10);b.onclick=()=>google.script.run.withFailureHandler(fail).withSuccessHandler(t=>{$("ccRead").value=t;status("Informe externo no verificado.");}).leerAuditoriaControlCenter(r.auditId);const p=document.createElement("p");p.append(b);list.append(p);}status(rows.length+" auditorías recientes.");}).listarAuditoriasControlCenter();};})();</script>';
}
function probarComiteControlCenter(){
  const a=mbccLoad_(),c=mbccAuditContext_(a),p=mbccAuditPrompt_(c);
  mbccAssert_(p.includes(c.packetId)&&!p.includes(a.sourceVintage),'Contrato de paquete inválido.');
  console.log('MBCC COMMITTEE OK | S'+a.week+' | '+c.candidates.length+' candidatos | auditoría ciega | sin envío ni escritura');
}
