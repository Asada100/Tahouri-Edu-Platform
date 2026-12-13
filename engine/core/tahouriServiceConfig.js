// =====================================
// Tahouri Service Configuration
// Version 1.3
// =====================================
// Central configuration only.
// No secret belongs in this file.

(function () {
    "use strict";

    const isIsolatedPreview = typeof window.location !== "undefined" &&
        window.location.hostname.endsWith(".tahouri-pr141-isolated-preview.pages.dev");

    const CONFIG = {
        enabled: true,
        mode: isIsolatedPreview ? "preview" : "production",
        apiBaseUrl: isIsolatedPreview
            ? "https://tahouri-pr141-legacy-migration-e2e-20261122.asadtahouri1986.workers.dev/api"
            : "https://tahouri-license-api.asadtahouri1986.workers.dev/api",
        requestTimeoutMs: 8000,
        appVersion: "5.1.0",
        updateManifestUrl: "",
        productId: "tahouri-edu",
        entitlementVersion: 1,

        // The public key is served over HTTPS by the production License API.
        // Never place the private signing key in client-side files.
        publicKeyPem: "-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvhmSKnBfAiOJHgZRY2ax\nA8YZA4ie0nAZ4r2ysABPjNS6RppjQ5gm4pZIy9d4Py+VFUohox/g5vURMqIUrhJJ\nqpDGWv4367EMsqqVWBkaryF9RRje4OGzz8KBdwOdPm1OJkXWoiK4IGXmpCRsR/2z\nv7Md5iJFvL2/h++pQjUbbsvQH3v4B3orAjhH/oC2WQcp55L5nboUKc3jcrK42hSL\nAmH2y8JXS4g0uXUrcbcxu0eJKk0abX0P3fdoxe24FK4TQty63XkZ/YbNSZ7zblz9\nyTswEEmYD3TJlebdZptYHtKfQuc4xooa/dAOwmUKPG3Iv91Isn84mMxzcnpirG9h\nIwIDAQAB\n-----END PUBLIC KEY-----"
    };

    window.TahouriServiceConfig = Object.freeze(CONFIG);

    console.log("Tahouri Service Config v1.3 Ready");
})();
