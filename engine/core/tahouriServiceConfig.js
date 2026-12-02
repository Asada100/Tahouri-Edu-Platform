// Tahouri Service Configuration — isolated guardian preview only.
(function () {
    "use strict";
    const CONFIG = {
        enabled: true,
        mode: "preview",
        apiBaseUrl: "https://tahouri-guardian-preview-20261130.asadtahouri1986.workers.dev/api",
        guardianApiBaseUrl: "https://tahouri-guardian-preview-20261130.asadtahouri1986.workers.dev/api",
        progressSyncApiBaseUrl: "https://tahouri-guardian-preview-20261130.asadtahouri1986.workers.dev/api",
        progressSyncEnabled: true,
        requestTimeoutMs: 10000,
        appVersion: "5.1.0-preview",
        updateManifestUrl: "",
        productId: "tahouri-edu",
        entitlementVersion: 1,
        // The isolated Preview Worker serves its own public key over HTTPS.
        publicKeyPem: ""
    };
    window.TahouriServiceConfig = Object.freeze(CONFIG);
    console.log("Tahouri Service Config — Guardian Preview Ready");
})();
