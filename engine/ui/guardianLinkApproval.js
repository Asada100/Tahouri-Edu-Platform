// In-app student approval surface for guardian link requests.
(function(){
 "use strict";
 let refreshTimer=null;
 async function renderHome(){
  if(refreshTimer){clearTimeout(refreshTimer);refreshTimer=null;}
  const panel=document.getElementById("guardianLinkApproval");
  const config=window.TahouriServiceConfig||{};
  if(!panel||!config.enabled||config.guardianLinkApprovalEnabled!==true||!config.guardianApiBaseUrl||!window.TahouriStudentProgressSync)return;
  const profile=window.ProfileManager?.get?.();
  if(!profile?.studentId)return;
  try{
   const result=await window.TahouriStudentProgressSync.getGuardianLinkRequests();
   const requests=Array.isArray(result.requests)?result.requests:[];
   panel.replaceChildren();
   if(!requests.length){panel.hidden=true;return;}
   panel.hidden=false;
   const title=document.createElement("h2");title.textContent="درخواست‌های اتصال والد";
   const intro=document.createElement("p");intro.textContent="فقط در صورت شناخت و تأیید خودت، اجازه مشاهده گزارش‌های آموزشی را بده.";
   panel.append(title,intro);
   requests.forEach(item=>{
    const card=document.createElement("article");
    const name=document.createElement("strong");name.textContent=String(item.guardianName||"والد");
    const time=document.createElement("p");
    const createdAt=Date.parse(item.createdAt||"");
    time.textContent=Number.isFinite(createdAt)
     ?"زمان درخواست: "+new Intl.DateTimeFormat("fa-IR",{dateStyle:"medium",timeStyle:"short"}).format(new Date(createdAt))
     :"درخواست اتصال به پروفایل شما";
    const approve=document.createElement("button");approve.type="button";approve.textContent="تأیید اتصال";
    const reject=document.createElement("button");reject.type="button";reject.textContent="رد درخواست";
    const status=document.createElement("p");status.setAttribute("role","status");
    const decide=async decision=>{
     approve.disabled=true;reject.disabled=true;status.textContent="در حال ثبت تصمیم…";
     try{
      await window.TahouriStudentProgressSync.resolveGuardianLinkRequest(item.requestId,decision);
      status.textContent=decision==="approve"?"اتصال والد تأیید شد.":"درخواست رد شد.";
      card.remove();
      if(!panel.querySelector("article"))panel.hidden=true;
     }catch(error){status.textContent=error.message;approve.disabled=false;reject.disabled=false;}
    };
    approve.addEventListener("click",()=>decide("approve"));
    reject.addEventListener("click",()=>decide("reject"));
    card.append(name,time,approve,reject,status);panel.appendChild(card);
   });
  }catch(error){
   panel.hidden=true;
   console.debug("Guardian link requests unavailable:",error.message);
  }finally{
   if(document.getElementById("guardianLinkApproval"))
    refreshTimer=setTimeout(renderHome,30000);
  }
 }
 window.TahouriGuardianLinkApproval=Object.freeze({renderHome});
})();
