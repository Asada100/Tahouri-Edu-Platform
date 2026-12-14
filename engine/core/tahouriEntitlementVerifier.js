// =====================================
// Tahouri Signed Entitlement Verifier
// Version 1.4
// RSA-SHA256 / Web Crypto
// =====================================

(function () {
    "use strict";

    let importedKeyPromise = null;

    function pemToArrayBuffer(pem) {
        const base64 = pem
            .replace(/-----BEGIN PUBLIC KEY-----/g, "")
            .replace(/-----END PUBLIC KEY-----/g, "")
            .replace(/\s+/g, "");

        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);

        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }

        return bytes.buffer;
    }

    async function getPublicKeyPem() {
        const config = window.TahouriServiceConfig;

        if (!config) throw new Error("Tahouri service configuration is unavailable.");

        if (config.publicKeyPem) return config.publicKeyPem;

        const apiBaseUrl = String(config.apiBaseUrl || "").replace(/\/$/, "");
        if (!apiBaseUrl) throw new Error("License API URL is not configured.");

        // Production key discovery is allowed only over HTTPS. Redirects are
        // rejected so the trust anchor cannot silently move to another host.
        if (config.mode === "production" && !/^https:\/\//i.test(apiBaseUrl)) {
            throw new Error("Production public key must be loaded over HTTPS.");
        }

        const response = await fetch(apiBaseUrl + "/public-key", {
            method: "GET",
            cache: "no-store",
            credentials: "omit",
            redirect: "error"
        });

        if (!response.ok) {
            throw new Error("License API public key could not be loaded.");
        }

        const payload = await response.json();

        if (!payload || typeof payload.publicKeyPem !== "string" || !payload.publicKeyPem.trim()) {
            throw new Error("License API public key is missing.");
        }

        return payload.publicKeyPem;
    }

    function getPublicKey() {
        if (importedKeyPromise) return importedKeyPromise;

        if (!window.crypto?.subtle) {
            return Promise.reject(new Error("Web Crypto یا کلید عمومی در دسترس نیست."));
        }

        importedKeyPromise = getPublicKeyPem().then(publicKeyPem =>
            crypto.subtle.importKey(
                "spki",
                pemToArrayBuffer(publicKeyPem),
                { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
                false,
                ["verify"]
            )
        );

        return importedKeyPromise;
    }

    function canonicalizeClaims(claims) {
        return JSON.stringify(claims);
    }

    function base64ToBytes(value) {
        const binary = atob(value);
        const bytes = new Uint8Array(binary.length);

        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }

        return bytes;
    }

    async function verifyEnvelope(envelope, options) {
        options = options || {};
        const allowFuture = options.allowFuture === true;
        // Pairing recovery may verify an expired lease as proof of the existing
        // device binding before requesting a fresh signed lease online.
        const allowExpiredLease = options.allowExpiredLease === true;
        if (!envelope || !envelope.claims || !envelope.signature) {
            return { valid: false, reason: "ساختار مجوز ناقص است." };
        }

        try {
            const key = await getPublicKey();
            const data = new TextEncoder().encode(canonicalizeClaims(envelope.claims));

            const valid = await crypto.subtle.verify(
                { name: "RSASSA-PKCS1-v1_5" },
                key,
                base64ToBytes(envelope.signature),
                data
            );

            if (!valid) return { valid: false, reason: "امضای مجوز معتبر نیست." };

            const claims = envelope.claims;
            const config = window.TahouriServiceConfig || {};

            if (claims.productId !== config.productId) {
                return { valid: false, reason: "مجوز مربوط به این محصول نیست." };
            }

            if (Number(claims.entitlementVersion) !== Number(config.entitlementVersion)) {
                return { valid: false, reason: "نسخه مجوز پشتیبانی نمی‌شود." };
            }

            if (
                typeof claims.licenseId !== "string" || !claims.licenseId.trim() ||
                typeof claims.gradeScope !== "string" || !claims.gradeScope.trim() ||
                typeof claims.studentId !== "string" || !claims.studentId.trim() ||
                typeof claims.installationBinding !== "string" || !claims.installationBinding.trim() ||
                typeof claims.academicYear !== "string" || !claims.academicYear.trim() ||
                typeof claims.validFrom !== "string" || !claims.validFrom.trim() ||
                typeof claims.validUntil !== "string" || !claims.validUntil.trim()
            ) {
                return { valid: false, reason: "اطلاعات اتصال مجوز به پروفایل یا دستگاه کامل نیست." };
            }

            const validFrom = new Date(claims.validFrom);
            const validUntil = new Date(claims.validUntil);

            if (
                Number.isNaN(validFrom.getTime()) ||
                Number.isNaN(validUntil.getTime()) ||
                validFrom.getTime() >= validUntil.getTime()
            ) {
                return { valid: false, reason: "بازه اعتبار مجوز معتبر نیست." };
            }

            const now = Date.now();

            // New device-bound entitlements carry a server-signed offline lease.
            // Legacy envelopes remain readable during migration and are upgraded
            // through the proof-bound online status endpoint.
            if (claims.offlineLeaseExpiresAt !== undefined) {
                const offlineLeaseExpiresAt = new Date(claims.offlineLeaseExpiresAt);
                if (
                    typeof claims.deviceSlotId !== "string" ||
                    !/^[a-f0-9]{64}$/.test(claims.deviceSlotId) ||
                    !Number.isFinite(Number(claims.revocationEpoch)) ||
                    Number(claims.revocationEpoch) <= 0 ||
                    Number.isNaN(offlineLeaseExpiresAt.getTime()) ||
                    (!allowExpiredLease && now >= offlineLeaseExpiresAt.getTime())
                ) {
                    return { valid: false, reason: "مهلت آفلاین یا شناسه جایگاه دستگاه معتبر نیست." };
                }
            }

            if (now < validFrom.getTime()) {
                if (!allowFuture) {
                    return { valid: false, reason: "زمان شروع مجوز هنوز نرسیده است." };
                }
            }

            if (now >= validUntil.getTime()) {
                return { valid: false, reason: "مجوز منقضی شده است." };
            }

            return { valid: true, claims };
        } catch (error) {
            console.error("EntitlementVerifier: Verification failed.", error);
            return { valid: false, reason: "اعتبارسنجی رمزنگاری مجوز انجام نشد." };
        }
    }

    window.TahouriEntitlementVerifier = { verifyEnvelope };

    console.log("Tahouri Entitlement Verifier v1.5 Ready");
})();
