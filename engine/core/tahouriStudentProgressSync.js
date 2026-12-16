// Tahouri Student Progress Sync v2 — uses PR141 RSA device-slot identity only.
(function () {
 "use strict";
 const apiBase=()=>String(window.TahouriServiceConfig?.apiBaseUrl||"").replace(/\/$/,"");
 const enabled=()=>window.TahouriServiceConfig?.studentProgressSyncEnabled===true &&
  String(window.TahouriServiceConfig?.mode||"").toLowerCase()!=="production";
 async function request(path,body){
  const response=await fetch(apiBase()+path,{method:"POST",cache:"no-store",credentials:"omit",
   headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.message||"همگام‌سازی پیشرفت انجام نشد.");
  return data;
 }
 async function fingerprint(pem){
  const encoded=String(pem||"").replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\s/g,"");
  if(!encoded)throw new Error("کلید عمومی دستگاه در دسترس نیست.");
  const raw=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
  const digest=await crypto.subtle.digest("SHA-256",raw);
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
 }
 async function identity(){
  const profile=window.ProfileManager?.get?.();
  const store=window.TahouriEntitlementStore;
  if(!profile?.studentId||!store||!window.TahouriEntitlementVerifier?.verifyEnvelope)
   throw new Error("پروفایل و مجوز امضاشده برای همگام‌سازی لازم است.");
  const envelopes=typeof store.readAll==="function"?store.readAll():[store.read?.()].filter(Boolean);
  const grade=String(profile.grade||profile.gradeId||"");
  const envelope=(envelopes||[]).find(item=>item?.claims&&
   item.claims.studentId===String(profile.studentId)&&item.claims.gradeScope===grade);
  if(!envelope)throw new Error("مجوزی برای پروفایل فعال پیدا نشد.");
  const verified=await window.TahouriEntitlementVerifier.verifyEnvelope(envelope);
  if(!verified?.valid||!verified.claims)throw new Error("مجوز دستگاه معتبر نیست.");
  const claims=verified.claims;
  if(claims.studentId!==String(profile.studentId)||claims.gradeScope!==grade||
   !claims.licenseId||!claims.installationBinding||!claims.deviceType||!claims.deviceKeyFingerprint)
   throw new Error("مجوز با پروفایل یا جایگاه دستگاه مطابقت ندارد.");
  const local=await window.TahouriDeviceIdentity.getOrCreate();
  if(local.installationId!==claims.installationBinding)
   throw new Error("این نصب با جایگاه ثبت‌شدهٔ مجوز مطابقت ندارد.");
  const keyFingerprint=await fingerprint(local.publicKey);
  if(keyFingerprint!==claims.deviceKeyFingerprint)
   throw new Error("کلید رمزنگاری این نصب با مجوز امضاشده یکسان نیست.");
  return {studentId:String(profile.studentId),licenseId:claims.licenseId,
   deviceType:claims.deviceType,installationId:local.installationId,keyFingerprint,local};
 }
 async function sign(proof,local){
  const signed=await window.TahouriDeviceIdentity.sign(JSON.stringify(proof));
  if(signed.installationId!==local.installationId)throw new Error("امضای دستگاه با نصب فعال تطبیق ندارد.");
  return signed.signature;
 }
 async function snapshot(){
  if(!window.StatisticsManager||!window.DailyLearningStreak)
   throw new Error("مدیران آمار آموزشی هنوز آماده نیستند.");
  window.StatisticsManager.ensureProfileContext?.();
  window.DailyLearningStreak.syncProfile?.();
  const statistics={overall:StatisticsManager.get(),subjects:StatisticsManager.getSubjects(),
   chapters:StatisticsManager.getChapters(),activities:StatisticsManager.getActivities()};
  const dailyLearning=DailyLearningStreak.state;
  if(!statistics.overall||!statistics.subjects||!statistics.chapters||!statistics.activities||!dailyLearning)
   throw new Error("داده‌های پیشرفت آموزشی کامل نیست.");
  const value={schemaVersion:1,generatedAt:new Date().toISOString(),statistics,dailyLearning};
  if(new TextEncoder().encode(JSON.stringify(value)).byteLength>64*1024)
   throw new Error("حجم گزارش پیشرفت از حد مجاز بیشتر است.");
  return value;
 }
 async function sync(){
  if(!enabled())return {skipped:true,reason:"preview-sync-not-enabled"};
  if(!apiBase())return {skipped:true,reason:"api-not-configured"};
  const who=await identity();
  const challengeProof={purpose:"tahouri-student-progress-sync-challenge-v1",
   licenseId:who.licenseId,studentId:who.studentId,deviceType:who.deviceType,
   installationId:who.installationId,keyFingerprint:who.keyFingerprint};
  const challengeSignature=await sign(challengeProof,who.local);
  const challenge=await request("/students/sync/challenge",
   {...challengeProof,deviceSignature:challengeSignature});
  const data=await snapshot(),timestamp=Date.now();
  const proof={purpose:"tahouri-student-progress-sync-v1",challengeId:challenge.challengeId,
   nonce:challenge.nonce,licenseId:who.licenseId,studentId:who.studentId,
   deviceType:who.deviceType,installationId:who.installationId,
   keyFingerprint:who.keyFingerprint,timestamp,snapshot:data};
  const deviceSignature=await sign(proof,who.local);
  return request("/students/progress/sync",{...proof,deviceSignature});
 }

 async function requestGuardian(path,body){
  const base=String(window.TahouriServiceConfig?.guardianApiBaseUrl||"").replace(/\/$/,"");
  if(!/^https:\/\//i.test(base))throw new Error("سرویس والدین برای این محیط فعال نشده است.");
  const response=await fetch(base+path,{method:"POST",cache:"no-store",credentials:"omit",
   headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.message||"تأیید درخواست والد انجام نشد.");
  return data;
 }
 async function guardianProof(action,requestId="",decision=""){
  const who=await identity();
  const challenge=await requestGuardian("/students/guardian-link-requests/challenge",{
   licenseId:who.licenseId,deviceType:who.deviceType,
   installationId:who.installationId,keyFingerprint:who.keyFingerprint
  });
  const payload={
   purpose:action==="pending"?"pending":"resolve",
   requestId:String(requestId||""),decision:String(decision||""),
   challengeId:challenge.challengeId,nonce:challenge.nonce,
   licenseId:who.licenseId,studentId:who.studentId,deviceType:who.deviceType,
   installationId:who.installationId,keyFingerprint:who.keyFingerprint,
   issuedAt:challenge.issuedAt
  };
  const signature=await sign(payload,who.local);
  return {
   challengeId:payload.challengeId,nonce:payload.nonce,licenseId:payload.licenseId,
   studentId:payload.studentId,deviceType:payload.deviceType,
   installationId:payload.installationId,keyFingerprint:payload.keyFingerprint,
   issuedAt:payload.issuedAt,signature,
   ...(action==="resolve"?{requestId:String(requestId),decision:String(decision)}:{})
  };
 }
 async function getGuardianLinkRequests(){
  const proof=await guardianProof("pending");
  return requestGuardian("/students/guardian-link-requests/pending",proof);
 }
 async function resolveGuardianLinkRequest(requestId,decision){
  if(!/^[A-Za-z0-9._:-]{1,128}$/.test(String(requestId||""))||
   !["approve","reject"].includes(decision))throw new Error("درخواست یا تصمیم معتبر نیست.");
  const proof=await guardianProof("resolve",requestId,decision);
  return requestGuardian("/students/guardian-link-requests/resolve",proof);
 }
 let timer=null;
 function schedule(){
  if(!enabled())return;
  if(timer)clearTimeout(timer);
  const student=String(window.ProfileManager?.get?.()?.studentId||"");
  timer=setTimeout(()=>{
   timer=null;
   if(!student||String(window.ProfileManager?.get?.()?.studentId||"")!==student)return;
   sync().then(result=>console.log("Tahouri progress sync:",result))
    .catch(error=>console.warn("Tahouri progress sync deferred:",error.message));
  },1800);
 }
 window.TahouriStudentProgressSync=Object.freeze({sync,schedule,getGuardianLinkRequests,resolveGuardianLinkRequest});
 console.log("Tahouri Student Progress Sync v2 Ready (PR141 RSA)");
})();
