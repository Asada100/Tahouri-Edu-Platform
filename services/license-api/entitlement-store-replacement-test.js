"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync("../../engine/core/tahouriEntitlementStore.js", "utf8");

function createStore(initial) {
    let raw = initial === undefined ? null : JSON.stringify(initial);
    let writes = 0;
    let failWrite = false;
    const localStorage = {
        getItem(key) { assert.equal(key, "Tahouri_Signed_Entitlement_v1"); return raw; },
        setItem(key, value) {
            assert.equal(key, "Tahouri_Signed_Entitlement_v1");
            if (failWrite) throw new Error("storage unavailable");
            writes++;
            raw = value;
        },
        removeItem() { raw = null; }
    };
    const window = {};
    vm.runInNewContext(source, { window, localStorage, console });
    return {
        api: window.TahouriEntitlementStore,
        read: () => raw ? JSON.parse(raw) : [],
        writes: () => writes,
        failWrite(value) { failWrite = value; }
    };
}

function envelope(licenseId, overrides = {}) {
    return {
        claims: {
            productId: "tahouri-edu",
            licenseId,
            studentId: "student-1",
            gradeScope: "grade6",
            academicYear: "1405",
            installationBinding: "device-new",
            ...overrides
        },
        signature: "signed-envelope-placeholder",
        algorithm: "RSASSA-PKCS1-v1_5-SHA256"
    };
}

const old = envelope("license-old", { installationBinding: "device-old" });
const unrelated = envelope("license-other", { studentId: "student-2" });
const replacement = envelope("license-new");
const store = createStore([old, unrelated]);

assert.equal(store.api.replace("license-old", replacement), true);
assert.deepEqual(store.read().map(item => item.claims.licenseId), ["license-new", "license-other"]);
assert.equal(store.read()[0].claims.installationBinding, "device-new");
assert.equal(store.writes(), 1, "Replacement must persist in one storage write.");

for (const [label, oldId, candidate, initial] of [
    ["missing old license", "missing", replacement, [old]],
    ["duplicate replacement ID", "license-old", replacement, [old, replacement]],
    ["same license ID", "license-old", envelope("license-old"), [old]],
    ["different student", "license-old", envelope("license-new", { studentId: "student-2" }), [old]],
    ["different grade", "license-old", envelope("license-new", { gradeScope: "grade5" }), [old]],
    ["different academic year", "license-old", envelope("license-new", { academicYear: "1406" }), [old]],
    ["different product", "license-old", envelope("license-new", { productId: "other-product" }), [old]],
    ["missing device binding", "license-old", envelope("license-new", { installationBinding: "" }), [old]],
    ["missing claims", "license-old", { signature: "x" }, [old]]
]) {
    const candidateStore = createStore(initial);
    const before = candidateStore.read();
    assert.equal(candidateStore.api.replace(oldId, candidate), false, label + " must be rejected");
    assert.deepEqual(candidateStore.read(), before, label + " must not mutate stored entitlements");
    assert.equal(candidateStore.writes(), 0, label + " must not write storage");
}

const failedStore = createStore([old]);
failedStore.failWrite(true);
assert.equal(failedStore.api.replace("license-old", replacement), false,
    "A storage failure must be reported as a failed replacement.");
assert.deepEqual(failedStore.read(), [old], "A failed write must leave the previous entitlement intact.");

console.log("Entitlement store replacement tests passed.");
