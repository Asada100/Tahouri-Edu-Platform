import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read = path => readFile(new URL(path, import.meta.url), "utf8");
const worker = await read("./worker.js");
const migration = await read("./migrations/0011_student_sync_challenges.sql");
const guardianLinkMigration = await read("./migrations/0012_guardian_in_app_link_requests.sql");
const approvalClient = await read("../../engine/ui/guardianLinkApproval.js");
const client = await read("../../engine/core/tahouriStudentProgressSync.js");
const guardianClient = await read("../../engine/core/guardianClient.js");
const guardianScreen = await read("../../engine/ui/guardianScreen.js");
const lifecycle = await read("../../engine/activity/activityLifecycle.js");

assert.match(migration, /CREATE TABLE IF NOT EXISTS student_sync_challenges/);
assert.match(migration, /VALUES\(11,/);
assert.match(worker, /async function verifyStudentLicense/);
assert.match(worker, /LICENSE_PUBLIC_KEY_PEM/);
assert.match(worker, /async function studentDeviceRegister/);
assert.match(worker, /async function studentSyncChallenge/);
assert.match(worker, /async function studentProgressSync/);
assert.match(worker, /UPDATE student_sync_challenges SET used_at/);
assert.match(worker, /device_public_key_jwk AS publicKeyJwk/);
assert.match(worker, /INSERT INTO student_progress_snapshots\(snapshot_id,student_id,license_id,device_key_id/);
assert.match(worker, /l\.status='active' AND s\.status='active'/);
assert.match(worker, /async function guardianStudentReport/);
const syncHandler = worker.slice(worker.indexOf("async function studentProgressSync"), worker.indexOf("async function guardianStudentReport"));
assert.doesNotMatch(syncHandler, /b\.studentId/, "Student identity must be derived from the verified license, not request JSON.");
assert.match(client, /guardianApiBaseUrl/);
assert.match(client, /generateKey\(\{name:"ECDSA",namedCurve:"P-256"\},false/);
assert.match(client, /crypto\.subtle\.sign/);
assert.match(client, /indexedDB/);
assert.match(guardianClient, /getStudentReport/);
assert.match(guardianScreen, /مشاهده گزارش/);
assert.match(guardianScreen, /textContent/);
assert.match(lifecycle, /TahouriStudentProgressSync\.schedule/);
console.log("PASS: student progress sync security contract, schema, parent authorization, and lifecycle integration.");

assert.match(guardianLinkMigration, /CREATE TABLE guardian_link_requests/);
assert.match(guardianLinkMigration, /CREATE TABLE guardian_link_proof_challenges/);
assert.match(guardianLinkMigration, /VALUES\(12,/);
assert.match(worker, /createGuardianLinkRequest/);
assert.match(worker, /createGuardianLinkProofChallenge/);
assert.match(worker, /verifyGuardianLinkDeviceProof/);
assert.match(worker, /resolveStudentGuardianLinkRequest/);
assert.match(worker, /UPDATE guardian_link_proof_challenges SET used_at/);
assert.match(client, /getGuardianLinkRequests/);
assert.match(client, /resolveGuardianLinkRequest/);
assert.match(guardianClient, /requestLink/);
assert.match(guardianScreen, /guardianRequestLink/);
assert.doesNotMatch(guardianScreen, /guardianInvitation/,
  "Manual invitation token entry must not appear in the normal guardian UI.");
assert.match(approvalClient, /resolveGuardianLinkRequest/);
assert.match(approvalClient, /تأیید اتصال/);

assert.match(worker, /env\.STUDENT_PREVIEW_ORIGIN/, "Student Preview host must be an explicit allowed CORS origin.");

assert.match(worker, /schemaVersion >= 13/, "Preview health must fail closed until admin device reissue schema v13 is present.");
