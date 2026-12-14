// =====================================
// Tahouri Service Configuration
// Version 1.3
// =====================================
// Central configuration only.
// No secret belongs in this file.

(function () {
    "use strict";

    const CONFIG = {
        enabled: true,
        mode: "pr141-isolated-test",
        apiBaseUrl: "https://tahouri-pr141-legacy-migration-e2e-20261122.asadtahouri1986.workers.dev/api",
        requestTimeoutMs: 8000,
        appVersion: "5.1.0",
        updateManifestUrl: "",
        productId: "tahouri-edu",
        entitlementVersion: 1,
        // The isolated PR141 Worker serves its own public verification key over HTTPS.
    };

    window.TahouriServiceConfig = Object.freeze(CONFIG);

    console.log("Tahouri Service Config v1.3 Ready");
})();
