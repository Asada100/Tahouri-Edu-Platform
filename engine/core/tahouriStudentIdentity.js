(function (window) {
    "use strict";
    const SESSION_KEY = "Tahouri_Student_Identity_Session";
    const config = () => window.TahouriServiceConfig || {};
    const apiBase = () => String(config().apiBaseUrl || "").replace(/\/$/, "");
    const token = () => localStorage.getItem(SESSION_KEY) || "";
    async function request(path, options) {
        const headers = { "Content-Type":"application/json", ...((options && options.headers) || {}) };
        if (token()) headers.Authorization = "Bearer " + token();
        const response = await fetch(apiBase() + path, { ...(options || {}), headers });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
            const error = new Error(body.message || "ارتباط با حساب دانش‌آموز انجام نشد.");
            error.status = response.status; error.body = body; throw error;
        }
        return body;
    }
    function attachProfile(profile) {
        if (!profile || !profile.studentId || !/^grade[1-6]$/.test(String(profile.grade || ""))) {
            throw new Error("اطلاعات پروفایل دریافت‌شده معتبر نیست.");
        }
        const manager = window.ProfileManager;
        const id = String(profile.studentId);
        const existing = manager.profiles.find(item => item.studentId === id);
        if (existing) {
            existing.name = profile.name || existing.name;
            existing.grade = profile.grade;
        } else {
            manager.profiles.push(manager.buildProfile({
                studentId:id, name:profile.name, grade:profile.grade
            }));
        }
        manager.save();
        manager.switchProfile(id);
    }
    async function restore() {
        if (!token()) return false;
        try {
            const data = await request("/identity/me", { method:"GET" });
            attachProfile(data.profile);
            return true;
        } catch (error) {
            if (error.status === 401) localStorage.removeItem(SESSION_KEY);
            throw error;
        }
    }
    async function loginCredential(credential, details) {
        const data = await request("/identity/google", {
            method:"POST", body:JSON.stringify({ credential, ...(details || {}) })
        });
        if (!data.sessionToken || !data.profile) throw new Error("پاسخ ورود گوگل کامل نیست.");
        localStorage.setItem(SESSION_KEY, data.sessionToken);
        attachProfile(data.profile);
        return data;
    }
    async function syncLearningData(action, expectedRevision, datasets, expectedStudentId, expectedGradeId) {
        if (!expectedStudentId || !/^grade[1-6]$/.test(String(expectedGradeId || ""))) {
            throw new Error("شناسهٔ پروفایل برای همگام‌سازی حساب معتبر نیست.");
        }
        // Re-check the bearer token's server-side identity immediately before
        // every pull/push. A Google session must never sync another local profile.
        const identity = await request("/identity/me", { method:"GET" });
        const authenticatedProfile = identity && identity.profile;
        if (!authenticatedProfile ||
            String(authenticatedProfile.studentId || "") !== String(expectedStudentId) ||
            String(authenticatedProfile.grade || "") !== String(expectedGradeId)) {
            throw new Error("حساب گوگل واردشده با پروفایل فعال یکسان نیست؛ برای جلوگیری از جابه‌جایی اطلاعات، همگام‌سازی متوقف شد.");
        }
        if (action === "pull") return request("/identity/learning-data", { method:"GET" });
        if (action === "push") return request("/identity/learning-data", {
            method:"PUT", body:JSON.stringify({ expectedRevision, datasets })
        });
        throw new Error("نوع همگام‌سازی حساب دانش‌آموز معتبر نیست.");
    }
    function refreshActivationGateAfterLogin(container) {
        if (!container || typeof container.closest !== "function" ||
            !container.closest("#tahouriActivationGate") || !window.ActivationGate) return;
        window.ActivationGate.close();
        window.ActivationGate.open();
    }
    function loadGoogleScript() {
        return new Promise((resolve, reject) => {
            if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
            const existing = document.querySelector('script[data-tahouri-google-identity]');
            if (existing) {
                existing.addEventListener("load", resolve, { once:true });
                existing.addEventListener("error", reject, { once:true });
                return;
            }
            const script = document.createElement("script");
            script.src = "https://accounts.google.com/gsi/client";
            script.async = true; script.defer = true;
            script.dataset.tahouriGoogleIdentity = "true";
            script.onload = resolve; script.onerror = () => reject(new Error("بارگذاری سرویس ورود گوگل انجام نشد."));
            document.head.appendChild(script);
        });
    }
    async function mount(container) {
        if (!container) return;
        container.innerHTML = '<div class="profile-license-panel"><h2>ورود امن دانش‌آموز</h2><p id="studentIdentityMessage">در حال بررسی حساب...</p><div id="googleIdentityButton"></div><div id="studentIdentityFirstProfile" hidden><label for="studentIdentityName">نام دانش‌آموز</label><input id="studentIdentityName" type="text" maxlength="120" autocomplete="name"><label for="studentIdentityGrade">پایه</label><select id="studentIdentityGrade"><option value="">انتخاب پایه</option><option value="grade1">اول</option><option value="grade2">دوم</option><option value="grade3">سوم</option><option value="grade4">چهارم</option><option value="grade5">پنجم</option><option value="grade6">ششم</option></select><button id="studentIdentityContinue" type="button">تکمیل ساخت پروفایل</button></div></div>';
        const message = container.querySelector("#studentIdentityMessage");
        const googleButton = container.querySelector("#googleIdentityButton");
        const firstProfile = container.querySelector("#studentIdentityFirstProfile");
        let pendingCredential = "";
        const initialProfileId = window.ProfileManager.get()?.studentId || null;
        try {
            if (await restore()) {
                message.textContent = "حساب دانش‌آموز شناسایی شد؛ در حال بازیابی پروفایل و پیشرفت...";
                const restoredProfileId = window.ProfileManager.get()?.studentId || null;
                if (restoredProfileId !== initialProfileId) window.ProfileScreen.show();
                refreshActivationGateAfterLogin(container);
                if (window.StudentLearningSync) window.StudentLearningSync.syncNow().catch(e => console.warn("Identity recovery sync:", e.message));
                return;
            }
            const settings = await request("/identity/config", { method:"GET" });
            if (!settings.googleClientId) {
                message.textContent = "ورود گوگل برای این محیط هنوز با شناسهٔ واقعی پروژهٔ Google پیکربندی نشده است.";
                return;
            }
            await loadGoogleScript();
            window.google.accounts.id.initialize({
                client_id: settings.googleClientId,
                callback: async response => {
                    pendingCredential = response && response.credential || "";
                    if (!pendingCredential) { message.textContent = "توکن ورود گوگل دریافت نشد."; return; }
                    message.textContent = "در حال تأیید هویت گوگل...";
                    const previousProfileId = window.ProfileManager.get()?.studentId || null;
                    try {
                        try {
                            await loginCredential(pendingCredential);
                        } catch (error) {
                            const currentProfile = window.ProfileManager.get();
                            if (error.status !== 422 || !error.body || error.body.code !== "profile_details_required" || !currentProfile?.studentId) throw error;
                            const claims = window.LicenseManager?.getVerifiedRemoteEntitlementClaims?.();
                            if (!claims || claims.studentId !== currentProfile.studentId || !claims.licenseId) {
                                message.textContent = "برای اتصال امن حساب گوگل به پروفایل فعلی، ابتدا مجوز آنلاین همین پروفایل را فعال کنید.";
                                return;
                            }
                            const linked = await window.TahouriLicenseClient.linkGoogleIdentity({
                                credential: pendingCredential, licenseId: claims.licenseId, studentId: currentProfile.studentId
                            });
                            if (!linked.sessionToken || !linked.profile) throw new Error("پاسخ اتصال حساب گوگل کامل نیست.");
                            localStorage.setItem(SESSION_KEY, linked.sessionToken);
                            attachProfile(linked.profile);
                        }
                        message.textContent = "ورود موفق بود؛ پروفایل و پیشرفت در حال بازیابی است.";
                        const currentProfileId = window.ProfileManager.get()?.studentId || null;
                        if (currentProfileId !== previousProfileId) window.ProfileScreen.show();
                        refreshActivationGateAfterLogin(container);
                        if (window.StudentLearningSync) await window.StudentLearningSync.syncNow();
                    } catch (error) {
                        if (error.status === 422 && error.body && error.body.code === "profile_details_required" && !window.ProfileManager.get()?.studentId) {
                            firstProfile.hidden = false;
                            const name = container.querySelector("#studentIdentityName");
                            if (!name.value) name.value = error.body.profile?.fullName || "";
                            message.textContent = "برای نخستین ورود، پایهٔ دانش‌آموز را مشخص کنید.";
                            return;
                        }
                        message.textContent = error.message;
                    }
                }
            });
            window.google.accounts.id.renderButton(googleButton, {
                type:"standard", theme:"outline", size:"large", text:"continue_with",
                shape:"rectangular", width:280, locale:"fa"
            });
            container.querySelector("#studentIdentityContinue").onclick = async () => {
                const fullName = container.querySelector("#studentIdentityName").value.trim();
                const gradeId = container.querySelector("#studentIdentityGrade").value;
                if (!fullName || !gradeId || !pendingCredential) {
                    message.textContent = "نام و پایه را کامل کنید."; return;
                }
                try {
                    await loginCredential(pendingCredential, { fullName, gradeId });
                    firstProfile.hidden = true;
                    message.textContent = "پروفایل ساخته شد؛ در حال بازیابی اطلاعات...";
                    window.ProfileScreen.show();
                    refreshActivationGateAfterLogin(container);
                    if (window.StudentLearningSync) await window.StudentLearningSync.syncNow();
                } catch (error) { message.textContent = error.message; }
            };
            message.textContent = "برای ورود و بازیابی پروفایل، حساب گوگل دانش‌آموز را انتخاب کنید.";
        } catch (error) { message.textContent = error.message; }
    }
    window.TahouriStudentIdentity = Object.freeze({
        isAuthenticated: () => !!token(),
        getSessionToken: () => token(),
        mount, restore, syncLearningData,
        logout: async () => { try { await request("/identity/logout", { method:"POST" }); } finally { localStorage.removeItem(SESSION_KEY); } }
    });
})(window);
