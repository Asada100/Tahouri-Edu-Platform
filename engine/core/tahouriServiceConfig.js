// =====================================
// Tahouri Service Configuration
// Version 1.3
// =====================================
// Central configuration only.
// No secret belongs in this file.

(function () {
    "use strict";

    const PREVIEW_API_BASE_URL = (() => {
        const value = String(window.TAHOURI_LICENSE_API_BASE_URL || "");
        return value.endsWith("/") ? value.slice(0, -1) : value;
    })();
    const PREVIEW_PUBLIC_KEY = String(window.TAHOURI_LICENSE_PUBLIC_KEY_PEM || "").trim();
    const PREVIEW_GUARDIAN_API_BASE_URL = (() => {
        const value = String(window.TAHOURI_GUARDIAN_API_BASE_URL || PREVIEW_API_BASE_URL || "");
        return value.endsWith("/") ? value.slice(0, -1) : value;
    })();

    const CONFIG = {
        enabled: true,
        mode: "production",
        apiBaseUrl: "https://tahouri-license-api.asadtahouri1986.workers.dev/api",
        // Preview-only runtime injection. Empty by default; never fall back to the production license API.
        guardianApiBaseUrl: PREVIEW_GUARDIAN_API_BASE_URL,
        requestTimeoutMs: 8000,
        appVersion: "5.1.0",
        updateManifestUrl: "",
        productId: "tahouri-edu",
        entitlementVersion: 1,

        // The public key is served over HTTPS by the production License API.
        // Never place the private signing key in client-side files.
        publicKeyPem: "-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvhmSKnBfAiOJHgZRY2ax\nA8YZA4ie0nAZ4r2ysABPjNS6RppjQ5gm4pZIy9d4Py+VFUohox/g5vURMqIUrhJJ\nqpDGWv4367EMsqqVWBkaryF9RRje4OGzz8KBdwOdPm1OJkXWoiK4IGXmpCRsR/2z\nv7Md5iJFvL2/h++pQjUbbsvQH3v4B3orAjhH/oC2WQcp55L5nboUKc3jcrK42hSL\nAmH2y8JXS4g0uXUrcbcxu0eJKk0abX0P3fdoxe24FK4TQty63XkZ/YbNSZ7zblz9\nyTswEEmYD3TJlebdZptYHtKfQuc4xooa/dAOwmUKPG3Iv91Isn84mMxzcnpirG9h\nIwIDAQAB\n-----END PUBLIC KEY-----"
    };

    if (PREVIEW_API_BASE_URL) {
        CONFIG.mode = "preview";
        CONFIG.apiBaseUrl = PREVIEW_API_BASE_URL;
        CONFIG.publicKeyPem = PREVIEW_PUBLIC_KEY || "";
    }

    window.TahouriServiceConfig = Object.freeze(CONFIG);

    console.log("Tahouri Service Config v1.3 Ready");
})();
