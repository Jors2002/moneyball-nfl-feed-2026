/**
 * MONEYBALL CONTROL CENTER 1.0 — private read-only Apps Script web app.
 * Install in a NEW standalone Apps Script project. Deploy MYSELF only.
 * Define moneyballControlConfig_ in a private project file (never GitHub).
 * No Sleeper writes, triggers, API keys, or private data published.
 */
const MBCC_VERSION = '1.0.0';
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
    '<section><h2>Integridad y aprendizaje</h2><p>'+esc(a.scoringKeys)+' reglas de scoring · Recibo '+esc(a.receiptStatus)+' · '+esc(a.decisions)+' decisiones registradas en radar.</p><p><a target="_blank" rel="noopener noreferrer" href="https://github.com/Jors2002/moneyball-nfl-feed-2026/blob/main/data/learning/latest_report.json">Informe histórico y prospectivo del motor</a> · <a target="_blank" rel="noopener noreferrer" href="https://github.com/Jors2002/moneyball-nfl-feed-2026/blob/main/data/learning/decision_view.json">Vista de referencia validada</a></p><p>Comité IA: no conectado. K/DEF y disponibilidad: no modelados aquí.</p></section>'+
    '<footer>Solo lectura · Sin movimientos en Sleeper · Vintage '+esc(a.sourceVintage)+'</footer></main><script>'+
    'const A=document.getElementById("p1"),B=document.getElementById("p2"),R=document.getElementById("risk");if(B.options.length>1)B.selectedIndex=1;function calc(){document.getElementById("pct").textContent=R.value+"%";const out=document.getElementById("delta");if(!A.value||!B.value){out.textContent="Sin dos referencias utilizables.";return}const x=Number(A.value)*(1-Number(R.value)/100),y=Number(B.value);out.textContent="A: "+x.toFixed(2)+" · B: "+y.toFixed(2)+" · Diferencia A−B: "+(x-y).toFixed(2)+" puntos";}for(const el of [A,B,R])el.addEventListener("input",calc);calc();document.getElementById("reload").addEventListener("click",()=>location.reload());</script></body></html>';
}
function doGet() {
  try {return HtmlService.createHtmlOutput(mbccHtml_(mbccLoad_())).setTitle('Moneyball Omega | Control Center').addMetaTag('viewport','width=device-width, initial-scale=1');}
  catch(e){return HtmlService.createHtmlOutput('<h1>Moneyball · Control de seguridad</h1><p>'+mbccEsc_(e.message)+'</p><p>No se muestran datos ni se autoriza ninguna decisión. Verifica cuenta y fuentes.</p>').setTitle('Moneyball | Revisión requerida');}
}
