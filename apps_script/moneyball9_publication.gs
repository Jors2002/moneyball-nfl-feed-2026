// Public NFL producer-receipt verifier. No private league data is transmitted.
// This file is a standalone adapter; wire it into the existing private OMEGA
// consumer before writes, not after them. A receipt is integrity, not a signature.
const MB9_PUBLICATION_FILES = Object.freeze([
  '_MONEYBALL_FEED_2026.json.gz',
  '_MONEYBALL8_FORECAST_2026.json.gz',
  '_MONEYBALL8_ROLE_2026.json.gz'
]);

function mb9VerifyPublicBundle_(receipt, bytes, week, now, digest, decode) {
  const required = ['GITHUB_RUN_ID','GITHUB_RUN_ATTEMPT','GITHUB_SHA'];
  if (!receipt || receipt.schemaVersion !== 1 ||
      !['SUCCESS','PARTIAL'].includes(receipt.status) ||
      receipt.season !== 2026 || !Number.isInteger(week) ||
      receipt.targetWeek !== week || receipt.asOfWeek !== week-1 ||
      !receipt.producer || !required.every(k=>typeof receipt.producer[k]==='string' && receipt.producer[k]) ||
      !receipt.modules || receipt.modules.forecast !== 'success' || receipt.modules.role !== 'success' ||
      !receipt.sha256 || Object.keys(receipt.sha256).length !== MB9_PUBLICATION_FILES.length)
    throw Error('OMEGA receipt contract/target invalid');
  const stamp = x => {
    const t = Date.parse(x);
    if (!Number.isFinite(t) || t>now || now-t>72*3600000) throw Error('OMEGA stale or future timestamp');
    return t;
  };
  stamp(receipt.generatedAt); stamp(receipt.sourceGeneratedAt);
  const parsed = MB9_PUBLICATION_FILES.map(name=>{
    const value = bytes[name];
    if (!value || !value.length || value.length>10000000 ||
        !/^[a-f0-9]{64}$/.test(receipt.sha256[name]) || digest(value)!==receipt.sha256[name])
      throw Error('OMEGA missing/mismatched artifact '+name);
    return decode(value);
  });
  const [source, forecast, role] = parsed;
  const sameProducer = obj => obj && obj.producer && required.every(k=>obj.producer[k]===receipt.producer[k]);
  if (source.schemaVersion!==5 || forecast.schemaVersion!==80 || role.schemaVersion!==81 ||
      [source,forecast,role].some(x=>x.season!==receipt.season) ||
      source.thruWeek!==receipt.asOfWeek || forecast.asOfWeek!==receipt.asOfWeek ||
      role.asOfWeek!==receipt.asOfWeek || forecast.targetWeek!==week || role.targetWeek!==week ||
      source.generatedAt!==receipt.sourceGeneratedAt || forecast.sourceGeneratedAt!==source.generatedAt ||
      role.forecastGeneratedAt!==forecast.generatedAt || !receipt.forecastVintage ||
      forecast.predictionVintage!==receipt.forecastVintage || role.forecastVintage!==receipt.forecastVintage ||
      !sameProducer(forecast) || !sameProducer(role) || !role.quality || role.quality.targetScheduleVerified!==true)
    throw Error('OMEGA producer/vintage/source mismatch');
  stamp(forecast.generatedAt); stamp(role.generatedAt);
  const ids=Object.keys(forecast.bySleeper||{});
  if (ids.length<100 || ids.length!==receipt.players || ids.length!==Object.keys(role.bySleeper||{}).length)
    throw Error('OMEGA coverage mismatch');
  ids.forEach(id=>{
    const p=forecast.bySleeper[id], r=role.bySleeper[id];
    if (!p || !r || !Number.isFinite(p.projection) || !r.roleEvaluation ||
        typeof r.roleEvaluation.decisionAllowed!=='boolean' ||
        r.originalProjection!==p.projection || r.adjustedProjection!==null ||
        r.decisionProjection!==(r.roleEvaluation.decisionAllowed?p.projection:null))
      throw Error('OMEGA unapproved projection or missing role '+id);
  });
  return {receipt:receipt,source:source,forecast:forecast,role:role,
          integrityVerified:true,authenticatedProducer:false,
          recommendationAuthorized:false,decisionExecutionAuthorized:false};
}

function mb9FetchPublication_(week) {
  const base='https://raw.githubusercontent.com/Jors2002/moneyball-nfl-feed-2026/main/data/';
  const fetchBlob=name=>{
    const response=UrlFetchApp.fetch(base+name,{muteHttpExceptions:true,followRedirects:true});
    if(response.getResponseCode()!==200) throw Error('OMEGA HTTP '+response.getResponseCode()+' '+name);
    return response.getBlob();
  };
  const receiptBlob=fetchBlob('_MONEYBALL8_PUBLICATION.json');
  if(receiptBlob.getBytes().length>100000) throw Error('OMEGA receipt too large');
  const receipt=JSON.parse(receiptBlob.getDataAsString('UTF-8')), bytes={};
  MB9_PUBLICATION_FILES.forEach(name=>{bytes[name]=fetchBlob(name).getBytes();});
  const digest=b=>Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,b)
    .map(x=>('0'+((x+256)%256).toString(16)).slice(-2)).join('');
  const decode=b=>{
    const s=Utilities.ungzip(Utilities.newBlob(b,'application/gzip')).getDataAsString('UTF-8');
    if(s.length>50000000) throw Error('OMEGA decompressed data too large');
    return JSON.parse(s);
  };
  return mb9VerifyPublicBundle_(receipt,bytes,week,Date.now(),digest,decode);
}

// Read-only smoke test: does NOT publish or alter sheets.
function probarReciboMoneyball9() {
  const r=UrlFetchApp.fetch('https://api.sleeper.app/v1/state/nfl',{muteHttpExceptions:true});
  if(r.getResponseCode()!==200) throw Error('Sleeper state unavailable');
  const state=JSON.parse(r.getContentText());
  const verified=mb9FetchPublication_(Number(state.week||state.leg));
  Logger.log('OMEGA RECEIPT VERIFIED: target='+verified.receipt.targetWeek+
    ' status='+verified.receipt.status+' players='+verified.receipt.players+
    '; integrity only; no decisions authorized.');
  return true;
}
if(typeof module!=='undefined') module.exports={mb9VerifyPublicBundle_};
