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
const window = {
    ProfileManager: { get: () => profile },
    TahouriServiceConfig: { mode: "preview" },
    TahouriEntitlementStore: {
        readAll: () => [entitlement],
        read: () => entitlement
    },
    TahouriEntitlementVerifier: {
        verifyEnvelope: async envelope => ({
            valid: envelope === entitlement,
            claims: envelope && envelope.claims,
            reason: "invalid_signature"
        })
    },
    crypto: { randomUUID: () => installationId }
};
const context = {
    window,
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

    console.log("Preview remote profile entitlement status test: PASS");
}

main().catch(error => {
    console.error("Preview remote profile entitlement status test: FAIL", error);
    process.exitCode = 1;
});
