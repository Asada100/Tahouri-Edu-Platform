"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(
    path.resolve(__dirname, "../../engine/core/licenseManager.js"),
    "utf8"
);
const values = new Map();
const localStorage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
};

const profile = {
    studentId: "preview-entitlement-student",
    grade: "grade6",
    gradeId: "grade6"
};
const installationId = "preview-entitlement-installation";
values.set("Tahouri_Installation_Id_v1", installationId);
let entitlement;
let recoveredEntitlement;
let refreshedEntitlement;
let recoveryCalls = 0;
let statusCalls = 0;
let storeWriteCalls = 0;
const publicKeyPem = "-----BEGIN PUBLIC KEY-----\\nAQ==\\n-----END PUBLIC KEY-----";
const window = {
    ProfileManager: { get: () => profile },
    TahouriServiceConfig: { mode: "preview" },
    TahouriDeviceIdentity: {
        getOrCreate: async () => ({ installationId, publicKey: publicKeyPem })
    },
    TahouriLicenseClient: {
        recoverApprovedPairingEntitlement: async () => {
            recoveryCalls += 1;
            return { status: "approved", entitlement: recoveredEntitlement };
        },
        status: async licenseId => {
            statusCalls += 1;
            assert.equal(licenseId, recoveredEntitlement.claims.licenseId);
            return { valid: true, entitlement: refreshedEntitlement };
        }
    },
    TahouriEntitlementStore: {
        readAll: () => [entitlement].filter(Boolean),
        read: () => entitlement,
        write: value => { storeWriteCalls += 1; entitlement = value; return true; }
    },
    TahouriEntitlementVerifier: {
        verifyEnvelope: async (envelope, options) => {
            const expiry = Date.parse(envelope && envelope.claims && envelope.claims.offlineLeaseExpiresAt || "");
            const expiredLeaseRejected = Number.isFinite(expiry) && expiry <= Date.now() &&
                !(options && options.allowExpiredLease === true);
            const knownEnvelope = envelope === entitlement || envelope === recoveredEntitlement || envelope === refreshedEntitlement;
            return {
                valid: knownEnvelope && !expiredLeaseRejected,
                claims: envelope && envelope.claims,
                reason: expiredLeaseRejected ? "مهلت آفلاین مجوز پایان یافته است." : "invalid_signature"
            };
        }
    },
    crypto: {
        randomUUID: () => installationId,
        subtle: { digest: async () => new Uint8Array(32).buffer }
    }
};
const context = {
    window,
    atob: value => Buffer.from(value, "base64").toString("binary"),
    localStorage,
    Date,
    Math,
    console: { log() {}, warn() {}, error() {} }
};

vm.runInNewContext(source, context);

async function main() {
    const currentAcademicYear = String(window.LicenseManager.getAcademicYear());
    const now = Date.now();
    entitlement = {
        claims: {
            licenseId: "lic_preview_entitlement_status",
            productId: "tahouri-edu",
            entitlementVersion: 1,
            studentId: profile.studentId,
            gradeScope: "grade6",
            academicYear: currentAcademicYear,
            installationBinding: installationId,
            deviceSlotId: "a".repeat(64),
            revocationEpoch: 1,
            offlineLeaseExpiresAt: new Date(now + 86400000).toISOString(),
            validFrom: new Date(now - 60000).toISOString(),
            validUntil: new Date(now + 86400000).toISOString()
        },
        signature: "verified-by-test-double"
    };

    const status = await window.LicenseManager.getProfileEntitlementStatus(
        profile.studentId,
        profile.grade
    );

    assert.equal(status.active, true,
        "Preview must evaluate the signed remote entitlement, not the empty legacy local-license store.");
    assert.equal(status.status, "active");
    assert.equal(status.academicYear, currentAcademicYear);

    entitlement = {
        claims: { ...entitlement.claims, installationBinding: "another-device" },
        signature: "verified-by-test-double"
    };
    const wrongDeviceStatus = await window.LicenseManager.getProfileEntitlementStatus(
        profile.studentId,
        profile.grade
    );
    assert.equal(wrongDeviceStatus.active, false,
        "A Preview entitlement bound to another installation must not be accepted.");
    assert.equal(wrongDeviceStatus.status, "invalid");

    entitlement = null;
    recoveredEntitlement = {
        claims: {
            licenseId: "lic_preview_pairing_recovery",
            productId: "tahouri-edu",
            entitlementVersion: 1,
            studentId: profile.studentId,
            gradeScope: "grade6",
            academicYear: currentAcademicYear,
            installationBinding: installationId,
            deviceType: "phone",
            deviceKeyFingerprint: "0".repeat(64),
            deviceSlotId: "b".repeat(64),
            revocationEpoch: 1,
            offlineLeaseExpiresAt: new Date(now - 3 * 86400000).toISOString(),
            validFrom: new Date(now - 60000).toISOString(),
            validUntil: new Date(now + 30 * 86400000).toISOString()
        },
        signature: "verified-pairing-recovery-test-double"
    };
    refreshedEntitlement = {
        claims: {
            ...recoveredEntitlement.claims,
            offlineLeaseExpiresAt: new Date(now + 3 * 86400000).toISOString()
        },
        signature: "verified-refreshed-entitlement-test-double"
    };

    const recovered = await window.LicenseManager.initializeRemoteEntitlement();
    assert.equal(recovered, true,
        "Preview must recover an already-approved entitlement for this paired device when no local copy exists.");
    assert.equal(recoveryCalls, 1, "The approved pairing recovery endpoint must be called once.");
    assert.equal(statusCalls, 1, "An expired recovered lease must be renewed online for the same bound device.");
    assert.equal(storeWriteCalls, 1, "The refreshed signed entitlement must be written to the secure store.");
    assert.equal(entitlement, refreshedEntitlement, "The refreshed entitlement, not the expired recovery copy, must become the local stored copy.");

    console.log("Preview remote profile entitlement and approved-pairing recovery tests: PASS");
}

main().catch(error => {
    console.error("Preview remote profile entitlement status test: FAIL", error);
    process.exitCode = 1;
});
