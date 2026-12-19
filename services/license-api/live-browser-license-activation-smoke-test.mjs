import assert from "node:assert/strict";
import { chromium } from "playwright";

const previewOrigin = "https://integration-guardian-rsa-uni.tahouri-pr141-isolated-preview.pages.dev";
const apiBaseUrl = "https://tahouri-pr141-legacy-migration-e2e-20261122.asadtahouri1986.workers.dev/api";
const fixture = {
  code: "THR-GRADE2-1405-6F2A9C8D1B4E7A3C5D6F8B0A",
  studentId: "browser-e2e-activation-20261219-01",
  gradeId: "grade2"
};

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    ignoreHTTPSErrors: false
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));

  const response = await page.goto(previewOrigin + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
  assert.equal(response?.status(), 200, "isolated Pages preview must load in Chromium");

  await page.waitForFunction(
    expectedApi => Boolean(
      window.TahouriDeviceIdentity &&
      window.TahouriLicenseClient &&
      window.TahouriEntitlementVerifier &&
      window.TahouriEntitlementStore &&
      window.TahouriServiceConfig &&
      window.TahouriServiceConfig.mode === "pr141-isolated-test" &&
      window.TahouriServiceConfig.apiBaseUrl === expectedApi
    ),
    apiBaseUrl,
    { timeout: 45000 }
  );

  const result = await page.evaluate(async input => {
    const identity = await window.TahouriDeviceIdentity.getOrCreate();
    const activation = await window.TahouriLicenseClient.activate({
      code: input.code,
      studentId: input.studentId,
      gradeId: input.gradeId
    });
    if (!activation || activation.valid !== true || !activation.entitlement) {
      throw new Error("Live Worker did not return a signed activation entitlement.");
    }

    const verification = await window.TahouriEntitlementVerifier.verifyEnvelope(activation.entitlement);
    if (!verification || !verification.valid || !verification.claims) {
      throw new Error("The live Worker entitlement failed browser-side RSA verification.");
    }

    const claims = verification.claims;
    if (claims.studentId !== input.studentId ||
        claims.gradeScope !== input.gradeId ||
        claims.installationBinding !== identity.installationId ||
        claims.deviceType !== "computer") {
      throw new Error("Signed entitlement does not match the synthetic profile and browser identity.");
    }

    if (!window.TahouriEntitlementStore.write(activation.entitlement)) {
      throw new Error("The signed entitlement could not be stored in the browser.");
    }

    const stored = window.TahouriEntitlementStore.readAll()
      .find(item => item?.claims?.licenseId === claims.licenseId);
    if (!stored) throw new Error("The verified entitlement was not found in browser storage.");

    return {
      licenseId: claims.licenseId,
      studentId: claims.studentId,
      gradeId: claims.gradeScope,
      deviceType: claims.deviceType,
      installationBindingMatches: claims.installationBinding === identity.installationId,
      browserStorageVerified: true,
      signedEntitlementVerified: true
    };
  }, fixture);

  assert.equal(result.studentId, fixture.studentId);
  assert.equal(result.gradeId, fixture.gradeId);
  assert.equal(result.deviceType, "computer");
  assert.equal(result.installationBindingMatches, true);
  assert.equal(result.browserStorageVerified, true);
  assert.equal(result.signedEntitlementVerified, true);

  console.log("PASS: real Chromium IndexedDB/WebCrypto identity activated a synthetic profile through the deployed License Worker; browser verified and stored the RSA-signed entitlement.");
  console.log(JSON.stringify(result));
  if (pageErrors.length) console.log("Browser page warnings:", JSON.stringify(pageErrors));
  await context.close();
} finally {
  await browser.close();
}
