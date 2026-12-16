// Isolated guardian UI preview only (Cloudflare Pages preview deployment). This script is inert outside the dedicated
// Cloudflare Pages preview project and never changes production configuration.
(function () {
    "use strict";
    const host = String(window.location.hostname || "").toLowerCase();
    const previewHost = host === "tahouri-pr141-isolated-preview.pages.dev" ||
        host.endsWith(".tahouri-pr141-isolated-preview.pages.dev");
    if (!previewHost) return;

    const current = window.TahouriServiceConfig || {};
    window.TahouriServiceConfig = Object.freeze({
        ...current,
        mode: "preview",
        guardianApiBaseUrl: "https://tahouri-guardian-rsa-e2e-20261216.asadtahouri1986.workers.dev/api",
        guardianLinkApprovalEnabled: true
    });
    console.info("Tahouri guardian isolated preview configuration enabled.");
})();
