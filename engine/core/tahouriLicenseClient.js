// =====================================
// Tahouri License Client
// Version 1.3 — device-bound signed activation
// =====================================
(function () {
    "use strict";
    function config() { return window.TahouriServiceConfig || {}; }
    async function request(path, options) {
        const cfg = config();
        if (!cfg.enabled) throw new Error("سرویس مجوز غیرفعال است.");
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), Number(cfg.requestTimeoutMs) || 8000);
        try {
            const response = await fetch(String(cfg.apiBaseUrl).replace(/\\/$/, "") + path, {
                ...(options || {}), signal: controller.signal,
                headers: { "Content-Type": "application/json", ...((options && options.headers) || {}) }
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(body.message || "خطا در ارتباط با سرویس مجوز.");
            return body;
        } finally { clearTimeout(timeout); }
    }
    async function activate(payload) {
        if (!window.TahouriDeviceKeyStore) throw new Error("ذخیره‌سازی امن کلید دستگاه بارگذاری نشده است.");
        const pending = await window.TahouriDeviceKeyStore.getOrCreatePending();
        const result = await request("/licenses/activate", {
            method: "POST",
            body: JSON.stringify({ ...(payload || {}), devicePublicKeyJwk: pending.publicJwk })
        });
        const claims = result && result.entitlement && result.entitlement.claims;
        if (result.valid && claims && claims.licenseId && claims.deviceKeyId) {
            await window.TahouriDeviceKeyStore.bindPending(claims.licenseId, claims.deviceKeyId);
        } else if (result.valid) {
            throw new Error("سرور مجوز دستگاه را به فعال‌سازی متصل نکرده است.");
        }
        return result;
    }
    async function health() { return request("/health", { method: "GET" }); }
    async function status(licenseId) {
        const value = String(licenseId || "").trim();
        if (!value) throw new Error("شناسه مجوز وارد نشده است.");
        return request("/licenses/status?licenseId=" + encodeURIComponent(value), { method: "GET" });
    }
    window.TahouriLicenseClient = { activate, health, status };
    console.log("Tahouri License Client v1.3 Ready");
})();
