/** Shared private health snapshot for Fantasy Sleeper Automático.
 * Reuse the existing daily catalog. No new API calls, triggers or Sleeper writes.
 * Install alongside existing Code.gs; call from daily sync and hourly radar.
 */
const MBH_FILE='_MONEYBALL_HEALTH_LATEST.json';
function mbhText_(v){return typeof v==='string'?v.trim().slice(0,160):null;}
function mbhBuild_(players,rosters,week,at,previous){
 const ids=[...new Set(rosters.flatMap(r=>[...(r.players||[]),...(r.reserve||[]),...(r.taxi||[])].map(String)))].sort(),byId={};
 const now=Date.parse(at),prior=previous?.byId||{};
 for(const id of ids){
  const p=players[id];if(!p||String(p.player_id)!==id||!['QB','RB','WR','TE','K'].includes(p.position))continue;
  const has=Object.prototype.hasOwnProperty.call(p,'injury_status')&&(p.injury_status===null||typeof p.injury_status==='string');
  const raw=has?mbhText_(p.injury_status):null,normalized=(raw||'').toLowerCase();
  const risk=has&&normalized&&!['healthy','active','none'].includes(normalized);
  const old=prior[id],oldAt=Date.parse(old?.lastRiskAt||'');
  const carry=Number.isFinite(oldAt)&&oldAt<=now&&now-oldAt<=7*86400000;
  byId[id]={designationPresent:has,designation:raw,active:typeof p.active==='boolean'?p.active:null,
   rosterStatus:mbhText_(p.status),team:mbhText_(p.team),practice:mbhText_(p.practice_participation),
   lastRiskAt:risk?at:carry?old.lastRiskAt:null,lastRisk:risk?raw:carry?old.lastRisk:null};
 }
 return {schemaVersion:1,source:'SLEEPER_DAILY_CATALOG',week,observedAt:at,byId,authorization:false};
}
function mbhRead_(folder){
 const it=folder.getFilesByName(MBH_FILE);if(!it.hasNext())return null;
 const f=it.next();if(it.hasNext()||String(f.getSharingAccess())!=='PRIVATE'||f.getEditors().length||f.getViewers().length)throw Error('Salud: archivo duplicado o no privado.');
 const r=JSON.parse(f.getBlob().getDataAsString('UTF-8')),{hash,...body}=r;
 if(hash!==mb9pHashText_(JSON.stringify(body))||r.schemaVersion!==1||r.authorization!==false||r.source!=='SLEEPER_DAILY_CATALOG')throw Error('Salud: integridad no verificada.');
 return {file:f,record:r};
}
function mbhPublish_(folder,players,rosters,week){
 try{
  if(String(folder.getSharingAccess())!=='PRIVATE'||folder.getEditors().length||folder.getViewers().length)throw Error('Salud: destino no privado.');
  const old=mbhRead_(folder),body=mbhBuild_(players,rosters,week,new Date().toISOString(),old?.record);
  if(!Object.keys(body.byId).length)throw Error('Salud: catálogo sin correspondencias.');
  const record={...body,hash:mb9pHashText_(JSON.stringify(body))},raw=JSON.stringify(record);
  const f=old?.file||folder.createFile(MBH_FILE,raw,'application/json');if(old)f.setContent(raw);
  if(mbhRead_(folder)?.record.hash!==record.hash)throw Error('Salud: escritura no conciliada.');
  Logger.log('MB HEALTH OK | S'+week+' | '+Object.keys(body.byId).length+' registros Sleeper | sin movimientos');
 }catch(e){Logger.log('MB HEALTH NO VERIFICADO | '+e.message);}
}
function mbhAttach_(data,folder){
 try{
  const r=mbhRead_(folder)?.record,t=Date.parse(r?.observedAt||''),now=Date.parse(data.observedAt);
  if(!r||r.week!==data.week||!Number.isFinite(t)||t>now||now-t>26*3600000){data.injuryStatus='HEALTH_PENDING_OR_STALE';return data;}
  data.healthSnapshot=r;data.injuryStatus='SLEEPER_DAILY_SNAPSHOT';return data;
 }catch(e){data.injuryStatus='HEALTH_UNVERIFIED';return data;}
}
