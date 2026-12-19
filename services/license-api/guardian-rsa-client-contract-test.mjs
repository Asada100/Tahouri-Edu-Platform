import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");
const [client, screen, approval, sync, home, config, worker, html] = await Promise.all([
  read("../../engine/core/guardianClient.js"),
  read("../../engine/ui/guardianScreen.js"),
  read("../../engine/ui/guardianLinkApproval.js"),
  read("../../engine/core/tahouriStudentProgressSync.js"),
  read("../../engine/ui/screen.js"),
  read("../../engine/core/tahouriServiceConfig.js"),
  read("./worker.js"),
  read("../../index.html")
]);

assert.match(client, /cfg\.guardianApiBaseUrl/);
assert.match(client, /Authorization\s*=\s*"Bearer "\s*\+\s*sessionToken/);
assert.match(client, /credentials:\s*"omit"/);
assert.doesNotMatch(client, /localStorage|sessionStorage|invitations\/accept/);
assert.match(client, /\/guardians\/students\//);
assert.match(screen, /guardianStudentId/);
assert.match(screen, /requestLink\(/);
assert.match(screen, /getStudentReport\(/);
assert.doesNotMatch(screen, /guardianInvitation|acceptInvitation/);
assert.match(sync, /TahouriDeviceIdentity\.sign\(JSON\.stringify\(proof\)\)/);
assert.match(sync, /guardianApiBaseUrl/);
assert.match(sync, /const base=String\(window\.TahouriServiceConfig\?\.guardianApiBaseUrl/);
assert.match(sync, /requestGuardian\("\/students\/guardian-link-requests\/challenge"/);
assert.match(sync, /getGuardianLinkRequests/);
assert.match(sync, /resolveGuardianLinkRequest/);
assert.match(sync, /purpose:action==="pending"\?"pending":"resolve"/);
assert.match(approval, /guardianLinkApprovalEnabled!==true/);
assert.match(approval, /resolveGuardianLinkRequest/);
assert.match(home, /id="guardianBtn"/);
assert.match(home, /TahouriGuardianLinkApproval\.renderHome\(\)/);
assert.match(config, /guardianApiBaseUrl:\s*""/);
assert.match(config, /guardianLinkApprovalEnabled:\s*false/);
assert.match(worker, /access-control-allow-headers": "Content-Type, Authorization"/);
assert.match(html, /engine\/core\/guardianClient\.js/);
assert.match(html, /engine\/ui\/guardianLinkApproval\.js/);

console.log("Guardian RSA client/UI contract: PASS (22 assertions)");

const previewConfig = await read("../../engine/core/guardianPreviewConfig.js");
assert.match(previewConfig, /tahouri-pr141-isolated-preview\.pages\.dev/);
assert.match(previewConfig, /guardianLinkApprovalEnabled:\s*true/);
assert.match(previewConfig, /tahouri-guardian-rsa-e2e-20261216\.asadtahouri1986\.workers\.dev\/api/);
assert.match(html, /engine\/core\/guardianPreviewConfig\.js/);
