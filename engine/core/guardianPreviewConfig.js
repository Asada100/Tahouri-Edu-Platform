// Isolated Guardian + License API preview configuration only.
// This file is inert outside the dedicated Cloudflare Pages preview project.
(function () {
    "use strict";
    const host = String(window.location.hostname || "").toLowerCase();
    const previewHost = host === "tahouri-pr141-isolated-preview.pages.dev" ||
        host.endsWith(".tahouri-pr141-isolated-preview.pages.dev");
    if (!previewHost) return;

    const current = window.TahouriServiceConfig || {};
    window.TahouriServiceConfig = Object.freeze({
        ...current,
        // LicenseManager treats this explicit isolated-test mode as remote.
        mode: "pr141-isolated-test",
        apiBaseUrl: "https://tahouri-pr141-legacy-migration-e2e-20261122.asadtahouri1986.workers.dev/api",
        // Load the test Worker's own trust anchor; never reuse the production key.
        publicKeyPem: "",
        guardianApiBaseUrl: "https://tahouri-guardian-rsa-e2e-20261216.asadtahouri1986.workers.dev/api",
        studentProgressSyncEnabled: true,
        guardianLinkApprovalEnabled: true
    });
    console.info("Tahouri isolated License + Guardian preview configuration enabled.");
})();
