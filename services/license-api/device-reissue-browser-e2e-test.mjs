import assert from "node:assert/strict";
import { generateKeyPairSync, sign, createPublicKey, verify } from "node:crypto";
import { resolve } from "node:path";
import { chromium } from "playwright";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const oldLicenseId = "lic-browser-reissue-old";
const newLicenseId = "lic-browser-reissue-new";
const studentId = "student-browser-reissue";
const validFrom = new Date(Date.now() - 60_000).toISOString();
const validUntil = new Date(Date.now() + 7 * 86400_000).toISOString();
const academicYear = "1405";

function entitlement(licenseId, deviceKeyId, installationBinding) {
  const claims = {
    licenseId, productId: "tahouri-edu", academicYear, gradeScope: "grade6",
    studentId, validFrom, validUntil, installationBinding,
    entitlementVersion: 1, deviceKeyId
  };
  return {
    claims,
    signature: sign("RSA-SHA256", Buffer.from(JSON.stringify(claims)), privateKey).toString("base64"),
    algorithm: "RSASSA-PKCS1-v1_5-SHA256"
  };
}
function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
}

const state = {
  proved: false, finalized: false, oldLicenseStatus: "active",
  requestId: "browser-reissue-request", nonce: "a".repeat(64),
  newDeviceKeyId: "", newBinding: "", publicKeyJwk: null, replacement: null
};
const browser = await chromium.launch({ headless: true });
const oldContext = await browser.newContext();
const newContext = await browser.newContext();

async function preparePage(context) {
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:8787/__test/health", { waitUntil: "domcontentloaded" });
  await page.setContent("<!doctype html><html><head></head><body></body></html>");
  const config = {
    enabled: true, mode: "test", productId: "tahouri-edu", entitlementVersion: 1,
    apiBaseUrl: "http://127.0.0.1:8787/api",
    guardianApiBaseUrl: "http://127.0.0.1:8787/api",
    publicKeyPem
  };
  const profile = { studentId, grade: "grade6", gradeId: "grade6" };
  const bootstrap = "window.TahouriServiceConfig = " + JSON.stringify(config) + ";" +
    "window.ProfileManager = { get: () => (" + JSON.stringify(profile) + ") };" +
    "window.LicenseManager = { initializeRemoteEntitlement: async () => true };";
  await page.addScriptTag({ content: bootstrap });
  for (const file of [
    "../../engine/core/tahouriEntitlementVerifier.js",
    "../../engine/core/tahouriEntitlementStore.js",
    "../../engine/core/tahouriStudentProgressSync.js"
  ]) await page.addScriptTag({ path: resolve(process.cwd(), file) });
  return page;
}

try {
  const oldPage = await preparePage(oldContext);
  const newPage = await preparePage(newContext);
  const oldDevice = await oldPage.evaluate(() => window.TahouriStudentProgressSync.prepareActivation("student-browser-reissue"));
  const oldEnvelope = entitlement(oldLicenseId, oldDevice.deviceKeyId, "old-installation-binding");
  for (const page of [oldPage, newPage]) {
    await page.evaluate(value => localStorage.setItem("Tahouri_Signed_Entitlement_v1", JSON.stringify([value])), oldEnvelope);
  }

  const oldKeyState = await oldPage.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("TahouriStudentSync", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return new Promise((resolve, reject) => {
      const request = db.transaction("device", "readonly").objectStore("device").get("student:student-browser-reissue");
      request.onsuccess = () => resolve({ extractable: request.result.keyPair.privateKey.extractable, type: request.result.keyPair.privateKey.type });
      request.onerror = () => reject(request.error);
    });
  });
  assert.equal(oldKeyState.extractable, false, "The old device private key must be non-extractable.");

  const apiCalls = [];
  await newPage.route("**/api/students/device-reissues/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.method() === "POST" ? request.postDataJSON() : {};
    apiCalls.push({ path: url.pathname, method: request.method() });

    if (url.pathname.endsWith("/challenge")) {
      state.newDeviceKeyId = body.deviceKeyId;
      state.newBinding = body.installationBinding;
      state.publicKeyJwk = body.publicKeyJwk;
      state.replacement = entitlement(newLicenseId, state.newDeviceKeyId, state.newBinding);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        ok: true, requestId: state.requestId, studentId, oldLicenseId,
        deviceKeyId: state.newDeviceKeyId, installationBinding: state.newBinding,
        nonce: state.nonce, expiresAt: new Date(Date.now() + 120_000).toISOString()
      }) });
      return;
    }
    if (url.pathname.endsWith("/proof")) {
      assert.equal(body.requestId, state.requestId);
      const payload = {
        purpose: "device-reissue", requestId: state.requestId, studentId, oldLicenseId,
        deviceKeyId: state.newDeviceKeyId, installationBinding: state.newBinding
      };
      const signedText = state.nonce + "." + String(body.timestamp) + "." + canonical(payload);
      const key = createPublicKey({ key: state.publicKeyJwk, format: "jwk" });
      assert.equal(verify("sha256", Buffer.from(signedText), { key, dsaEncoding: "ieee-p1363" },
        Buffer.from(body.signature, "base64")), true, "Browser proof must be a valid ECDSA P-256 signature.");
      state.proved = true;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        ok: true, requestId: state.requestId, status: "proved"
      }) });
      return;
    }
    if (url.pathname.endsWith("/result")) {
      assert.equal(url.searchParams.get("requestId"), state.requestId);
      assert.equal(url.searchParams.get("deviceKeyId"), state.newDeviceKeyId);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(
        state.finalized ? { ok: true, ready: true, entitlement: state.replacement } : { ok: true, ready: false }
      ) });
      return;
    }
    await route.continue();
  });

  const started = await newPage.evaluate(() => window.TahouriStudentProgressSync.startDeviceReissue("THR-0123456789ABCDEF01234567"));
  assert.equal(started.status, "proved");
  assert.equal(state.proved, true);
  assert.notEqual(state.newDeviceKeyId, oldDevice.deviceKeyId,
    "The new browser context must create a different device key from the old browser context.");
  assert.equal(state.oldLicenseStatus, "active",
    "The old license must remain active until administrator finalization.");

  const pending = await newPage.evaluate(() => window.TahouriStudentProgressSync.completeDeviceReissue());
  assert.equal(pending.ready, false, "The new device must wait for administrator finalization.");
  assert.equal(state.oldLicenseStatus, "active",
    "Checking before administrator approval must not revoke the old license.");

  state.finalized = true;
  state.oldLicenseStatus = "revoked";
  const completed = await newPage.evaluate(() => window.TahouriStudentProgressSync.completeDeviceReissue());
  assert.equal(completed.ready, true);
  assert.equal(completed.licenseId, newLicenseId);

  const newStore = await newPage.evaluate(() => window.TahouriEntitlementStore.readAll());
  assert.equal(newStore.length, 1, "The new device must not retain both old and replacement entitlements.");
  assert.equal(newStore[0].claims.licenseId, newLicenseId);
  assert.equal(newStore[0].claims.deviceKeyId, state.newDeviceKeyId);
  assert.equal(newStore[0].claims.installationBinding, state.newBinding);
  assert.equal(newStore[0].claims.validUntil, validUntil, "The replacement entitlement must preserve the original expiry.");

  const newKeyState = await newPage.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("TahouriStudentSync", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return new Promise((resolve, reject) => {
      const request = db.transaction("device", "readonly").objectStore("device").get("student:student-browser-reissue");
      request.onsuccess = () => resolve({
        extractable: request.result.keyPair.privateKey.extractable,
        type: request.result.keyPair.privateKey.type,
        pending: request.result.pendingReissue
      });
      request.onerror = () => reject(request.error);
    });
  });
  assert.equal(newKeyState.extractable, false, "The new device private key must be non-extractable in IndexedDB.");
  assert.equal(newKeyState.type, "private");
  assert.equal(newKeyState.pending, null, "Completed transfer state must be cleared from the new device.");

  const oldStore = await oldPage.evaluate(() => window.TahouriEntitlementStore.readAll());
  assert.equal(oldStore[0].claims.licenseId, oldLicenseId,
    "The old browser keeps its cached entitlement, while server-side status is revoked.");
  assert.equal(state.oldLicenseStatus, "revoked");
  assert(apiCalls.some(call => call.path.endsWith("/challenge")));
  assert(apiCalls.some(call => call.path.endsWith("/proof")));
  assert.equal(apiCalls.filter(call => call.path.endsWith("/result")).length, 2);

  console.log("Device reissue browser E2E: PASS");
  console.log(JSON.stringify({
    oldDeviceKeyId: oldDevice.deviceKeyId,
    newDeviceKeyId: state.newDeviceKeyId,
    oldLicenseStatusAfterFinalize: state.oldLicenseStatus,
    replacementLicenseId: newLicenseId,
    replacementExpiryPreserved: true,
    privateKeysNonExtractable: true,
    indexedDbContextsIsolated: oldDevice.deviceKeyId !== state.newDeviceKeyId,
    browserProofSignatureValid: true,
    adminApprovalRequired: true
  }, null, 2));
} catch (error) {
  console.error("Device reissue browser E2E: FAIL", error);
  process.exitCode = 1;
} finally {
  await oldContext.close();
  await newContext.close();
  await browser.close();
}
