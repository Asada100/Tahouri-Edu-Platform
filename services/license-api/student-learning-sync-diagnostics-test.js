"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../../engine/core/studentLearningSync.js"), "utf8");

function createHarness({ validEntitlement }) {
    const events = [];
    const listeners = new Map();
    const storage = new Map();
    const timers = new Map();
    const intervals = [];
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
        sync: window.StudentLearningSync, events, timers, intervals, profile,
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

(async () => {
    await testMissingVerifiedEntitlementIsVisibleAndNeverScheduled();
    await testEntitlementReadySchedulesAndProfileSwitchCancels();
    await testSuccessfulFirstSyncExposesConfirmedRevision();
    testDailyStreakStatusMergesMonotonically();
    console.log("PASS: no background sync is scheduled without a verified profile entitlement");
    console.log("PASS: entitlement readiness schedules sync and profile changes cancel pending work");
    console.log("PASS: successful sync exposes only the server-confirmed revision");
    console.log("PASS: daily streak status and completion timestamp merge monotonically");
    console.log("RESULT: student learning sync diagnostics tests passed.");
})().catch(error => {
    console.error("FAIL:", error);
    process.exitCode = 1;
});
