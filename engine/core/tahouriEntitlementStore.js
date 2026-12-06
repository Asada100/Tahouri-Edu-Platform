// =====================================
// Tahouri Entitlement Store
// Version 1.2
// =====================================

(function () {
    "use strict";

    const KEY = "Tahouri_Signed_Entitlement_v1";

    function readAll() {
        try {
            const raw = localStorage.getItem(KEY);
            if (!raw) return [];
            const data = JSON.parse(raw);
            if (Array.isArray(data)) return data;
            if (data && typeof data === "object") return [data];
            return [];
        } catch (error) {
            console.error("EntitlementStore: Read failed.", error);
            return [];
        }
    }

    function read() {
        const all = readAll();
        return all.length ? all[0] : null;
    }

    function write(entitlement) {
        try {
            if (!entitlement || typeof entitlement !== "object") return false;
            const all = readAll();
            const licenseId = entitlement.claims && entitlement.claims.licenseId;
            const index = licenseId
                ? all.findIndex(item => item && item.claims && item.claims.licenseId === licenseId)
                : -1;
            if (index >= 0) all[index] = entitlement;
            else all.push(entitlement);
            localStorage.setItem(KEY, JSON.stringify(all));
            return true;
        } catch (error) {
            console.error("EntitlementStore: Write failed.", error);
            return false;
        }
    }

    // Replace one verified entitlement without leaving both device bindings
    // selectable. The caller must verify the new signature before calling.
    function replace(oldLicenseId, entitlement) {
        try {
            if (typeof oldLicenseId !== "string" || !oldLicenseId.trim() ||
                !entitlement || typeof entitlement !== "object" ||
                !entitlement.claims || typeof entitlement.claims !== "object") return false;

            const next = entitlement.claims;
            if (typeof next.licenseId !== "string" || !next.licenseId.trim() ||
                next.licenseId === oldLicenseId ||
                typeof next.productId !== "string" || !next.productId.trim() ||
                typeof next.studentId !== "string" || !next.studentId.trim() ||
                typeof next.gradeScope !== "string" || !next.gradeScope.trim() ||
                typeof next.academicYear !== "string" || !next.academicYear.trim() ||
                typeof next.installationBinding !== "string" || !next.installationBinding.trim()) return false;

            const all = readAll();
            const oldIndexes = [];
            let duplicateNewId = false;
            for (let i = 0; i < all.length; i++) {
                const claims = all[i] && all[i].claims;
                if (!claims) continue;
                if (claims.licenseId === oldLicenseId) oldIndexes.push(i);
                if (claims.licenseId === next.licenseId) duplicateNewId = true;
            }
            if (oldIndexes.length !== 1 || duplicateNewId) return false;

            const oldClaims = all[oldIndexes[0]].claims;
            if (oldClaims.productId !== next.productId ||
                oldClaims.studentId !== next.studentId ||
                oldClaims.gradeScope !== next.gradeScope ||
                oldClaims.academicYear !== next.academicYear) return false;

            all[oldIndexes[0]] = entitlement;
            localStorage.setItem(KEY, JSON.stringify(all));
            return true;
        } catch (error) {
            console.error("EntitlementStore: Replace failed.", error);
            return false;
        }
    }

    function writeAll(entitlements) {
        try {
            if (!Array.isArray(entitlements)) return false;
            localStorage.setItem(KEY, JSON.stringify(entitlements));
            return true;
        } catch (error) {
            console.error("EntitlementStore: WriteAll failed.", error);
            return false;
        }
    }

    function clear() {
        try {
            localStorage.removeItem(KEY);
            return true;
        } catch (error) {
            console.error("EntitlementStore: Clear failed.", error);
            return false;
        }
    }

    window.TahouriEntitlementStore = { read, readAll, write, replace, writeAll, clear, key: KEY };
    console.log("Tahouri Entitlement Store v1.2 Ready");
})();
