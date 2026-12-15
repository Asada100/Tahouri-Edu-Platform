"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../../engine/core/studentLearningSync.js"), "utf8");

function createHarness({ validEntitlement }) {
    const events = [];
    const storage = new Map();
    const profile = { studentId: "sync-diagnostics-student", grade: "grade6" };
    const datasets = {
        progress: {}, statistics: { overall: {}, subjects: {}, chapters: {}, activities: {} },
        contentLocks: {}, parityProgression: { unlocked: [] },
        dailyStreak: { days: {}, currentStreak: 0, bestStreak: 0 },
        notifications: [], spellingPerformance: { answers: [], targetAnswers: [] },
        questionPerformance: {}
    };
    const window = {
        navigator: { onLine: true },
        addEventListener() {},
        setInterval() {},
        EventManager: { on() {}, emit(name, value) { events.push({ name, value }); } },
        ProfileManager: { get() { return profile; } },
        LicenseManager: {
            hasValidRemoteEntitlement() { return validEntitlement; },
            getVerifiedRemoteEntitlementClaims() {
                return validEntitlement
                    ? { studentId: profile.studentId, gradeScope: profile.grade, licenseId: "license-test" }
                    : null;
            }
        },
        StudentDataTransfer: {
            exportProfileData() { return datasets; },
            applyProfileData() {}
        },
        TahouriLicenseClient: {
            async syncLearningData(payload) {
                return payload.action === "pull"
                    ? { ok: true, revision: 0 }
                    : { ok: true, revision: 1 };
            }
        }
    };
    const document = { readyState: "loading", addEventListener() {} };
    const localStorage = {
        getItem(key) { return storage.has(key) ? storage.get(key) : null; },
        setItem(key, value) { storage.set(key, String(value)); }
    };
    const context = {
        window, document, localStorage, console, Date, JSON, Object, Array, Map, Set,
        Number, String, Error, Promise, setTimeout, clearTimeout
    };
    vm.runInNewContext(source, context, { filename: "studentLearningSync.js" });
    return { sync: window.StudentLearningSync, events };
}

async function testMissingVerifiedEntitlementIsVisible() {
    const harness = createHarness({ validEntitlement: false });
    await assert.rejects(harness.sync.syncNow(), /مجوز آنلاین/);
    const status = harness.sync.getStatus();
    assert.equal(status.state, "error");
    assert.match(status.message, /مجوز آنلاین/);
    assert.ok(harness.events.some(event =>
        event.name === "studentLearningSyncStatus" && event.value.state === "error"));
}

async function testSuccessfulFirstSyncExposesConfirmedRevision() {
    const harness = createHarness({ validEntitlement: true });
    const result = await harness.sync.syncNow();
    const status = harness.sync.getStatus();
    assert.equal(result.revision, 1);
    assert.equal(status.state, "synced");
    assert.equal(status.details.revision, 1);
    assert.ok(harness.events.some(event =>
        event.name === "studentLearningSyncStatus" && event.value.state === "synced"));
}

function streakDataset(status, completedAt) {
    return {
        progress: {},
        statistics: { overall: {}, subjects: {}, chapters: {}, activities: {} },
        contentLocks: {},
        parityProgression: { unlocked: [] },
        dailyStreak: {
            days: {
                "2026-11-26": {
                    date: "2026-11-26", subjects: {}, activities: [],
                    activityCount: 1, totalScore: 60, status, completedAt
                }
            },
            currentStreak: 0, bestStreak: 0, lastCompletedDate: null
        },
        notifications: [],
        spellingPerformance: { answers: [], targetAnswers: [] },
        questionPerformance: {}
    };
}

function testDailyStreakStatusMergesMonotonically() {
    const harness = createHarness({ validEntitlement: true });
    const base = streakDataset("empty", null);
    const local = streakDataset("partial", null);
    const remote = streakDataset("completed", "2026-11-26T10:15:00.000Z");

    const threeWay = harness.sync.mergeDatasets(base, local, remote);
    assert.equal(threeWay.dailyStreak.days["2026-11-26"].status, "completed");
    assert.equal(threeWay.dailyStreak.days["2026-11-26"].completedAt, "2026-11-26T10:15:00.000Z");

    const twoWay = harness.sync.mergeDatasets(null, local, remote);
    assert.equal(twoWay.dailyStreak.days["2026-11-26"].status, "completed");
    assert.equal(twoWay.dailyStreak.days["2026-11-26"].completedAt, "2026-11-26T10:15:00.000Z");
}


async function testGoogleIdentityCannotSyncAnotherProfile() {
    const identitySource = fs.readFileSync(
        path.join(__dirname, "../../engine/core/tahouriStudentIdentity.js"), "utf8"
    );
    async function run(authenticatedProfile, expectedStudentId, expectedGradeId) {
        const calls = [];
        const storage = new Map([["Tahouri_Student_Identity_Session", "session-token"]]);
        const window = { TahouriServiceConfig: { apiBaseUrl: "https://api.test" } };
        const localStorage = {
            getItem(key) { return storage.has(key) ? storage.get(key) : null; },
            removeItem(key) { storage.delete(key); },
            setItem(key, value) { storage.set(key, String(value)); }
        };
        const fetch = async (url, options) => {
            calls.push({ url, method: options.method });
            if (url.endsWith("/identity/me")) {
                return { ok: true, status: 200, async json() { return { profile: authenticatedProfile }; } };
            }
            return { ok: true, status: 200, async json() { return { ok: true, revision: 1 }; } };
        };
        vm.runInNewContext(identitySource, {
            window, localStorage, fetch, Promise, String, Error, JSON
        }, { filename: "tahouriStudentIdentity.js" });
        return { result: await window.TahouriStudentIdentity.syncLearningData(
            "pull", 0, undefined, expectedStudentId, expectedGradeId
        ), calls };
    }

    const mismatch = await run(
        { studentId: "google-account-one", grade: "grade6" },
        "local-profile-two", "grade6"
    ).then(() => { throw new Error("Mismatched Google identity unexpectedly synced."); },
        error => error);
    assert.match(mismatch.message, /حساب گوگل واردشده با پروفایل فعال یکسان نیست/);

    const match = await run(
        { studentId: "google-account-one", grade: "grade6" },
        "google-account-one", "grade6"
    );
    assert.equal(match.result.ok, true);
    assert.deepEqual(match.calls.map(call => call.url.split("/").pop()), ["me", "learning-data"]);
}

(async () => {
    await testMissingVerifiedEntitlementIsVisible();
    await testSuccessfulFirstSyncExposesConfirmedRevision();
    testDailyStreakStatusMergesMonotonically();
    await testGoogleIdentityCannotSyncAnotherProfile();
    console.log("PASS: Google identity cannot pull data for a different active profile");
    console.log("PASS: matching Google identity can sync its own profile");
    console.log("PASS: missing verified entitlement is visible to the profile UI");
    console.log("PASS: successful sync exposes only the server-confirmed revision");
    console.log("PASS: daily streak status and completion timestamp merge in two-way and three-way sync");
    console.log("RESULT: student learning sync diagnostics tests passed.");
})().catch(error => {
    console.error("FAIL:", error);
    process.exitCode = 1;
});
