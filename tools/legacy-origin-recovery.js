/* Tahouri PR141 legacy-origin recovery bootstrap.
 * Runs only inside the original Pages origin. It never creates device keys,
 * clears storage, changes device slots, or writes to D1.
 */
(function () {
  "use strict";

  const LEGACY_ORIGIN = "https://d3213568.tahouri-pr141-isolated-preview.pages.dev";
  const ASSET_BASE = "https://implementation-one-phone-one-pc.tahouri-pr141-isolated-preview.pages.dev";
  const EXPECTED_API = "https://tahouri-pr141-legacy-migration-e2e-20261122.asadtahouri1986.workers.dev/api";
  const RUN_KEY = "__tahouriPr141LegacyRecoveryRunning";

  function report(message) {
    try { window.alert(message); } catch (_) {}
  }

  function stop(message) {
    try { delete window[RUN_KEY]; } catch (_) { window[RUN_KEY] = false; }
    report(message);
  }

  if (window.location.origin !== LEGACY_ORIGIN) {
    report("این ابزار فقط برای نشانی قدیمی و اصلی دستگاه طراحی شده است. هیچ تغییری انجام نشد.");
    return;
  }
  if (window[RUN_KEY]) {
    report("فرایند بازیابی از قبل در حال اجراست.");
    return;
  }
  if (!window.confirm(
    "بازیابی امن مجوز روی همین رایانه انجام شود؟\n\n" +
    "فقط کلید موجود خوانده و با آن امضا می‌شود. کلید تازه ساخته نمی‌شود، " +
    "اطلاعات مرورگر پاک نمی‌شود و جایگاه دستگاه تغییر نمی‌کند."
  )) return;

  window[RUN_KEY] = true;

  function loadScript(path) {
    return new Promise(function (resolve, reject) {
      const script = document.createElement("script");
      script.src = ASSET_BASE + path;
      script.async = false;
      script.onload = function () { resolve(); };
      script.onerror = function () { reject(new Error("بارگذاری فایل امن بازیابی ناموفق بود.")); };
      document.head.appendChild(script);
    });
  }

  async function fingerprint(publicKeyPem) {
    const encoded = String(publicKeyPem || "")
      .replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\s/g, "");
    const der = Uint8Array.from(atob(encoded), function (ch) { return ch.charCodeAt(0); });
    const digest = await crypto.subtle.digest("SHA-256", der);
    return Array.from(new Uint8Array(digest), function (b) {
      return b.toString(16).padStart(2, "0");
    }).join("");
  }

  async function run() {
    if (!window.ProfileManager || typeof window.ProfileManager.get !== "function" ||
        !window.TahouriStudentIdentity ||
        typeof window.TahouriStudentIdentity.getSessionToken !== "function" ||
        !window.TahouriEntitlementStore ||
        typeof window.TahouriEntitlementStore.write !== "function" ||
        !window.TahouriEntitlementVerifier ||
        typeof window.TahouriEntitlementVerifier.verifyEnvelope !== "function" ||
        !window.LicenseManager ||
        typeof window.LicenseManager.initializeRemoteEntitlement !== "function") {
      throw new Error("اجزای لازم برنامه در این صفحه آماده نیستند. هیچ داده‌ای تغییر نکرد.");
    }

    const profile = window.ProfileManager.get();
    const studentId = String(profile && profile.studentId || "").trim();
    const gradeId = String(profile && (profile.grade || profile.gradeId) || "").trim();
    if (!studentId || !gradeId) throw new Error("پروفایل دانش‌آموز فعال پیدا نشد.");

    const sessionToken = window.TahouriStudentIdentity.getSessionToken();
    if (!sessionToken) throw new Error("نشست ورود دانش‌آموز معتبر یا در دسترس نیست.");

    const config = window.TahouriServiceConfig || {};
    let apiUrl;
    try { apiUrl = new URL(config.apiBaseUrl); }
    catch (_) { throw new Error("نشانی سرویس آزمایشی معتبر نیست."); }
    if (config.enabled !== true ||
        apiUrl.origin + apiUrl.pathname.replace(/\/$/, "") !== EXPECTED_API) {
      throw new Error("تنظیمات سرویس با محیط آزمایشی PR141 تطبیق ندارد؛ درخواست متوقف شد.");
    }

    if (/Android|iPhone|iPod|Mobile|Windows Phone/i.test(navigator.userAgent || "")) {
      throw new Error("این بازیابی برای رایانه تعریف شده است؛ از این دستگاه درخواست ارسال نشد.");
    }

    await loadScript("/engine/core/tahouriDeviceIdentity.js?legacy-recovery=20261215");
    await loadScript("/engine/core/tahouriLicenseClient.js?legacy-recovery=20261215");

    if (!window.TahouriDeviceIdentity ||
        typeof window.TahouriDeviceIdentity.getExisting !== "function" ||
        typeof window.TahouriDeviceIdentity.sign !== "function" ||
        !window.TahouriLicenseClient ||
        typeof window.TahouriLicenseClient.recoverIdentityBoundDeviceEntitlement !== "function") {
      throw new Error("نسخه امن هویت دستگاه یا سرویس بازیابی بارگذاری نشد.");
    }

    const identity = await window.TahouriDeviceIdentity.getExisting();
    if (!identity || !identity.installationId || !identity.publicKey) {
      throw new Error("کلید قبلی دستگاه در مبدأ اصلی پیدا نشد؛ برای جلوگیری از ساخت کلید تازه متوقف شد.");
    }

    const response = await window.TahouriLicenseClient.recoverIdentityBoundDeviceEntitlement(gradeId);
    if (!response || response.ok !== true || response.valid !== true || !response.entitlement) {
      throw new Error("سرویس، مجوز قابل‌بازیابی برای همین هویت دستگاه تأیید نکرد.");
    }

    const verification = await window.TahouriEntitlementVerifier.verifyEnvelope(response.entitlement);
    if (!verification || verification.valid !== true || !verification.claims) {
      throw new Error("امضای مجوز بازیابی‌شده معتبر نیست؛ چیزی ذخیره نشد.");
    }

    const claims = verification.claims;
    const keyFingerprint = await fingerprint(identity.publicKey);
    const currentProfile = window.ProfileManager.get();
    if (!currentProfile ||
        String(currentProfile.studentId || "").trim() !== studentId ||
        String(currentProfile.grade || currentProfile.gradeId || "").trim() !== gradeId ||
        String(claims.studentId || "").trim() !== studentId ||
        String(claims.gradeScope || "").trim() !== gradeId ||
        String(claims.installationBinding || "").trim() !== identity.installationId ||
        String(claims.deviceType || "").trim() !== "computer" ||
        String(claims.deviceKeyFingerprint || "").trim() !== keyFingerprint) {
      throw new Error("مجوز با دانش‌آموز، پایه یا کلید همین رایانه تطبیق ندارد؛ چیزی ذخیره نشد.");
    }

    const validFrom = Date.parse(claims.validFrom || "");
    const validUntil = Date.parse(claims.validUntil || "");
    const leaseUntil = Date.parse(claims.offlineLeaseExpiresAt || "");
    if (!Number.isFinite(validFrom) || !Number.isFinite(validUntil) ||
        validFrom > Date.now() || validUntil <= Date.now() ||
        !Number.isFinite(leaseUntil) || leaseUntil <= Date.now()) {
      throw new Error("بازه اعتبار مجوز بازیابی‌شده معتبر نیست؛ چیزی ذخیره نشد.");
    }

    if (!window.TahouriEntitlementStore.write(response.entitlement)) {
      throw new Error("ذخیره امن مجوز انجام نشد.");
    }

    const selected = await window.LicenseManager.initializeRemoteEntitlement();
    if (selected !== true) {
      throw new Error("مجوز امضاشده ذخیره و بررسی اولیه شد، اما برنامه هنوز آن را برای پروفایل فعال انتخاب نکرد. داده‌ای پاک نشد.");
    }

    window.isCurrentProfileActivated = function (requestedGrade) {
      const active = window.ProfileManager && window.ProfileManager.get
        ? window.ProfileManager.get() : null;
      const activeStudentId = String(active && active.studentId || "").trim();
      return Boolean(activeStudentId && requestedGrade &&
        window.LicenseManager &&
        typeof window.LicenseManager.isProfileActivated === "function" &&
        window.LicenseManager.isProfileActivated(activeStudentId, requestedGrade) === true);
    };

    if (window.ActivationGate && typeof window.ActivationGate.open === "function") {
      window.ActivationGate.open();
    }

    stop("بازیابی مجوز با موفقیت انجام شد. کلید قبلی همین رایانه حفظ شد و مجوز امضاشده برای پروفایل فعال انتخاب شد.");
  }

  run().catch(function (error) {
    console.error("Tahouri PR141 legacy-origin recovery:", error);
    stop(error && error.message
      ? error.message
      : "بازیابی انجام نشد. هیچ کلید یا جایگاه دستگاهی بازنشانی نشد.");
  });
})();