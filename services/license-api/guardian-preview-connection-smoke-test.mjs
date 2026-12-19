// Live smoke test for the dedicated Guardian/License preview and isolated Guardian D1 lifecycle.
import assert from "node:assert/strict";

const previewOrigin = "https://b0cae98c.tahouri-pr141-isolated-preview.pages.dev";
const licenseApi = "https://tahouri-pr141-legacy-migration-e2e-20261122.asadtahouri1986.workers.dev/api";
const guardianApi = "https://tahouri-guardian-rsa-e2e-20261216.asadtahouri1986.workers.dev/api";

async function fetchWithRetry(url, options = {}, attempts = 12) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(url, { ...options, redirect: "error", cache: "no-store" });
      if (response.status < 500) return response;
      lastError = new Error(`HTTP ${response.status} from ${url}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  throw lastError || new Error(`Unable to fetch ${url}`);
}

const indexResponse = await fetchWithRetry(previewOrigin + "/");
assert.equal(indexResponse.status, 200, "isolated Pages preview must load");
const indexHtml = await indexResponse.text();
const configTag = indexHtml.match(/<script[^>]*guardianPreviewConfig[^>]*>/)?.[0] || "MISSING";
console.log("PREVIEW_CONFIG_TAG:", configTag);
assert.match(indexHtml, /guardianPreviewConfig\.js\?v=1\.2/, "preview must load the cache-busted config");

const configResponse = await fetchWithRetry(previewOrigin + "/engine/core/guardianPreviewConfig.js?v=1.2");
assert.equal(configResponse.status, 200, "preview config asset must load");
const configSource = await configResponse.text();
assert.match(configSource, /mode:\s*"pr141-isolated-test"/);
assert.match(configSource, /tahouri-pr141-legacy-migration-e2e-20261122\.asadtahouri1986\.workers\.dev\/api/);
assert.match(configSource, /tahouri-guardian-rsa-e2e-20261216\.asadtahouri1986\.workers\.dev\/api/);
assert.match(configSource, /publicKeyPem:\s*""/, "test worker public key must be discovered, not pinned to production");

const licenseHealthResponse = await fetchWithRetry(licenseApi + "/health", {
  headers: { Origin: previewOrigin }
});
assert.equal(licenseHealthResponse.status, 200, "isolated License Worker health must be ready");
assert.equal(licenseHealthResponse.headers.get("access-control-allow-origin"), previewOrigin);
const licenseHealth = await licenseHealthResponse.json();
assert.equal(licenseHealth.ok, true);
assert.equal(licenseHealth.database, "connected");
assert.equal(licenseHealth.capabilities?.licenseActivation, true);

const publicKeyResponse = await fetchWithRetry(licenseApi + "/public-key", {
  headers: { Origin: previewOrigin }
});
assert.equal(publicKeyResponse.status, 200, "isolated License Worker must expose its own public key");
assert.equal(publicKeyResponse.headers.get("access-control-allow-origin"), previewOrigin);
const publicKey = await publicKeyResponse.json();
assert.match(publicKey.publicKeyPem || "", /BEGIN PUBLIC KEY/);

async function assertPreflight(api, path, label) {
  const response = await fetchWithRetry(api + path, {
    method: "OPTIONS",
    headers: {
      Origin: previewOrigin,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type"
    }
  });
  assert.equal(response.status, 204, label + " preflight must be accepted");
  assert.equal(response.headers.get("access-control-allow-origin"), previewOrigin);
  assert.match(response.headers.get("access-control-allow-methods") || "", /POST/);
  assert.match(response.headers.get("access-control-allow-headers") || "", /content-type/i);
}

await assertPreflight(licenseApi, "/licenses/activate", "License API");
await assertPreflight(guardianApi, "/students/guardian-link-requests/challenge", "Guardian API");

const guardianUnauthenticated = await fetchWithRetry(guardianApi + "/guardians/students", {
  headers: { Origin: previewOrigin }
});
assert.equal(guardianUnauthenticated.status, 401, "Guardian API route must respond and deny an unauthenticated session");
assert.equal(guardianUnauthenticated.headers.get("access-control-allow-origin"), previewOrigin);

// Exercise the deployed Guardian API and its isolated D1 database end-to-end.
// The runner creates synthetic records only and removes them in its finally block.
const guardianE2EUrl = guardianApi.slice(0, -4) +
  "/__e2e/guardian-rsa-20261216-7f6d8b2e4a1c9f03";
const guardianE2EResponse = await fetchWithRetry(guardianE2EUrl);
assert.equal(guardianE2EResponse.status, 200, "deployed Guardian RSA E2E runner must complete");
const guardianE2E = await guardianE2EResponse.json();
assert.equal(guardianE2E.ok, true, "deployed Guardian RSA E2E lifecycle must pass");
assert.ok(Array.isArray(guardianE2E.tests) && guardianE2E.tests.length >= 10);
assert.ok(guardianE2E.tests.every(test => test.result === "PASS"),
  "every deployed Guardian RSA lifecycle assertion must pass");



console.log("PASS: deployed Pages preview config, isolated License Worker health/public key/CORS, and Guardian Worker CORS are aligned.");
