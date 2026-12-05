import assert from "node:assert/strict";

const apiOrigin = "https://tahouri-guardian-e2e-isolated-20261205.asadtahouri1986.workers.dev";
const apiBase = apiOrigin + "/api";
const studentOrigin = "https://tahouri-student-e2e-isolated-20261205.asadtahouri1986.workers.dev";
const guardianOrigin = "https://tahouri-guardian-portal-e2e-20261205.asadtahouri1986.workers.dev";
const expectedCommit = "83744ddb06ae43a050a77c2a4b53582b8b288105";

async function request(url, init = {}) {
  const response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(15000) });
  return response;
}

for (const origin of [studentOrigin, guardianOrigin]) {
  const response = await request(apiBase + "/health", { headers: { Origin: origin } });
  const healthBody = await response.text();
  assert.equal(response.status, 200, `API health must respond for ${origin}; HTTP ${response.status}: ${healthBody}`);
  assert.equal(response.headers.get("access-control-allow-origin"), origin,
    `API CORS must explicitly allow ${origin}.`);
  assert.equal(response.headers.get("access-control-allow-credentials"), "true");
  const health = JSON.parse(healthBody);
  assert.equal(health.status, "healthy");
  assert.equal(health.database, "connected");
  assert.equal(health.schemaVersion, 12);
}

for (const [origin, path] of [
  [studentOrigin, "/students/guardian-link-requests/challenge"],
  [guardianOrigin, "/guardians/link-requests"]
]) {
  const response = await request(apiBase + path, {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type,authorization"
    }
  });
  assert.equal(response.status, 204, `CORS preflight must pass for ${path}.`);
  assert.equal(response.headers.get("access-control-allow-origin"), origin);
}

const publicKeyResponse = await request(apiBase + "/public-key", { headers: { Origin: studentOrigin } });
assert.equal(publicKeyResponse.status, 200);
const publicKey = await publicKeyResponse.json();
assert.match(publicKey.publicKeyPem, /BEGIN PUBLIC KEY/,
  "Isolated API must publish its independent public signing key.");

const studentHead = await request(studentOrigin + "/", { method: "HEAD" });
assert.equal(studentHead.status, 200);
assert.equal(studentHead.headers.get("x-tahouri-preview-commit"), expectedCommit,
  "Student app proxy must serve the tested PR source.");
const studentPage = await request(studentOrigin + "/");
const studentPageBody = await studentPage.text();
assert.equal(studentPage.status, 200,
  `Student app GET must return HTTP 200; received ${studentPage.status}: ${studentPageBody.slice(0, 1200)}`);
assert.match(studentPageBody, /TAHOURI_LICENSE_API_BASE_URL/);
assert.match(studentPageBody, /TAHOURI_GUARDIAN_API_BASE_URL/);
assert.match(studentPageBody, /TAHOURI_LICENSE_PUBLIC_KEY_PEM/,
  "Student app must receive the isolated API URL and matching public key at runtime.");
assert.match(studentPageBody, /engine\\/ui\\/guardianLinkApproval\\.js/);

const guardianHealth = await request(guardianOrigin + "/health");
assert.equal(guardianHealth.status, 200);
assert.equal((await guardianHealth.json()).ok, true);
const guardianPage = await request(guardianOrigin + "/");
assert.equal(guardianPage.status, 200);
assert.match(await guardianPage.text(), /درگاه والدین طهوری/);
const guardianApp = await request(guardianOrigin + "/app.js");
assert.equal(guardianApp.status, 200);
const guardianJs = await guardianApp.text();
assert.match(guardianJs, /tahouri-guardian-e2e-isolated-20261205\\.asadtahouri1986\\.workers\\.dev\\/api\\/guardians\\//);
assert.match(guardianJs, /link-requests/);
assert.doesNotMatch(guardianJs, /invitations\\/accept/,
  "Guardian portal must not expose legacy invitation acceptance.");

console.log("PASS: isolated API/D1 health, both CORS origins, student public-key injection, PR source pin, and parent request route.");
