/**
 * MONEYBALL CONTROL CENTER 1.0 — private read-only Apps Script web app.
 * Install in a NEW standalone Apps Script project. Deploy MYSELF only.
 * Define moneyballControlConfig_ in a private project file (never GitHub).
 * No Sleeper writes, triggers, API keys, or private data published.
 */
const MBCC_VERSION = '1.1.0';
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
    '<section><h2>Integridad y aprendizaje</h2><p>'+esc(a.scoringKeys)+' reglas de scoring · Recibo '+esc(a.receiptStatus)+' · '+esc(a.decisions)+' decisiones registradas en radar.</p><p><a target="_blank" rel="noopener noreferrer" href="https://github.com/Jors2002/moneyball-nfl-feed-2026/blob/main/data/learning/latest_report.json">Informe histórico y prospectivo del motor</a> · <a target="_blank" rel="noopener noreferrer" href="https://github.com/Jors2002/moneyball-nfl-feed-2026/blob/main/data/learning/decision_view.json">Vista de referencia validada</a></p><p>Comité IA: no conectado. K/DEF y disponibilidad: no modelados aquí.</p></section>'+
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
  return '<section id="optimizer"><h2>Lineup Optimizer · Fase 2</h2><p>Enumera combinaciones ofensivas de siete posiciones. K y DEF se muestran fijos, no se comparan ni se cuentan como cero. Ajusta riesgos hipotéticos; no ejecuta cambios.</p><details><summary>Escenarios de reducción y exclusión hipotética</summary><div class="scroll"><table><thead><tr><th>Jugador</th><th>Reducción de producción</th><th>Excluir</th></tr></thead><tbody>'+controls+'</tbody></table></div></details><p><button id="mbccRun">Calcular escenarios</button> <button id="mbccReset">Restablecer</button></p><div id="mbccResult" aria-live="polite"></div><h2 style="margin-top:22px">Comité IA · paquete de auditoría manual</h2><p>Genera evidencia sin revelar nuestra recomendación, récord, identidad de liga ni ID de Drive. Los nombres de los candidatos pueden revelar nuestro roster; decide tú si deseas compartirlos. No se envía nada a Claude ni a otro proveedor.</p><button id="mbccPacket">Preparar paquete</button><textarea id="mbccPacketText" readonly rows="9" style="display:block;width:100%;margin-top:10px;background:#0b1220;color:#e5edf7;border:1px solid #3a526f;border-radius:7px;padding:10px" placeholder="Paquete privado listo para copiar manualmente"></textarea></section>'+
    '<script type="application/json" id="mbccData">'+payload+'</script><script>(function(){const A=JSON.parse(document.getElementById("mbccData").textContent);const solve='+mbccOptimizer_.toString()+';'+
    'const riskInputs=Array.from(document.querySelectorAll("[data-risk]")),omitInputs=Array.from(document.querySelectorAll("[data-omit]"));const root=document.getElementById("mbccResult");function el(tag,t){const x=document.createElement(tag);x.textContent=t;return x;}function points(x){return typeof x==="number"?x.toFixed(2):"N/D";}function totals(x){return x?"Base "+points(x.base)+" | Adaptativo "+points(x.adaptive)+" | Estrés "+points(x.stress):"N/D";}function render(){const risk=Object.fromEntries(riskInputs.map(x=>[x.dataset.risk,x.value.trim()===''?NaN:Number(x.value)])),omit=omitInputs.filter(x=>x.checked).map(x=>x.dataset.omit);const R=solve(A,risk,omit);root.replaceChildren();root.append(el("h3",R.status+" · "+R.count+" combinaciones ofensivas"),el("p",R.reason));if(R.missing.length)root.append(el("p","Sin referencia: "+R.missing.join(", ")));if(R.excluded.length)root.append(el("p","Excluidos: "+R.excluded.map(x=>x.name+" ("+x.reason+")").join(", ")));if(R.fixed.length)root.append(el("p","Fijos sin estimar: "+R.fixed.map(x=>x.name).join(", ")));if(!R.central)return;root.append(el("p","Alineación actual: "+totals(R.current)));for(const [label,v] of [["Mayor referencia adaptativa",R.central],["Menor arrepentimiento máximo",R.robust]]){root.append(el("h3",label),el("p",v.assignment.map(x=>x.slot+": "+x.name).join(" · ")),el("p",totals(v.totals)+" | Regret máximo "+points(v.regret)));}root.append(el("p","Diferencia adaptativa vs actual: "+points(R.centralDelta)+" puntos."));const table=document.createElement("table"),head=document.createElement("tr");for(const t of ["Top 5 ofensivas","Base","Adaptativo","Estrés","Regret"])head.append(el("th",t));table.append(head);for(const v of R.top){const tr=document.createElement("tr");for(const t of [v.assignment.map(x=>x.name).join(", "),points(v.totals.base),points(v.totals.adaptive),points(v.totals.stress),points(v.regret)])tr.append(el("td",t));table.append(tr);}const wrap=document.createElement("div");wrap.className="scroll";wrap.append(table);root.append(wrap);}document.getElementById("mbccRun").onclick=render;document.getElementById("mbccReset").onclick=()=>{riskInputs.forEach(x=>x.value=0);omitInputs.forEach(x=>x.checked=false);render();};document.getElementById("mbccPacket").onclick=()=>{const rows=A.rows.filter(p=>["QB","RB","WR","TE"].includes(p.position)).map(p=>({name:p.name,position:p.position,state:p.state,base:p.base,adaptive:p.adaptive})).sort((a,b)=>a.name.localeCompare(b.name));document.getElementById("mbccPacketText").value="AUDITORIA INDEPENDIENTE MONEYBALL. Semana "+A.week+". Fuentes: "+A.generatedAt+"; estado "+A.gate+". Investiga noticias oficiales, lesiones, rol, utilización, eficiencia, matchup y calendario. Analiza todos los candidatos, explica contraargumentos y evidencia fechada. 7 slots ofensivos QB/2RB/2WR/TE/FLEX RB-WR. No asumas disponibilidad ni scoring BRR completo; K/DEF fuera. No inventes probabilidades. Devuelve tesis, alternativas, gatillos y plazos. No se proporcionan titulares actuales ni recomendación del GM. Datos de referencia: "+JSON.stringify(rows,null,2);};render();})();</script>';
}
function probarOptimizadorControlCenter(){
  const a=mbccLoad_(), r=mbccOptimizer_(a,{},[]);
  console.log('MBCC OPTIMIZER | S'+a.week+' | '+r.status+' | '+r.count+' combinaciones ofensivas | K/DEF fijos sin estimar | sin movimientos');
}
