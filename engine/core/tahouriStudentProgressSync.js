// Tahouri Student Progress Sync v1.1
// Device-bound ECDSA proof-of-possession; offline-first and profile-scoped.
(function () {
 "use strict";
 const DB_NAME="TahouriStudentSync", STORE="device";
 const apiBase=()=>String(window.TahouriServiceConfig?.guardianApiBaseUrl||"").replace(/\/$/,"");
 async function request(path,options){
  const response=await fetch(apiBase()+path,{...(options||{}),cache:"no-store",credentials:"omit",
   headers:{"Content-Type":"application/json",...((options&&options.headers)||{})}});
  const body=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(body.message||"همگام‌سازی آمار انجام نشد.");
  return body;
 }
 function openDb(){return new Promise((resolve,reject)=>{const r=indexedDB.open(DB_NAME,1);
  r.onupgradeneeded=()=>r.result.createObjectStore(STORE);
  r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
 async function stored(studentId){const db=await openDb();return new Promise((resolve,reject)=>{
  const tx=db.transaction(STORE,"readonly"),r=tx.objectStore(STORE).get("student:"+String(studentId||""));
  r.onsuccess=()=>resolve(r.result||null);r.onerror=()=>reject(r.error);});}
 async function save(value,studentId){const db=await openDb();return new Promise((resolve,reject)=>{
  const tx=db.transaction(STORE,"readwrite");tx.objectStore(STORE).put(value,"student:"+String(studentId||""));
  tx.oncomplete=()=>resolve(true);tx.onerror=()=>reject(tx.error);});}
 function canonical(v){
  if(v===null||typeof v!=="object")return JSON.stringify(v);
  if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
  return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
 }
 function base64(bytes){let b="";new Uint8Array(bytes).forEach(x=>b+=String.fromCharCode(x));return btoa(b);}
 async function device(studentId){
  let value=await stored(studentId);
  if(value?.keyPair?.privateKey&&value?.deviceId)return value;
  const keyPair=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
  value={deviceId:crypto.randomUUID(),keyPair,publicKey:await crypto.subtle.exportKey("jwk",keyPair.publicKey)};
  await save(value,studentId);return value;
 }
 async function prepareActivation(studentId){
  const d=await device(studentId);
  return {deviceKeyId:d.deviceId,devicePublicKeyJwk:d.publicKey};
 }
 function identity(){
  const profile=window.ProfileManager?.get?.(), envelope=window.LicenseManager?.getRemoteEntitlement?.(),claims=envelope?.claims;
  if(!profile?.studentId||!claims?.licenseId||claims.studentId!==String(profile.studentId)||
   claims.gradeScope!==String(profile.grade||profile.gradeId||"")||!claims.installationBinding)
   throw new Error("مجوز امضاشده و منطبق با پروفایل فعال لازم است.");
  return {studentId:String(profile.studentId),licenseId:claims.licenseId,installationBinding:claims.installationBinding,deviceKeyId:claims.deviceKeyId};
 }
 async function snapshot(){
  if(!window.StatisticsManager||!window.DailyLearningStreak)throw new Error("مدیران آمار آموزشی آماده نیستند.");
  StatisticsManager.ensureProfileContext?.();DailyLearningStreak.syncProfile?.();
  const statistics={
   overall:StatisticsManager.get(),
   subjects:StatisticsManager.getSubjects(),
   chapters:StatisticsManager.getChapters(),
   activities:StatisticsManager.getActivities()
  };
  const dailyLearning=DailyLearningStreak.state;
  if(!statistics.overall||!statistics.subjects||!statistics.chapters||!statistics.activities||!dailyLearning)
   throw new Error("داده‌های آمار آموزشی در دسترس نیست.");
  return {schemaVersion:1,generatedAt:new Date().toISOString(),statistics,dailyLearning};
 }
 async function sync(){
  if(!apiBase()||!window.TahouriServiceConfig?.enabled)return {skipped:true,reason:"preview-api-not-configured"};
  const who=identity(),d=await device(who.studentId);
  if(!who.deviceKeyId||who.deviceKeyId!==d.deviceId)throw new Error("این مجوز با کلید دستگاه فعلی صادر نشده است؛ برای همگام‌سازی باید مجوز جدید فعال شود.");
  await request("/students/device/register",{method:"POST",body:JSON.stringify({...who,deviceId:d.deviceId,publicKey:d.publicKey})});
  const challenge=await request("/students/sync/challenge",{method:"POST",body:JSON.stringify({deviceId:d.deviceId,licenseId:who.licenseId})});
  const data=JSON.parse(JSON.stringify(await snapshot())),timestamp=Date.now();
  const message=challenge.nonce+"."+String(timestamp)+"."+canonical(data);
  const signature=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},d.keyPair.privateKey,new TextEncoder().encode(message));
  return request("/students/progress/sync",{method:"POST",body:JSON.stringify({
   deviceId:d.deviceId,licenseId:who.licenseId,nonce:challenge.nonce,timestamp,signature:base64(signature),snapshot:data
  })});
 }
 let timer=null;
 function schedule(){
  if(timer)clearTimeout(timer);
  const scheduledStudentId=String(window.ProfileManager?.get?.()?.studentId||"");
  timer=setTimeout(()=>{
   timer=null;
   const currentStudentId=String(window.ProfileManager?.get?.()?.studentId||"");
   if(!scheduledStudentId||currentStudentId!==scheduledStudentId)return;
   sync().then(x=>console.log("Tahouri progress sync:",x)).catch(e=>console.warn("Tahouri progress sync deferred:",e.message));
  },1800);
 }

 async function guardianLinkProof(purpose,requestId="",decision=""){
  const who=identity(),d=await device(who.studentId);
  if(!who.deviceKeyId||who.deviceKeyId!==d.deviceId)throw new Error("مجوز این پروفایل به کلید دستگاه فعلی متصل نیست.");
  const challenge=await request("/students/guardian-link-requests/challenge",{method:"POST",
   body:JSON.stringify({licenseId:who.licenseId,deviceId:d.deviceId})});
  const timestamp=Date.now();
  const payload={purpose,requestId:String(requestId||""),decision:String(decision||"")};
  const message=challenge.nonce+"."+String(timestamp)+"."+canonical(payload);
  const signature=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},d.keyPair.privateKey,new TextEncoder().encode(message));
  return {licenseId:who.licenseId,deviceId:d.deviceId,nonce:challenge.nonce,timestamp,signature:base64(signature)};
 }
 async function getGuardianLinkRequests(){
  const proof=await guardianLinkProof("pending");
  return request("/students/guardian-link-requests/pending",{method:"POST",body:JSON.stringify(proof)});
 }
 async function resolveGuardianLinkRequest(requestId,decision){
  if(!["approve","reject"].includes(decision))throw new Error("تصمیم معتبر نیست.");
  const proof=await guardianLinkProof("resolve",requestId,decision);
  return request("/students/guardian-link-requests/resolve",{method:"POST",
   body:JSON.stringify({...proof,requestId:String(requestId),decision})});
 }
 window.TahouriStudentProgressSync={sync,schedule,prepareActivation,getGuardianLinkRequests,resolveGuardianLinkRequest};
 console.log("Tahouri Student Progress Sync v1.0 Ready");
})();
