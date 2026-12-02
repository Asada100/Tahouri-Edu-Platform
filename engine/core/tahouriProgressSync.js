// Tahouri Progress Sync v1.0
// Sends profile-scoped aggregates and daily learning history with device proof.
(function () {
  "use strict";
  function apiBase() {
    const cfg = window.TahouriServiceConfig || {};
    if (!cfg.enabled || !cfg.progressSyncApiBaseUrl || cfg.progressSyncEnabled !== true) return "";
    return String(cfg.progressSyncApiBaseUrl).replace(/\/$/, "");
  }
  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function toBase64(bytes) {
    let binary = "";
    for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
    return btoa(binary);
  }
  async function digest(value) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
  }
  function buildSnapshot() {
    if (!window.StatisticsManager || !window.DailyLearningStreak || !window.ProfileManager) {
      throw new Error("داده‌های آموزشی برای همگام‌سازی آماده نیستند.");
    }
    const profile = ProfileManager.get();
    if (!profile?.studentId) throw new Error("پروفایل فعال دانش‌آموز پیدا نشد.");
    const stats = {
      overall: StatisticsManager.get(),
      subjects: StatisticsManager.getSubjects(),
      chapters: StatisticsManager.getChapters(),
      activities: StatisticsManager.getActivities()
    };
    const daily = DailyLearningStreak.test();
    const allDays = daily?.today && DailyLearningStreak.state?.days
      ? clone(DailyLearningStreak.state.days) : {};
    const recent = Object.keys(allDays).sort().slice(-30).reduce((out, key) => {
      out[key] = allDays[key];
      return out;
    }, {});
    const today = daily?.today?.date || new Date().toISOString().slice(0, 10);
    return {
      student: { gradeId: String(profile.grade || profile.gradeId || "") },
      statistics: stats,
      learning: {
        currentStreak: Number(daily.currentStreak || 0),
        bestStreak: Number(daily.bestStreak || 0),
        lastCompletedDate: daily.lastCompletedDate || null,
        recentDays: recent
      },
      generatedAt: new Date().toISOString()
    };
  }
  async function sync() {
    const base = apiBase();
    if (!base) return { skipped: true, reason: "sync_disabled_or_unconfigured" };
    if (!window.LicenseManager || !window.TahouriEntitlementVerifier ||
        !window.TahouriDeviceKeyStore) throw new Error("زیرساخت احراز هویت دستگاه آماده نیست.");
    const envelope = LicenseManager.getRemoteEntitlement();
    const verification = await TahouriEntitlementVerifier.verifyEnvelope(envelope);
    if (!verification?.valid || !verification.claims?.deviceKeyId) {
      throw new Error("مجوز معتبر و متصل به کلید دستگاه در دسترس نیست.");
    }
    const claims = verification.claims;
    const profile = ProfileManager.get();
    if (!profile || String(profile.studentId) !== String(claims.studentId)) {
      throw new Error("پروفایل فعال با مجوز امضاشده یکسان نیست.");
    }
    const privateKey = await TahouriDeviceKeyStore.getPrivateKey(claims.licenseId);
    if (!privateKey) throw new Error("کلید خصوصی این دستگاه پیدا نشد؛ همگام‌سازی متوقف شد.");
    const snapshot = buildSnapshot();
    const snapshotDate = new Date().toISOString().slice(0, 10);
    const snapshotId = "snap_" + (await digest(String(claims.studentId) + "|" + JSON.stringify(snapshot)));
    const signed = {
      snapshotId, schemaVersion: 1, snapshotDate,
      studentId: claims.studentId, licenseId: claims.licenseId, snapshot
    };
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" }, privateKey,
      new TextEncoder().encode(JSON.stringify(signed))
    );
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(base + "/students/progress", {
        method: "POST", credentials: "omit", cache: "no-store", signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entitlement: envelope, snapshotId, schemaVersion: 1, snapshotDate,
          snapshot, signature: toBase64(signature)
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || "ثبت گزارش آموزشی در سرور انجام نشد.");
      return result;
    } catch (error) {
      if (error.name === "AbortError") throw new Error("زمان همگام‌سازی گزارش به پایان رسید.");
      throw error;
    } finally { clearTimeout(timeout); }
  }
  window.TahouriProgressSync = Object.freeze({ sync });
  console.log("Tahouri Progress Sync Ready");
})();