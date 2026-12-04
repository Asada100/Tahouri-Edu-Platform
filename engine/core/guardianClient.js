// =====================================
// Tahouri Guardian Client
// Cross-site API session: bearer token held in memory only.
// A page refresh intentionally requires OTP verification again.
// =====================================
(function () {
    "use strict";

    let sessionToken = null;

    function apiBase() {
        const cfg = window.TahouriServiceConfig || {};
        // Guardian traffic must use an explicitly configured endpoint.
        // Never fall back to the production license API URL.
        if (!cfg.enabled || !cfg.guardianApiBaseUrl) throw new Error("نشانی سرویس والد برای این محیط تنظیم نشده است.");
        const base = String(cfg.guardianApiBaseUrl);
        if (!/^https:\/\//i.test(base)) throw new Error("نشانی سرویس والد باید HTTPS باشد.");
        return base.endsWith("/") ? base.slice(0, -1) : base;
    }

    async function request(path, options) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        const headers = { "Content-Type": "application/json", ...((options && options.headers) || {}) };
        if (sessionToken) headers.Authorization = "Bearer " + sessionToken;
        try {
            const response = await fetch(apiBase() + path, {
                ...(options || {}),
                headers,
                credentials: "omit",
                cache: "no-store",
                signal: controller.signal
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) {
                if (response.status === 401) sessionToken = null;
                throw new Error(body.message || "ارتباط با سرویس حساب والد انجام نشد.");
            }
            return body;
        } catch (error) {
            if (error.name === "AbortError") throw new Error("زمان پاسخ سرویس به پایان رسید.");
            throw error;
        } finally {
            clearTimeout(timeout);
        }
    }

    async function requestOtp(fullName, mobile) {
        return request("/guardians/otp/request", {
            method: "POST",
            body: JSON.stringify({ fullName: String(fullName || "").trim(), mobile: String(mobile || "").trim() })
        });
    }

    async function verifyOtp(challengeId, code) {
        const result = await request("/guardians/otp/verify", {
            method: "POST",
            body: JSON.stringify({ challengeId, code: String(code || "").trim() })
        });
        if (!result.sessionToken || !/^[a-f0-9]{64}$/i.test(result.sessionToken)) {
            throw new Error("پاسخ احراز هویت معتبر نیست.");
        }
        sessionToken = result.sessionToken;
        return { ok: true, authenticated: true };
    }

    async function getSession() {
        return request("/guardians/session", { method: "GET", headers: {} });
    }

    async function getStudents() {
        const result = await request("/guardians/students", { method: "GET", headers: {} });
        return Array.isArray(result.students) ? result.students : [];
    }

    async function getStudentReport(studentId) {
        const id = String(studentId || "").trim();
        if (!/^[A-Za-z0-9._:-]{1,128}$/.test(id)) throw new Error("شناسه دانش‌آموز معتبر نیست.");
        return request("/guardians/students/" + encodeURIComponent(id) + "/report", { method: "GET", headers: {} });
    }

    async function requestLink(studentId) {
        const id = String(studentId || "").trim();
        if (!/^[A-Za-z0-9._:-]{1,128}$/.test(id)) throw new Error("شناسه دانش‌آموز معتبر نیست.");
        return request("/guardians/link-requests", {
            method: "POST",
            body: JSON.stringify({ studentId: id })
        });
    }

    async function acceptInvitation(invitationToken) {
        const result = await request("/guardians/invitations/accept", {
            method: "POST",
            body: JSON.stringify({ invitationToken: String(invitationToken || "").trim() })
        });
        return result;
    }

    async function logout() {
        try {
            await request("/guardians/logout", { method: "POST", body: "{}" });
        } finally {
            sessionToken = null;
        }
        return { ok: true };
    }

    function isAuthenticatedInMemory() {
        return Boolean(sessionToken);
    }

    window.TahouriGuardianClient = Object.freeze({
        requestOtp, verifyOtp, getSession, getStudents, getStudentReport, requestLink, acceptInvitation, logout, isAuthenticatedInMemory
    });
    console.log("Tahouri Guardian Client Ready");
})();
