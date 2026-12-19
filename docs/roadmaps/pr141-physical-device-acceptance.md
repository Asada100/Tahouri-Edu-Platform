# PR141 physical-device acceptance checklist

## Status

Automated browser, Worker HTTP, Guardian preview, entitlement, sync, and schema checks pass in isolated test environments. This checklist is for the remaining acceptance on one real phone and one real Windows computer. A physical-device test has **not** been performed by CI.

Preview under test:
- https://2ae67c2d.tahouri-pr141-isolated-preview.pages.dev/
- This hostname is configured for the isolated PR141 License Worker and isolated Guardian Worker.
- Never substitute the production GitHub Pages URL or Production Worker for this test.

## Mandatory preconditions

- [ ] Confirm the preview URL still loads the isolated test configuration.
- [ ] Provision a fresh synthetic student, grade/year, activation/license record, and eligible keyless legacy phone slot in the PR141 test D1.
- [ ] Ensure the test license has one available complementary computer slot.
- [ ] Use a synthetic test profile only. Do not use a real student's account, activation code, or learning records.
- [ ] Record the synthetic IDs and fixture creation time in the test report; never record private keys, OTPs, passwords, or full activation codes.
- [ ] Back up the test profile's learning data before migration.

**Current fixture state:** the synthetic records from prior automated runs were cleaned up and the D1 checks returned zero matching synthetic student/license/device-slot/challenge rows. A fresh fixture must be provisioned before the physical migration steps can be executed.

## A. Existing legacy phone → signed device entitlement

- [ ] Open the existing legacy installation on the test phone.
- [ ] Confirm the intended synthetic profile and grade are selected.
- [ ] Start the supervised online migration using the synthetic test account.
- [ ] Confirm the administrator identity/step-up and school-record attestation are required.
- [ ] Complete the phone proof-of-possession step.
- [ ] Confirm the migration returns a signed entitlement for the exact synthetic student, grade, academic year, phone installation, device slot, and key fingerprint.
- [ ] Reload the app and confirm the same phone remains activated without re-running migration.
- [ ] Attempt the same migration challenge a second time; it must be rejected as already used.
- [ ] Confirm no other profile becomes activated.

**Pass criteria:** one phone slot becomes bound to the phone's cryptographic key; the student/license records remain unchanged; the complementary computer slot remains available; the signed entitlement verifies after reload.

## B. Pair the Windows computer

- [ ] Open the isolated preview on the Windows computer.
- [ ] Authenticate the same synthetic student identity.
- [ ] Initiate the pairing request from the computer.
- [ ] Approve it from the already-bound phone.
- [ ] Confirm the approval is cryptographically bound to the intended computer key and installation.
- [ ] Reload both devices and confirm both retain their own device identities and valid entitlements.
- [ ] Attempt a third device; it must be rejected without evicting either approved device.

**Pass criteria:** exactly one phone and one Windows computer are bound; neither device can impersonate the other; the third device is denied.

## C. Profile isolation and learning-data portability

- [ ] Create two synthetic student profiles with clearly different progress, stars, locks, streaks, spelling records, statistics, and settings.
- [ ] Export the learning-data backup from the phone.
- [ ] Restore it on Windows.
- [ ] Reload and switch A → B → A; verify every dataset remains under its exact student ID.
- [ ] Re-import the identical backup; it must be an idempotent no-op.
- [ ] Attempt restore into a conflicting non-empty profile; the import must reject without partial writes.
- [ ] Confirm installation IDs, device keys, signed entitlements, license caches, and device-level pointers were not copied by the learning-data backup.

**Pass criteria:** both profiles retain their own records, and no device identity or license credential is transferred in the learning-data file.

## D. Offline lease and recovery boundaries

- [ ] After both devices have valid signed leases, disconnect the phone from the network and verify access only within the signed lease policy.
- [ ] Repeat on Windows.
- [ ] Confirm an installation with no valid device-bound lease fails closed offline and is directed to online migration/renewal.
- [ ] Reconnect and confirm normal verification resumes.
- [ ] Test revocation/recovery only with the synthetic fixture and confirm the revoked key cannot continue to use the entitlement.

**Pass criteria:** valid leases work only within their signed scope/expiry; pre-device-lease installations do not gain offline access by relying on a legacy LocalStorage flag; revoked keys are rejected.

## Evidence to record

For each section record:
- Device type and OS/browser version.
- Synthetic student ID and test fixture ID (not credentials).
- UTC start/end time.
- Pass/fail for each checkbox.
- HTTP status or visible error text where relevant.
- Before/after D1 evidence for device-slot binding, entitlement, challenge consumption, and audit event.
- Screenshots with personal data, OTPs, passwords, activation codes, tokens, and key material redacted.

## Stop conditions

Stop and mark the section **FAIL** if:
- A real student record or Production service is selected.
- The phone or computer is unexpectedly displaced from an existing slot.
- A different student/profile receives the entitlement or learning data.
- A consumed/expired challenge is accepted.
- A device without a valid signed lease gains offline access.
- Any migration or restore partially overwrites a non-empty profile after a conflict.

## Release gate

Do not mark PR141 production-ready until:
1. The isolated D1 fixture is provisioned and the physical phone + Windows tests above pass.
2. The rollout policy for pre-device-lease installations is approved and communicated.
3. The test evidence is reviewed and the PR is explicitly approved for release.

No Production Worker, Production D1, Production Pages deployment, or real student profile may be modified during this acceptance.
