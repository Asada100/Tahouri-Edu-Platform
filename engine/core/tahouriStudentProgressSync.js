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

 async function reissueRequest(path,options){
  const base=String(window.TahouriServiceConfig?.apiBaseUrl||"").replace(/\/$/,"");
  if(!base)throw new Error("نشانی سرویس انتقال مجوز تنظیم نشده است.");
  if(window.TahouriServiceConfig?.mode==="production"&&!/^https:\/\//i.test(base))
   throw new Error("ارتباط انتقال مجوز در محیط اصلی باید امن باشد.");
  const response=await fetch(base+path,{...(options||{}),cache:"no-store",credentials:"omit",
   headers:{"Content-Type":"application/json",...((options&&options.headers)||{})}});
  const body=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(body.message||"عملیات انتقال مجوز انجام نشد.");
  return body;
 }
 async function startDeviceReissue(code){
  const profile=window.ProfileManager?.get?.(),studentId=String(profile?.studentId||"");
  if(!studentId)throw new Error("ابتدا پروفایل دانش‌آموز را در این دستگاه وارد کنید.");
  const normalized=String(code||"").trim().toUpperCase();
  if(!/^THR-[A-F0-9]{24}$/.test(normalized))throw new Error("کد انتقال معتبر نیست.");
  if(!window.crypto?.subtle||!window.indexedDB)throw new Error("این مرورگر از ذخیره امن کلید دستگاه پشتیبانی نمی‌کند.");
  const d=await device(studentId),installationBinding=crypto.randomUUID();
  const challenge=await reissueRequest("/students/device-reissues/challenge",{method:"POST",
   body:JSON.stringify({code:normalized,deviceKeyId:d.deviceId,publicKeyJwk:d.publicKey,installationBinding})});
  if(challenge.studentId!==studentId)throw new Error("این کد برای پروفایل انتخاب‌شده صادر نشده است.");
  const timestamp=Date.now();
  const payload={purpose:"device-reissue",requestId:challenge.requestId,studentId,
   oldLicenseId:challenge.oldLicenseId,deviceKeyId:d.deviceId,installationBinding};
  const message=challenge.nonce+"."+String(timestamp)+"."+canonical(payload);
  const signature=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},d.keyPair.privateKey,new TextEncoder().encode(message));
  const proof=await reissueRequest("/students/device-reissues/proof",{method:"POST",
   body:JSON.stringify({requestId:challenge.requestId,nonce:challenge.nonce,timestamp,signature:base64(signature)})});
  d.installationBinding=installationBinding;
  d.pendingReissue={requestId:challenge.requestId,oldLicenseId:challenge.oldLicenseId,installationBinding,createdAt:new Date().toISOString()};
  await save(d,studentId);
  return {ok:true,requestId:challenge.requestId,status:proof.status,message:proof.message};
 }
 async function completeDeviceReissue(){
  const profile=window.ProfileManager?.get?.(),studentId=String(profile?.studentId||"");
  if(!studentId)throw new Error("پروفایل دانش‌آموز در دسترس نیست.");
  const d=await device(studentId),pending=d.pendingReissue;
  if(!pending?.requestId)throw new Error("در این دستگاه درخواست انتقال اثبات‌شده‌ای پیدا نشد.");
  const result=await reissueRequest("/students/device-reissues/result?requestId="+encodeURIComponent(pending.requestId)+"&deviceKeyId="+encodeURIComponent(d.deviceId),{method:"GET"});
  if(!result.ready)return {ok:true,ready:false,message:"هنوز مدیر مجوز جایگزین را صادر نکرده است."};
  const envelope=result.entitlement,claims=envelope?.claims;
  const verified=await window.TahouriEntitlementVerifier?.verifyEnvelope?.(envelope);
  if(!verified?.valid||claims?.studentId!==studentId||
    claims?.gradeScope!==String(profile.grade||profile.gradeId||"")||
    claims?.deviceKeyId!==d.deviceId||claims?.installationBinding!==pending.installationBinding||
    claims?.licenseId===pending.oldLicenseId)
   throw new Error("مجوز جایگزین از نظر امضا یا اتصال به دستگاه معتبر نیست.");
  const store=window.TahouriEntitlementStore;
  if(!store)throw new Error("ذخیره‌ساز مجوز در دسترس نیست.");
  const all=store.readAll(),hasOld=all.some(item=>item?.claims?.licenseId===pending.oldLicenseId);
  const stored=hasOld?store.replace(pending.oldLicenseId,envelope):
   store.writeAll([envelope,...all.filter(item=>item?.claims?.studentId!==studentId)]);
  if(!stored)throw new Error("ذخیره اتمیک مجوز جایگزین انجام نشد.");
  localStorage.setItem("Tahouri_Installation_Id_v1",pending.installationBinding);
  const initialized=await window.LicenseManager?.initializeRemoteEntitlement?.();
  if(!initialized)throw new Error("مجوز ذخیره شد، اما فعال‌سازی آن در پروفایل جاری تأیید نشد.");
  d.pendingReissue=null;
  await save(d,studentId);
  return {ok:true,ready:true,licenseId:claims.licenseId,message:"مجوز جایگزین با موفقیت روی این دستگاه فعال شد."};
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
 window.TahouriStudentProgressSync={sync,schedule,prepareActivation,startDeviceReissue,completeDeviceReissue,getGuardianLinkRequests,resolveGuardianLinkRequest};
 console.log("Tahouri Student Progress Sync v1.0 Ready");
})();
