import assert from "node:assert/strict";

const apiBase = "https://tahouri-guardian-preview-20261130.asadtahouri1986.workers.dev/api";
const studentOrigin = "https://tahouri-student-preview-20261203.asadtahouri1986.workers.dev";
const studentPreview = studentOrigin + "/";
const expectedCommit = "240ccbeba346155e83b30a1f0cea833b79f3b850";

const healthResponse = await fetch(apiBase + "/health", {
  headers: { Origin: studentOrigin },
  cache: "no-store"
});
assert.equal(healthResponse.status, 200, "Preview API health endpoint must be healthy.");
assert.equal(healthResponse.headers.get("access-control-allow-origin"), studentOrigin,
  "Student Preview must be explicitly allowed by API CORS.");
assert.equal(healthResponse.headers.get("access-control-allow-credentials"), "true");
const health = await healthResponse.json();
assert.equal(health.status, "healthy");
assert.equal(health.database, "connected");
assert.equal(health.schemaVersion, 12, "Preview D1 must have guardian link schema v12.");

const preflight = await fetch(apiBase + "/students/guardian-link-requests/challenge", {
  method: "OPTIONS",
  headers: {
    Origin: studentOrigin,
    "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "content-type"
  }
});
assert.equal(preflight.status, 204, "Student approval API CORS preflight must pass.");
assert.equal(preflight.headers.get("access-control-allow-origin"), studentOrigin);

const head = await fetch(studentPreview, { method: "HEAD", cache: "no-store" });
assert.equal(head.status, 200, "Student Preview host must serve the app.");
assert.equal(head.headers.get("x-tahouri-preview-commit"), expectedCommit,
  "Student Preview host must serve the tested source commit.");
const app = await fetch(studentPreview, { cache: "no-store" });
assert.equal(app.status, 200);
const html = await app.text();
assert.match(html, /engine\/ui\/guardianLinkApproval\.js/,
  "The single app must load the student guardian approval UI.");
assert.match(html, /engine\/ui\/guardianScreen\.js/,
  "The same app must load the guardian screen.");

console.log("PASS: live Preview API health, schema v12, Student Preview CORS, and single-app host source.");
