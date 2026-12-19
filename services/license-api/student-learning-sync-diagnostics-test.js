"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../../engine/core/studentLearningSync.js"), "utf8");

function createHarness({ validEntitlement, identityAuthenticated = false }) {
    const events = [];
    const listeners = new Map();
    const storage = new Map();
    const timers = new Map();
    const intervals = [];
    const identityCalls = [];
    let nextTimerId = 1;
    let entitlement = validEntitlement;
    const profile = { studentId: "sync-diagnostics-student", grade: "grade6" };
    const datasets = {
        progress: {}, statistics: { overall: {}, subjects: {}, chapters: {}, activities: {} },
        contentLocks: {}, parityProgression: { unlocked: [] },
        dailyStreak: { days: {}, currentStreak: 0, bestStreak: 0 },
        notifications: [], spellingPerformance: { answers: [], targetAnswers: [] },
        questionPerformance: {}
    };
    const eventManager = {
        on(name, callback) {
            if (!listeners.has(name)) listeners.set(name, []);
            listeners.get(name).push(callback);
        },
        emit(name, value) {
            events.push({ name, value });
            (listeners.get(name) || []).forEach(callback => callback(value));
        }
    };
    const window = {
        navigator: { onLine: true },
        addEventListener() {},
        setInterval(callback, delay) { intervals.push({ callback, delay }); return intervals.length; },
        EventManager: eventManager,
        ProfileManager: { get() { return profile; } },
        LicenseManager: {
            hasValidRemoteEntitlement() { return entitlement; },
            getVerifiedRemoteEntitlementClaims() {
                return entitlement
                    ? { studentId: profile.studentId, gradeScope: profile.grade, licenseId: "license-test" }
                    : null;
            }
        },
        ActivationGate: { ready: Promise.resolve(true) },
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
    if (identityAuthenticated) {
        window.TahouriStudentIdentity = {
            isAuthenticated() { return true; },
            async syncLearningData(action, revision, datasets, studentId, gradeId) {
                identityCalls.push({ action, revision, studentId, gradeId });
                return action === "pull"
                    ? { ok: true, revision: 0, datasets }
                    : { ok: true, revision: 1 };
            }
        };
    }
    const document = { readyState: "complete", addEventListener() {} };
    const localStorage = {
        getItem(key) { return storage.has(key) ? storage.get(key) : null; },
        setItem(key, value) { storage.set(key, String(value)); }
    };
    const context = {
        window, document, localStorage, console, Date, JSON, Object, Array, Map, Set,
        Number, String, Error, Promise,
        setTimeout(callback, delay) {
            const id = nextTimerId++;
            timers.set(id, { callback, delay });
            return id;
        },
        clearTimeout(id) { timers.delete(id); }
    };
    vm.runInNewContext(source, context, { filename: "studentLearningSync.js" });
    return {
        sync: window.StudentLearningSync, events, timers, intervals, profile, identityCalls,
        setEntitlement(value) { entitlement = value; },
        emit: eventManager.emit.bind(eventManager)
    };
}

async function testMissingVerifiedEntitlementIsVisibleAndNeverScheduled() {
    const harness = createHarness({ validEntitlement: false });
    await Promise.resolve();
    assert.equal(harness.timers.size, 0, "startup without entitlement must not queue a sync");
    assert.equal(harness.intervals.length, 0, "sync must not install a polling interval");
    harness.emit("activityFinished", {});
    harness.emit("remoteEntitlementSelectionComplete", { active: false });
    assert.equal(harness.timers.size, 0, "events without entitlement must not queue a sync");

    await assert.rejects(harness.sync.syncNow(), /مجوز آنلاین/);
    const status = harness.sync.getStatus();
    assert.equal(status.state, "error");
    assert.match(status.message, /مجوز آنلاین/);
    assert.ok(harness.events.some(event =>
        event.name === "studentLearningSyncStatus" && event.value.state === "error"));
}

async function testEntitlementReadySchedulesAndProfileSwitchCancels() {
    const harness = createHarness({ validEntitlement: false });
    await Promise.resolve();
    harness.setEntitlement(true);
    harness.emit("remoteEntitlementSelectionComplete", {
        active: true, studentId: harness.profile.studentId, gradeId: harness.profile.grade
    });
    assert.equal(harness.timers.size, 1, "verified entitlement should schedule one sync");

    harness.emit("profileChanged", { studentId: "another-student" });
    assert.equal(harness.timers.size, 0, "profile change must cancel pending sync until revalidation");

    harness.setEntitlement(false);
    harness.emit("remoteEntitlementSelectionComplete", { active: false });
    assert.equal(harness.timers.size, 0, "unlicensed profile must remain unscheduled");

    harness.setEntitlement(true);
    harness.emit("remoteEntitlementSelectionComplete", {
        active: true, studentId: harness.profile.studentId, gradeId: harness.profile.grade
    });
    assert.equal(harness.timers.size, 1, "successful entitlement revalidation should schedule sync");
}

async function testSuccessfulFirstSyncExposesConfirmedRevision() {
    const harness = createHarness({ validEntitlement: true });
    await Promise.resolve();
    const result = await harness.sync.syncNow();
    const status = harness.sync.getStatus();
    assert.equal(result.revision, 1);
    assert.equal(status.state, "synced");
    assert.equal(status.details.revision, 1);
    assert.ok(harness.events.some(event =>
        event.name === "studentLearningSyncStatus" && event.value.state === "synced"));
}

async function testGoogleIdentitySyncStillUsesVerifiedEntitlement() {
    const harness = createHarness({ validEntitlement: true, identityAuthenticated: true });
    const result = await harness.sync.syncNow();
    assert.equal(result.revision, 1);
    assert.deepEqual(harness.identityCalls.map(call => call.action), ["pull", "push"]);
    assert.ok(harness.identityCalls.every(call =>
        call.studentId === harness.profile.studentId && call.gradeId === harness.profile.grade));
}

async function testGoogleIdentityCannotBypassEntitlementGate() {
    const harness = createHarness({ validEntitlement: false, identityAuthenticated: true });
    await assert.rejects(harness.sync.syncNow(), /مجوز آنلاین/);
    assert.equal(harness.identityCalls.length, 0,
        "Google identity alone must never bypass the verified device entitlement gate.");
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
    await testMissingVerifiedEntitlementIsVisibleAndNeverScheduled();
    await testEntitlementReadySchedulesAndProfileSwitchCancels();
    await testSuccessfulFirstSyncExposesConfirmedRevision();
    await testGoogleIdentitySyncStillUsesVerifiedEntitlement();
    await testGoogleIdentityCannotBypassEntitlementGate();
    await testGoogleIdentityCannotSyncAnotherProfile();
    testDailyStreakStatusMergesMonotonically();
    console.log("PASS: no background sync is scheduled without a verified profile entitlement");
    console.log("PASS: matching Google identity keeps its identity sync path after entitlement verification");
    console.log("PASS: Google identity alone cannot bypass the signed entitlement gate");
    console.log("PASS: mismatched Google identity cannot sync another active profile");
    console.log("PASS: entitlement readiness schedules sync and profile changes cancel pending work");
    console.log("PASS: successful sync exposes only the server-confirmed revision");
    console.log("PASS: daily streak status and completion timestamp merge monotonically");
    console.log("RESULT: student learning sync diagnostics tests passed.");
})().catch(error => {
    console.error("FAIL:", error);
    process.exitCode = 1;
});
