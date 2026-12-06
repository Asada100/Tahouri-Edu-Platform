"use strict";

const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const db = new DatabaseSync(":memory:");
for (const file of ["migrations/0001_initial_schema.sql", "migrations/0002_admin_login_attempts.sql", "migrations/0003_activation_integrity_indexes.sql", "migrations/0004_student_accounts.sql", "migrations/0005_student_activation_status.sql", "migrations/0006_guardian_accounts_and_otp.sql", "migrations/0007_guardian_sessions.sql", "migrations/0008_guardian_student_invitations.sql", "migrations/0009_guardian_pending_contact_unique.sql", "migrations/0010_student_progress_snapshots.sql", "migrations/0011_student_sync_challenges.sql", "migrations/0012_guardian_in_app_link_requests.sql", "migrations/0013_admin_device_reissues.sql"]) {
    db.exec(fs.readFileSync(path.join(__dirname, file), "utf8"));
}

class D1Statement {
    constructor(sql) { this.sql = sql; this.values = []; }
    bind(...values) { this.values = values; return this; }
    async first() { return db.prepare(this.sql).get(...this.values) || null; }
    async all() { return { results: db.prepare(this.sql).all(...this.values) }; }
    async run() {
        const result = db.prepare(this.sql).run(...this.values);
        return { meta: { changes: Number(result.changes || 0) } };
    }
}
const D1 = {
    prepare(sql) { return new D1Statement(sql); },
    async batch(statements) {
        db.exec("BEGIN");
        try {
            const results = [];
            for (const statement of statements) {
                const result = db.prepare(statement.sql).run(...statement.values);
                results.push({ meta: { changes: Number(result.changes || 0) } });
            }
            db.exec("COMMIT");
            return results;
        } catch (error) {
            db.exec("ROLLBACK");
            throw error;
        }
    }
};

function currentIranianYear() {
    const parts = new Intl.DateTimeFormat("en-US-u-ca-persian", {
        timeZone: "Asia/Tehran", year: "numeric", month: "numeric"
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.filter(x => x.type !== "literal").map(x => [x.type, Number(x.value)]));
    return values.month >= 7 ? values.year : values.year - 1;
}
async function sha256(value) {
    const digest = await crypto.webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Buffer.from(digest).toString("hex");
}
async function request(worker, env, pathName, method, body, origin = "https://asada100.github.io", ip = "203.0.113.10", contentType = "application/json") {
    const headers = { "content-type": contentType, "cf-connecting-ip": ip };
    if (origin) headers.origin = origin;
    return worker.fetch(new Request("https://api.example.test" + pathName, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    }), env);
}

async function main() {
    const migrations = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get();
    assert.equal(Number(migrations.version), 13, "D1 migrations must create the version-13 administrator-authorized device reissue schema.");
    const reissueColumns = db.prepare("PRAGMA table_info(admin_device_reissues)").all().map(row => row.name);
    for (const column of ["request_id", "code_hash", "student_id", "old_license_id", "status", "expires_at", "device_key_id", "device_public_key_jwk", "installation_binding", "proof_nonce_hash", "replacement_license_id", "completed_at"]) {
        assert(reissueColumns.includes(column), "Device reissue schema is missing " + column + ".");
    }
    assert(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='admin_device_reissues'").get().sql.includes("proved"),
        "Device reissue states must include the proof-verified stage.");

    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privatePem = pair.privateKey.export({ type: "pkcs8", format: "pem" });
    const publicPem = pair.publicKey.export({ type: "spki", format: "pem" });
    const source = fs.readFileSync(path.join(__dirname, "worker.js"), "utf8");
    const moduleUrl = "data:text/javascript;base64," + Buffer.from(source).toString("base64");
    assert.equal((source.match(/onclick=/gi) || []).length, 0, "Cloudflare admin HTML must not contain inline click handlers.");
    assert.equal((source.match(/onkeydown=/gi) || []).length, 0, "Cloudflare admin HTML must not contain inline keyboard handlers.");
    assert(source.includes("content-security-policy"), "Cloudflare admin route must set a strict CSP.");
    assert(source.includes("document.addEventListener"), "Admin actions must use delegated external JavaScript handlers.");
    const worker = (await import(moduleUrl)).default;
    const env = {
        DB: D1, LICENSE_PRIVATE_KEY_PEM: privatePem, LICENSE_PUBLIC_KEY_PEM: publicPem,
        ADMIN_PASSWORD: "worker-test-admin-password-strong",
        ADMIN_ORIGIN: "https://asada100.github.io", APP_ORIGIN: "https://asada100.github.io",
        GUARDIAN_PREVIEW_ORIGIN: "http://localhost:8000",
        GUARDIAN_OTP_TEST_MODE: "true",
        GUARDIAN_OTP_HMAC_SECRET: "worker-test-guardian-otp-hmac-secret-at-least-32-bytes"
    };
    const guardianAdminPage = await worker.fetch(new Request("https://api.example.test/admin"), env);
    assert.equal(guardianAdminPage.status, 200, "Admin route must serve the updated management panel.");
    const guardianAdminHtml = await guardianAdminPage.text();
    assert(guardianAdminHtml.includes('id="guardianInvitations"'), "Served admin page may retain the legacy invitation audit list.");
    assert(!guardianAdminHtml.includes('data-action="createGuardianInvitation"'), "Served admin page must not expose legacy invitation issuance.");
    assert(guardianAdminHtml.includes('صدور دعوت‌نامه غیرفعال'), "Served admin page must explain that legacy invitation issuance is disabled.");
    assert(guardianAdminHtml.includes('data-action="loadGuardianInvitations"'), "Served admin page must expose invitation refresh.");
    const guardianAdminScriptResponse = await worker.fetch(new Request("https://api.example.test/admin.js"), env);
    assert.equal(guardianAdminScriptResponse.status, 200, "Admin route must serve the updated JavaScript.");
    const guardianAdminScript = await guardianAdminScriptResponse.text();
    assert(!guardianAdminScript.includes("async function createGuardianInvitation()"), "Admin JavaScript must not implement legacy invitation issuance.");
    assert(guardianAdminScript.includes("async function loadGuardianInvitations()"), "Admin JavaScript must implement invitation listing.");
    assert(guardianAdminScript.includes("async function revokeGuardianInvitation(button)"), "Admin JavaScript must implement invitation revocation.");

    // Real delivery remains disabled unless the explicit production kill-switch is enabled.
    const gatedEnv = {
        ...env, GUARDIAN_OTP_TEST_MODE: "false", GUARDIAN_OTP_PROVIDER: "kavenegar",
        KAVENEGAR_API_KEY: "mock-api-key", KAVENEGAR_OTP_TEMPLATE: "tahouri_test"
    };
    const gatedCount = Number(db.prepare("SELECT COUNT(*) AS n FROM guardian_accounts").get().n);
    const gatedResponse = await request(worker, gatedEnv, "/api/guardians/otp/request", "POST", {
        fullName: "Gated Guardian", mobile: "09120003333"
    }, "https://asada100.github.io", "203.0.113.69");
    assert.equal(gatedResponse.status, 503, "Provider credentials alone must not enable production OTP.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM guardian_accounts").get().n), gatedCount);

    // The Kavenegar adapter is exercised with a mocked HTTP response; no real SMS is sent.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
        assert.equal(String(url), "https://api.kavenegar.com/v1/mock-api-key/verify/lookup.json");
        assert.equal(options.method, "POST");
        const parsed = new URL(String(url));
        assert.equal(parsed.search, "", "Recipient and OTP must never be placed in the request URL.");
        assert.equal(options.headers["content-type"], "application/x-www-form-urlencoded");
        const form = new URLSearchParams(options.body);
        assert.equal(form.get("receptor"), "09120001111");
        assert.equal(form.get("template"), "tahouri_test");
        assert.match(form.get("token"), /^\d{6}$/);
        return new Response(JSON.stringify({
            return: { status: 200, message: "تایید شد" },
            entries: { messageid: 987654321, status: 1, statustext: "در صف ارسال" }
        }), { status: 200, headers: { "content-type": "application/json" } });
    };
    try {
        const providerEnv = {
            ...env, GUARDIAN_OTP_TEST_MODE: "false", GUARDIAN_OTP_PROVIDER: "kavenegar",
            KAVENEGAR_API_KEY: "mock-api-key", KAVENEGAR_OTP_TEMPLATE: "tahouri_test",
            GUARDIAN_OTP_PRODUCTION_ENABLED: "true"
        };
        const providerStart = await request(worker, providerEnv, "/api/guardians/otp/request", "POST", {
            fullName: "Mock Provider Guardian", mobile: "09120001111"
        }, "https://asada100.github.io", "203.0.113.70");
        assert.equal(providerStart.status, 202, "Mocked Kavenegar acceptance must return HTTP 202.");
        const providerBody = await providerStart.json();
        const providerRecord = db.prepare("SELECT delivery_provider, delivery_reference, code_hash FROM otp_challenges WHERE challenge_id = ?")
            .get(providerBody.challengeId);
        assert.equal(providerRecord.delivery_provider, "kavenegar");
        assert.equal(providerRecord.delivery_reference, "987654321");
        assert.notEqual(providerRecord.code_hash, providerBody.testCode);

        globalThis.fetch = async () => new Response(JSON.stringify({
            return: { status: 401, message: "invalid key" }
        }), { status: 200, headers: { "content-type": "application/json" } });
        const rejectedStart = await request(worker, providerEnv, "/api/guardians/otp/request", "POST", {
            fullName: "Rejected Provider Guardian", mobile: "09120002222"
        }, "https://asada100.github.io", "203.0.113.71");
        assert.equal(rejectedStart.status, 503, "Provider rejection must fail closed.");
        const failedRecord = db.prepare("SELECT delivery_provider, expires_at FROM otp_challenges WHERE contact_id = (SELECT contact_id FROM guardian_contacts WHERE normalized_value = '+989120002222') ORDER BY created_at DESC LIMIT 1").get();
        assert.equal(failedRecord.delivery_provider, "kavenegar_failed");
        assert.ok(Date.parse(failedRecord.expires_at) <= Date.now(), "Failed delivery challenge must expire immediately.");

        globalThis.fetch = async () => new Response(JSON.stringify({
            return: { status: 200, message: "تایید شد" }
        }), { status: 200, headers: { "content-type": "application/json" } });
        const malformedStart = await request(worker, providerEnv, "/api/guardians/otp/request", "POST", {
            fullName: "Malformed Provider Guardian", mobile: "09120004444"
        }, "https://asada100.github.io", "203.0.113.72");
        assert.equal(malformedStart.status, 503, "A success envelope without a message entry must fail closed.");
        const malformedRecord = db.prepare("SELECT delivery_provider, expires_at FROM otp_challenges WHERE contact_id = (SELECT contact_id FROM guardian_contacts WHERE normalized_value = '+989120004444') ORDER BY created_at DESC LIMIT 1").get();
        assert.equal(malformedRecord.delivery_provider, "kavenegar_failed");
        assert.ok(Date.parse(malformedRecord.expires_at) <= Date.now(), "Malformed provider response must expire its challenge immediately.");

        globalThis.fetch = async () => new Response("upstream unavailable", { status: 502 });
        const httpFailureStart = await request(worker, providerEnv, "/api/guardians/otp/request", "POST", {
            fullName: "HTTP Failure Guardian", mobile: "09120005555"
        }, "https://asada100.github.io", "203.0.113.73");
        assert.equal(httpFailureStart.status, 503, "Non-2xx provider HTTP responses must fail closed.");

        globalThis.fetch = async () => {
            const timeoutError = new Error("The operation was aborted due to timeout");
            timeoutError.name = "TimeoutError";
            throw timeoutError;
        };
        const timeoutStart = await request(worker, providerEnv, "/api/guardians/otp/request", "POST", {
            fullName: "Provider Timeout Guardian", mobile: "09120006666"
        }, "https://asada100.github.io", "203.0.113.74");
        assert.equal(timeoutStart.status, 503, "Provider timeouts must fail closed without exposing provider details.");
        const timeoutRecord = db.prepare("SELECT delivery_provider, expires_at FROM otp_challenges WHERE contact_id = (SELECT contact_id FROM guardian_contacts WHERE normalized_value = '+989120006666') ORDER BY created_at DESC LIMIT 1").get();
        assert.equal(timeoutRecord.delivery_provider, "kavenegar_failed");
        assert.ok(Date.parse(timeoutRecord.expires_at) <= Date.now(), "Timed-out delivery challenge must expire immediately.");

        // Provider authentication failures and malformed JSON must never leave a usable challenge.
        globalThis.fetch = async () => new Response("invalid credentials", { status: 401 });
        const authFailureStart = await request(worker, providerEnv, "/api/guardians/otp/request", "POST", {
            fullName: "Provider Auth Failure Guardian", mobile: "09120007777"
        }, "https://asada100.github.io", "203.0.113.75");
        assert.equal(authFailureStart.status, 503, "Provider HTTP 401 must fail closed.");

        globalThis.fetch = async () => new Response("{not-json", {
            status: 200, headers: { "content-type": "application/json" }
        });
        const invalidJsonStart = await request(worker, providerEnv, "/api/guardians/otp/request", "POST", {
            fullName: "Invalid JSON Guardian", mobile: "09120008888"
        }, "https://asada100.github.io", "203.0.113.76");
        assert.equal(invalidJsonStart.status, 503, "Malformed provider JSON must fail closed.");
        const invalidJsonRecord = db.prepare("SELECT delivery_provider, expires_at FROM otp_challenges WHERE contact_id = (SELECT contact_id FROM guardian_contacts WHERE normalized_value = '+989120008888') ORDER BY created_at DESC LIMIT 1").get();
        assert.equal(invalidJsonRecord.delivery_provider, "kavenegar_failed");
        assert.ok(Date.parse(invalidJsonRecord.expires_at) <= Date.now(),
            "Malformed provider JSON must expire its challenge immediately.");

        globalThis.fetch = async () => new Response(JSON.stringify({
            return: { status: 200, message: "accepted" },
            entries: { messageid: null, status: "queued" }
        }), { status: 200, headers: { "content-type": "application/json" } });
        const invalidEntryStart = await request(worker, providerEnv, "/api/guardians/otp/request", "POST", {
            fullName: "Invalid Entry Guardian", mobile: "09120009999"
        }, "https://asada100.github.io", "203.0.113.77");
        assert.equal(invalidEntryStart.status, 503,
            "A provider response without a numeric message ID and numeric status must fail closed.");
    } finally {
        globalThis.fetch = originalFetch;
    }

    // OTP rate limits must apply to repeated requests for the same pending contact.
    const rateLimitIp = "203.0.113.90";
    for (let attempt = 1; attempt <= 3; attempt++) {
        const rateLimitedContact = await request(worker, env, "/api/guardians/otp/request", "POST", {
            fullName: "Rate Limit Guardian", mobile: "09120001234"
        }, "https://asada100.github.io", rateLimitIp);
        assert.equal(rateLimitedContact.status, 202,
            "The first three OTP requests for a contact should remain within the configured limit.");
    }
    const fourthOtpRequest = await request(worker, env, "/api/guardians/otp/request", "POST", {
        fullName: "Rate Limit Guardian", mobile: "09120001234"
    }, "https://asada100.github.io", rateLimitIp);
    assert.equal(fourthOtpRequest.status, 429,
        "The fourth OTP request for the same contact must be rate limited.");

    // Simultaneous first-time requests for one mobile must not create duplicate guardian accounts.
    const concurrentMobile = "09120004567";
    const concurrentRequests = await Promise.all([
        request(worker, env, "/api/guardians/otp/request", "POST", {
            fullName: "Concurrent Guardian A", mobile: concurrentMobile
        }, "https://asada100.github.io", "203.0.113.91"),
        request(worker, env, "/api/guardians/otp/request", "POST", {
            fullName: "Concurrent Guardian B", mobile: concurrentMobile
        }, "https://asada100.github.io", "203.0.113.92")
    ]);
    const concurrentStatuses = concurrentRequests.map(response => response.status).sort((a, b) => a - b);
    assert.deepEqual(concurrentStatuses, [202, 409],
        "Only one simultaneous first-time OTP request may create a pending guardian contact.");
    assert.equal(Number(db.prepare(
        "SELECT COUNT(*) AS n FROM guardian_contacts WHERE contact_type = 'mobile' AND normalized_value = '+989120004567' AND status = 'pending'"
    ).get().n), 1, "Concurrent registration must leave exactly one pending contact.");
    assert.equal(Number(db.prepare(
        "SELECT COUNT(*) AS n FROM guardian_accounts WHERE guardian_account_id IN (SELECT guardian_account_id FROM guardian_contacts WHERE normalized_value = '+989120004567')"
    ).get().n), 1, "A losing concurrent registration must not leave an orphan guardian account.");

    // Production must never expose testCode, even if the test-mode flag is accidentally enabled.
    // A mocked provider keeps this test offline and guarantees that no real SMS is sent.
    const productionOtpEnv = {
        ...env,
        SERVICE_ENVIRONMENT: "production",
        GUARDIAN_OTP_TEST_MODE: "true",
        GUARDIAN_OTP_PRODUCTION_ENABLED: "true",
        GUARDIAN_OTP_PROVIDER: "kavenegar",
        KAVENEGAR_API_KEY: "mock-production-api-key",
        KAVENEGAR_OTP_TEMPLATE: "tahouri_production_test"
    };
    const preflight = await worker.fetch(new Request("https://api.example.test/api/guardians/students", {
        method: "OPTIONS",
        headers: {
            origin: "https://asada100.github.io",
            "access-control-request-method": "GET",
            "access-control-request-headers": "authorization,content-type"
        }
    }), productionOtpEnv);
    assert.equal(preflight.status, 204, "Pages origin must pass the Authorization CORS preflight.");
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://asada100.github.io");
    assert.match(preflight.headers.get("access-control-allow-headers") || "", /Authorization/i);
    assert.match(preflight.headers.get("access-control-allow-headers") || "", /Content-Type/i);

    const localPreviewPreflight = await worker.fetch(new Request("https://api.example.test/api/guardians/students", {
        method: "OPTIONS",
        headers: {
            origin: "http://localhost:8000",
            "access-control-request-method": "GET",
            "access-control-request-headers": "authorization,content-type"
        }
    }), env);
    assert.equal(localPreviewPreflight.status, 204, "The explicitly configured local preview origin must pass Authorization CORS preflight.");
    assert.equal(localPreviewPreflight.headers.get("access-control-allow-origin"), "http://localhost:8000");

    const unlistedPreviewPreflight = await worker.fetch(new Request("https://api.example.test/api/guardians/students", {
        method: "OPTIONS",
        headers: {
            origin: "http://localhost:8001",
            "access-control-request-method": "GET",
            "access-control-request-headers": "authorization,content-type"
        }
    }), env);
    assert.notEqual(unlistedPreviewPreflight.headers.get("access-control-allow-origin"), "http://localhost:8001",
        "An unlisted local origin must not be granted CORS access.");

    const savedFetchForProductionOtp = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
        assert.equal(String(url), "https://api.kavenegar.com/v1/mock-production-api-key/verify/lookup.json");
        const form = new URLSearchParams(options.body);
        assert.equal(form.get("receptor"), "09120009998");
        assert.equal(form.get("template"), "tahouri_production_test");
        assert.match(form.get("token"), /^\d{6}$/);
        return new Response(JSON.stringify({
            return: { status: 200, message: "accepted" },
            entries: { messageid: 987654322, status: 1, statustext: "queued" }
        }), { status: 200, headers: { "content-type": "application/json" } });
    };
    try {
        const productionOtpResponse = await request(worker, productionOtpEnv, "/api/guardians/otp/request", "POST", {
            fullName: "Production Guard Test", mobile: "09120009998"
        }, "https://asada100.github.io", "203.0.113.78");
        assert.equal(productionOtpResponse.status, 202,
            "Production OTP with a mocked provider should be accepted when explicitly enabled.");
        const productionOtpBody = await productionOtpResponse.json();
        assert.equal(productionOtpBody.ok, true);
        assert.equal(Object.hasOwn(productionOtpBody, "testCode"), false,
            "Production must never return a test OTP, even when GUARDIAN_OTP_TEST_MODE is accidentally true.");
        const productionOtpRecord = db.prepare(
            "SELECT delivery_provider, delivery_reference FROM otp_challenges WHERE challenge_id = ?"
        ).get(productionOtpBody.challengeId);
        assert.equal(productionOtpRecord.delivery_provider, "kavenegar");
        assert.equal(productionOtpRecord.delivery_reference, "987654322");
    } finally {
        globalThis.fetch = savedFetchForProductionOtp;
    }

    // Guardian OTP is available only through the explicit non-production test delivery adapter.
    const accountsBeforeDisabledDelivery = Number(db.prepare("SELECT COUNT(*) AS n FROM guardian_accounts").get().n);
    const disabledDeliveryEnv = { ...env, GUARDIAN_OTP_TEST_MODE: "false" };
    const disabledDelivery = await request(worker, disabledDeliveryEnv, "/api/guardians/otp/request", "POST", {
        fullName: "No Delivery", mobile: "09129990000"
    });
    assert.equal(disabledDelivery.status, 503, "Real SMS delivery must remain disabled until a provider is configured.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM guardian_accounts").get().n), accountsBeforeDisabledDelivery,
        "A request without a delivery provider must not create a guardian account.");

    const guardianStart = await request(worker, env, "/api/guardians/otp/request", "POST", {
        fullName: "Guardian OTP Test", mobile: "09121112233"
    }, "https://asada100.github.io", "203.0.113.61");
    assert.equal(guardianStart.status, 202, "Test-mode guardian OTP request must be accepted.");
    const guardianStartBody = await guardianStart.json();
    assert.equal(guardianStartBody.ok, true);
    assert.equal(guardianStartBody.expiresInSeconds, 120);
    assert.match(guardianStartBody.challengeId, /^otp_/);
    assert.match(guardianStartBody.testCode, /^\d{6}$/);
    const guardianChallenge = db.prepare("SELECT purpose, code_hash, expires_at, failed_attempts, delivery_provider FROM otp_challenges WHERE challenge_id = ?")
        .get(guardianStartBody.challengeId);
    assert.equal(guardianChallenge.purpose, "registration");
    assert.equal(guardianChallenge.delivery_provider, "test");
    assert.equal(guardianChallenge.failed_attempts, 0);
    assert.notEqual(guardianChallenge.code_hash, guardianStartBody.testCode,
        "The database must store only an HMAC, never the raw OTP.");
    assert.ok(Date.parse(guardianChallenge.expires_at) - Date.now() <= 120000);

    const wrongGuardianCode = String((Number(guardianStartBody.testCode) + 1) % 1000000).padStart(6, "0");
    const wrongGuardianVerify = await request(worker, env, "/api/guardians/otp/verify", "POST", {
        challengeId: guardianStartBody.challengeId, code: wrongGuardianCode
    }, "https://asada100.github.io", "203.0.113.62");
    assert.equal(wrongGuardianVerify.status, 400);
    assert.equal(Number(db.prepare("SELECT failed_attempts FROM otp_challenges WHERE challenge_id = ?")
        .get(guardianStartBody.challengeId).failed_attempts), 1,
        "An incorrect OTP must increment the bounded failed-attempt counter.");

    const guardianVerify = await request(worker, env, "/api/guardians/otp/verify", "POST", {
        challengeId: guardianStartBody.challengeId, code: guardianStartBody.testCode
    }, "https://asada100.github.io", "203.0.113.63");
    assert.equal(guardianVerify.status, 200, "A correct unexpired OTP must authenticate the guardian.");
    const guardianCookie = guardianVerify.headers.get("set-cookie") || "";
    assert.match(guardianCookie, /^tahouri_guardian_session=/);
    assert.match(guardianCookie, /HttpOnly/);
    assert.match(guardianCookie, /Secure/);
    const guardianSessionToken = guardianCookie.match(/^tahouri_guardian_session=([^;]+)/)?.[1];
    assert(guardianSessionToken);
    assert.equal(db.prepare("SELECT consumed_at FROM otp_challenges WHERE challenge_id = ?")
        .get(guardianStartBody.challengeId).consumed_at !== null, true,
        "A successful OTP must be consumed exactly once.");
    assert.equal(db.prepare("SELECT status FROM guardian_contacts WHERE normalized_value = '+989121112233'")
        .get().status, "verified");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM guardian_sessions WHERE session_hash = ?")
        .get(await sha256(guardianSessionToken)).n, 1,
        "Only a hash of the guardian session token may be stored.");

    const guardianSessionResponse = await worker.fetch(new Request("https://api.example.test/api/guardians/session", {
        method: "GET", headers: { cookie: "tahouri_guardian_session=" + guardianSessionToken,
            origin: env.APP_ORIGIN, "cf-connecting-ip": "203.0.113.64" }
    }), env);
    assert.equal(guardianSessionResponse.status, 200);
    assert.deepEqual(await guardianSessionResponse.json(), {
        ok: true, authenticated: true, guardian: { fullName: "Guardian OTP Test" }
    });

    const guardianSignInStart = await request(worker, env, "/api/guardians/otp/request", "POST", {
        fullName: "Name Must Not Be Disclosed", mobile: "+989121112233"
    }, "https://asada100.github.io", "203.0.113.65");
    assert.equal(guardianSignInStart.status, 202);
    const guardianSignInBody = await guardianSignInStart.json();
    assert.deepEqual(Object.keys(guardianSignInBody).sort(), Object.keys(guardianStartBody).sort(),
        "New registration and existing-account sign-in must return the same response shape.");
    assert.equal(db.prepare("SELECT purpose FROM otp_challenges WHERE challenge_id = ?")
        .get(guardianSignInBody.challengeId).purpose, "sign_in");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM guardian_accounts").get().n), accountsBeforeDisabledDelivery + 1,
        "A sign-in request for a verified contact must not create a duplicate guardian account.");

    const guardianLogout = await worker.fetch(new Request("https://api.example.test/api/guardians/logout", {
        method: "POST", headers: { cookie: "tahouri_guardian_session=" + guardianSessionToken,
            origin: env.APP_ORIGIN, "content-type": "application/json" }
    }), env);
    assert.equal(guardianLogout.status, 200);
    assert.ok(db.prepare("SELECT revoked_at FROM guardian_sessions WHERE session_hash = ?")
        .get(await sha256(guardianSessionToken)).revoked_at);

    const replayAfterLogout = await worker.fetch(new Request("https://api.example.test/api/guardians/session", {
        method: "GET",
        headers: { authorization: "Bearer " + guardianSessionToken, origin: env.APP_ORIGIN }
    }), env);
    assert.equal(replayAfterLogout.status, 401,
        "A revoked guardian bearer token must be rejected by the session endpoint.");

    // A guardian link can be created only with a one-time invitation issued by an authenticated admin.
    const linkedStudentId = "student-guardian-link-test";
    const linkedStudentName = "دانش‌آموز آزمون اتصال";
    const linkNow = new Date().toISOString();
    db.prepare("INSERT INTO student_accounts (student_id, full_name, grade_id, status, activation_status, created_at, updated_at) VALUES (?, ?, 'grade6', 'active', 'inactive', ?, ?)")
        .run(linkedStudentId, linkedStudentName, linkNow, linkNow);

    const guardianLinkSessionToken = "c".repeat(64);
    const priorGuardianSession = db.prepare("SELECT guardian_account_id, contact_id FROM guardian_sessions WHERE session_hash = ?")
        .get(await sha256(guardianSessionToken));
    assert(priorGuardianSession, "Guardian test account must exist before invitation tests.");
    await db.prepare("INSERT INTO guardian_sessions (session_hash, guardian_account_id, contact_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
        .run(await sha256(guardianLinkSessionToken), priorGuardianSession.guardian_account_id,
            priorGuardianSession.contact_id, linkNow, new Date(Date.now() + 3600000).toISOString());

    const adminSessionToken = "a".repeat(64);
    await db.prepare("INSERT INTO admin_sessions (session_hash, expires_at, created_at) VALUES (?, ?, ?)").run(
        await sha256(adminSessionToken), Date.now() + 3600000, linkNow
    );
    // Legacy invitation issuance and acceptance are disabled: only student-device approval may link.
    const invitationCountBefore = Number(db.prepare("SELECT COUNT(*) AS n FROM guardian_student_invitations").get().n);
    const invitationResponse = await worker.fetch(new Request("https://api.example.test/api/admin/guardians/invitations", {
        method: "POST",
        headers: { cookie: "tahouri_admin_session=" + adminSessionToken, origin: env.ADMIN_ORIGIN,
            "content-type": "application/json" },
        body: JSON.stringify({ studentId: linkedStudentId })
    }), env);
    assert.equal(invitationResponse.status, 410,
        "Authenticated admin must not issue legacy invitations.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM guardian_student_invitations").get().n),
        invitationCountBefore, "Rejected legacy issuance must not create an invitation.");

    async function seedLegacyInvitation(invitationId) {
        const token = crypto.randomBytes(32).toString("hex");
        await db.prepare("INSERT INTO guardian_student_invitations (invitation_id, student_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, 'admin-test', ?, ?)")
            .run(invitationId, linkedStudentId, await sha256(token), linkNow,
                new Date(Date.now() + 3600000).toISOString());
        return token;
    }
    const revocableLegacyToken = await seedLegacyInvitation("gsi_legacy_revoke_test");
    const activeLegacyToken = await seedLegacyInvitation("gsi_legacy_accept_test");

    const adminInvitationList = await worker.fetch(new Request("https://api.example.test/api/admin/guardians/invitations", {
        headers: { cookie: "tahouri_admin_session=" + adminSessionToken }
    }), env);
    assert.equal(adminInvitationList.status, 200);
    const listedInvitations = await adminInvitationList.json();
    assert.ok(listedInvitations.invitations.some(item => item.invitationId === "gsi_legacy_revoke_test"));
    assert.equal(JSON.stringify(listedInvitations).includes(revocableLegacyToken), false,
        "The admin invitation listing must never disclose bearer tokens.");

    const revokeInvitationResponse = await worker.fetch(new Request("https://api.example.test/api/admin/guardians/invitations/revoke", {
        method: "POST",
        headers: { cookie: "tahouri_admin_session=" + adminSessionToken, origin: env.ADMIN_ORIGIN,
            "content-type": "application/json" },
        body: JSON.stringify({ invitationId: "gsi_legacy_revoke_test" })
    }), env);
    assert.equal(revokeInvitationResponse.status, 200,
        "An administrator must retain the ability to revoke an unused legacy invitation.");

    const revokedAccept = await worker.fetch(new Request("https://api.example.test/api/guardians/invitations/accept", {
        method: "POST",
        headers: { cookie: "tahouri_guardian_session=" + guardianLinkSessionToken,
            origin: env.APP_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ invitationToken: revocableLegacyToken })
    }), env);
    assert.equal(revokedAccept.status, 410, "Legacy invitation acceptance must be disabled even for revoked tokens.");

    const adminInvitationWithoutSession = await worker.fetch(new Request("https://api.example.test/api/admin/guardians/invitations", {
        method: "POST", headers: { origin: env.ADMIN_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ studentId: linkedStudentId })
    }), env);
    assert.equal(adminInvitationWithoutSession.status, 401,
        "The admin issuance route must still require an authenticated administrator before rejecting legacy issuance.");

    const unauthenticatedAccept = await request(worker, env, "/api/guardians/invitations/accept", "POST", {
        invitationToken: activeLegacyToken
    });
    assert.equal(unauthenticatedAccept.status, 410,
        "The legacy invitation acceptance route must be gone.");

    const guardianAccept = await worker.fetch(new Request("https://api.example.test/api/guardians/invitations/accept", {
        method: "POST",
        headers: { cookie: "tahouri_guardian_session=" + guardianLinkSessionToken,
            origin: env.APP_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ invitationToken: activeLegacyToken })
    }), env);
    assert.equal(guardianAccept.status, 410,
        "A verified guardian must not activate a link through a legacy invitation.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM guardian_student_links WHERE student_id = ? AND status = 'active'")
        .get(linkedStudentId).n), 0,
        "Legacy invitation attempts must never create an active guardian-student link.");
    assert.equal(db.prepare("SELECT consumed_at FROM guardian_student_invitations WHERE invitation_id = 'gsi_legacy_accept_test'")
        .get().consumed_at, null, "A disabled legacy invitation must not be consumed.");

    const guardianStudents = await worker.fetch(new Request("https://api.example.test/api/guardians/students", {
        method: "GET", headers: { cookie: "tahouri_guardian_session=" + guardianLinkSessionToken }
    }), env);
    assert.equal(guardianStudents.status, 200);
    const guardianStudentsBody = await guardianStudents.json();
    assert.deepEqual(guardianStudentsBody.students, [],
        "A guardian without student approval must have no linked students.");

    // A second verified guardian must not see the first guardian's linked students.
    const isolatedGuardianId = "guardian-isolation-test";
    const isolatedContactId = "contact-isolation-test";
    const isolatedSessionToken = "d".repeat(64);
    await db.prepare("INSERT INTO guardian_accounts (guardian_account_id, full_name, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)")
        .run(isolatedGuardianId, "Guardian Isolation Test", linkNow, linkNow);
    await db.prepare("INSERT INTO guardian_contacts (contact_id, guardian_account_id, contact_type, normalized_value, display_value, status, verified_at, created_at, updated_at) VALUES (?, ?, 'mobile', ?, ?, 'verified', ?, ?, ?)")
        .run(isolatedContactId, isolatedGuardianId, "+989120009876", "09120009876", linkNow, linkNow, linkNow);
    await db.prepare("INSERT INTO guardian_sessions (session_hash, guardian_account_id, contact_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
        .run(await sha256(isolatedSessionToken), isolatedGuardianId, isolatedContactId, linkNow, new Date(Date.now() + 3600000).toISOString());
    const isolatedGuardianStudents = await worker.fetch(new Request("https://api.example.test/api/guardians/students", {
        method: "GET", headers: { cookie: "tahouri_guardian_session=" + isolatedSessionToken }
    }), env);
    assert.equal(isolatedGuardianStudents.status, 200);
    assert.deepEqual((await isolatedGuardianStudents.json()).students, [],
        "A different verified guardian must not see another guardian's student links.");

    // Concurrent attempts to use a legacy invitation must both fail closed and create no link.
    const raceStudentId = "student-guardian-invitation-race";
    await db.prepare("INSERT INTO student_accounts (student_id, full_name, grade_id, status, activation_status, created_at, updated_at) VALUES (?, ?, 'grade6', 'active', 'inactive', ?, ?)")
        .run(raceStudentId, "دانش‌آموز آزمون رقابت دعوت‌نامه", linkNow, linkNow);
    const raceLegacyToken = await seedLegacyInvitation("gsi_legacy_race_test");
    const raceAcceptRequests = [guardianLinkSessionToken, isolatedSessionToken].map(sessionToken =>
        worker.fetch(new Request("https://api.example.test/api/guardians/invitations/accept", {
            method: "POST",
            headers: { cookie: "tahouri_guardian_session=" + sessionToken,
                origin: env.APP_ORIGIN, "content-type": "application/json" },
            body: JSON.stringify({ invitationToken: raceLegacyToken })
        }), env));
    const raceAcceptResponses = await Promise.all(raceAcceptRequests);
    assert.deepEqual(raceAcceptResponses.map(response => response.status), [410, 410],
        "Concurrent legacy invitation attempts must both be rejected.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM guardian_student_links WHERE student_id = ? AND status = 'active'")
        .get(raceStudentId).n), 0, "Legacy invitation races must not create an active link.");
    assert.equal(db.prepare("SELECT consumed_at FROM guardian_student_invitations WHERE invitation_id = 'gsi_legacy_race_test'")
        .get().consumed_at, null, "Rejected legacy invitation attempts must not consume the token.");

    const expiredToken = "b".repeat(64);
    const expiredInvitationId = "gsi_expired_test";
    await db.prepare("INSERT INTO guardian_student_invitations (invitation_id, student_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, 'admin', ?, ?)")
        .run(expiredInvitationId, linkedStudentId, await sha256(expiredToken), linkNow,
            new Date(Date.now() - 1000).toISOString());
    const expiredAccept = await worker.fetch(new Request("https://api.example.test/api/guardians/invitations/accept", {
        method: "POST",
        headers: { cookie: "tahouri_guardian_session=" + guardianLinkSessionToken,
            origin: env.APP_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ invitationToken: expiredToken })
    }), env);
    assert.equal(expiredAccept.status, 410, "The legacy invitation acceptance endpoint must reject expired invitations with the disabled-route response.");
    assert.equal(db.prepare("SELECT consumed_at FROM guardian_student_invitations WHERE invitation_id = ?")
        .get(expiredInvitationId).consumed_at, null);

    const adminPage = await worker.fetch(new Request("https://api.example.test/admin"), env);
    assert.equal(adminPage.status, 200, "Cloudflare admin page must remain reachable.");
    assert.match(adminPage.headers.get("content-security-policy") || "", /script-src 'self'/);
    const adminHtml = await adminPage.text();
    assert.doesNotMatch(adminHtml, /\son[a-z]+\s*=/i);
    assert.match(adminHtml, /data-action="login"/);
    assert.match(adminHtml, /data-action="importStudentsFile"/,
        "The authenticated admin UI must expose the profile import action after public registration is disabled.");
    assert.match(adminHtml, /id="studentProfilesFile"/,
        "The admin UI must provide a file input for the exported profile JSON.");
    assert.match(adminHtml, /data-action="createBulkCodesFromFile"/,
        "The authenticated admin UI must expose the bulk issuance action.");
    assert.match(adminHtml, /id="bulkProfilesFile"/,
        "The bulk issuance UI must accept the original profile export file.");

    const adminScript = await worker.fetch(new Request("https://api.example.test/admin.js"), env);
    assert.equal(adminScript.status, 200);
    const adminScriptText = await adminScript.text();
    assert.match(adminScriptText, /document\.addEventListener/);
    assert.match(adminScriptText, /async function importStudentsFile/);
    assert.match(adminScriptText, /\/api\/admin\/students\/import/);
    assert.match(adminScriptText, /credentials:"include"/,
        "The profile import client must send the authenticated admin session.");
    assert.match(adminScriptText, /async function createBulkCodesFromFile/);
    assert.match(adminScriptText, /\/api\/admin\/codes\/bulk/,
        "The bulk issuance client must call the authenticated Worker endpoint.");

    // Execute the actual admin UI import function against a minimal DOM/fetch harness.
    const uiElements = new Map();
    const getUiElement = id => {
        if (!uiElements.has(id)) uiElements.set(id, { id, files: [], value: "", hidden: false, textContent: "", innerHTML: "" });
        return uiElements.get(id);
    };
    const uiFetchCalls = [];
    const uiAlerts = [];
    const uiProfile = { studentId: "ui-import-student-01", fullName: "پروفایل آزمون رابط", gradeId: "grade6" };
    const uiContext = {
        window: { location: { origin: "https://api.example.test" } },
        document: { getElementById: getUiElement, addEventListener() {} },
        fetch: async (url, options = {}) => {
            uiFetchCalls.push({ url: String(url), options });
            if (String(url).endsWith("/api/admin/students/import")) {
                return { ok: true, status: 200, json: async () => ({ ok: true, imported: 1, alreadyRegistered: 0, total: 1 }) };
            }
            if (String(url).endsWith("/api/admin/students")) {
                return { ok: true, status: 200, json: async () => ({ ok: true, students: [uiProfile] }) };
            }
            if (String(url).endsWith("/api/admin/codes/bulk")) {
                return { ok: true, status: 201, json: async () => ({ ok: true, academicYear: String(currentIranianYear()), count: 2, codes: [
                    { studentId: "ui-bulk-01", fullName: "دانش‌آموز یک", gradeId: "grade2", code: "THR-GRADE2-1405-TEST001" },
                    { studentId: "ui-bulk-02", fullName: "دانش‌آموز دو", gradeId: "grade4", code: "THR-GRADE4-1405-TEST002" }
                ] }) };
            }
            if (String(url).endsWith("/api/admin/codes")) {
                return { ok: true, status: 200, json: async () => ({ ok: true, codes: [] }) };
            }
            throw new Error("Unexpected admin UI fetch: " + url);
        },
        alert: message => uiAlerts.push(String(message)),
        confirm: () => true
    };
    const executableAdminScript = adminScriptText.replace(/loadHealth\\(\\);checkSession\\(\\);\\s*$/, "");
    vm.runInNewContext(executableAdminScript, uiContext);
    const profileFileInput = getUiElement("studentProfilesFile");
    profileFileInput.files = [{
        text: async () => JSON.stringify({ format: "tahouri-student-profiles", version: 1, profiles: [uiProfile] })
    }];
    profileFileInput.value = "profiles.json";
    await uiContext.importStudentsFile();
    const importCall = uiFetchCalls.find(call => call.url.endsWith("/api/admin/students/import"));
    assert(importCall, "The real admin UI import handler must call the authenticated import endpoint.");
    assert.equal(importCall.options.method, "POST");
    assert.equal(importCall.options.credentials, "include");
    assert.equal(importCall.options.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(importCall.options.body), { profiles: [uiProfile] });
    assert.equal(profileFileInput.value, "", "The UI must clear the selected file after successful import.");
    assert.match(getUiElement("students").innerHTML, /ui-import-student-01/,
        "The UI must refresh and render the imported profile in the student list.");
    assert.match(uiAlerts[0] || "", /پروفایل جدید: 1/,
        "The UI must report the import result to the administrator.");

    const bulkFileInput = getUiElement("bulkProfilesFile");
    const bulkProfiles = [
        { studentId: "ui-bulk-01", fullName: "دانش‌آموز یک", gradeId: "grade2" },
        { studentId: "ui-bulk-02", fullName: "دانش‌آموز دو", gradeId: "grade4" }
    ];
    bulkFileInput.files = [{ text: async () => JSON.stringify({ format: "tahouri-student-profiles", version: 1, profiles: bulkProfiles }) }];
    bulkFileInput.value = "bulk-profiles.json";
    await uiContext.createBulkCodesFromFile();
    const bulkCall = uiFetchCalls.find(call => call.url.endsWith("/api/admin/codes/bulk"));
    assert(bulkCall, "The bulk UI handler must call the authenticated batch endpoint.");
    assert.equal(bulkCall.options.method, "POST");
    assert.equal(bulkCall.options.credentials, "include");
    assert.deepEqual(JSON.parse(bulkCall.options.body), { studentIds: ["ui-bulk-01", "ui-bulk-02"] });
    assert.match(getUiElement("bulkNewCodes").textContent, /THR-GRADE2-1405-TEST001/);
    assert.match(getUiElement("bulkNewCodes").textContent, /THR-GRADE4-1405-TEST002/);
    assert.equal(bulkFileInput.value, "", "The UI must clear the bulk file after successful issuance.");
    assert.match(uiAlerts[1] || "", /2 کد ساخته شد/,
        "The UI must confirm the number of generated bulk codes.");

    const publicKeyResponse = await request(worker, env, "/api/public-key", "GET");
    assert.equal(publicKeyResponse.status, 200);
    assert.equal((await publicKeyResponse.json()).publicKeyPem, publicPem.trim());

    const adminLogin = await worker.fetch(new Request("https://api.example.test/api/admin/login", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cf-connecting-ip": "203.0.113.11" },
        body: JSON.stringify({ password: env.ADMIN_PASSWORD })
    }), env);
    assert.equal(adminLogin.status, 200, "Worker admin login must succeed with its configured password.");
    const adminCookie = String(adminLogin.headers.get("set-cookie") || "").split(";")[0];
    assert.match(adminCookie, /^tahouri_admin_session=/);

    // Administrator-only device reissue request creation. No old license is revoked here.
    const reissueStudentId = "student-device-reissue-api";
    const reissueLicenseId = "lic-device-reissue-api";
    const reissueNow = new Date().toISOString();
    db.prepare("INSERT INTO student_accounts (student_id, full_name, grade_id, status, activation_status, created_at, updated_at) VALUES (?, ?, 'grade6', 'active', 'active', ?, ?)")
        .run(reissueStudentId, "دانش‌آموز آزمون انتقال دستگاه", reissueNow, reissueNow);
    db.prepare("INSERT INTO licenses (license_id, product_id, student_id, grade_id, academic_year, valid_from, valid_until, installation_binding, status, entitlement_json, created_at) VALUES (?, 'tahouri-edu', ?, 'grade6', ?, ?, ?, ?, 'active', '{}', ?)")
        .run(reissueLicenseId, reissueStudentId, String(currentIranianYear()),
            new Date(Date.now() - 60000).toISOString(), new Date(Date.now() + 86400000).toISOString(),
            "old-device-binding", reissueNow);

    const oldClaims = { licenseId: reissueLicenseId, productId: "tahouri-edu",
        academicYear: String(currentIranianYear()), gradeScope: "grade6", studentId: reissueStudentId,
        validFrom: new Date(Date.now() - 60000).toISOString(),
        validUntil: new Date(Date.now() + 86400000).toISOString(),
        installationBinding: "old-device-binding", entitlementVersion: 1, deviceKeyId: "old-device-key" };
    const oldSignature = crypto.sign("RSA-SHA256", Buffer.from(JSON.stringify(oldClaims)), pair.privateKey).toString("base64");
    db.prepare("UPDATE licenses SET device_key_id = ?, device_public_key_jwk = ?, entitlement_json = ? WHERE license_id = ?")
        .run("old-device-key", JSON.stringify({ kty: "EC", crv: "P-256", x: "old-x", y: "old-y" }),
            JSON.stringify({ claims: oldClaims, signature: oldSignature, algorithm: "RSASSA-PKCS1-v1_5-SHA256" }), reissueLicenseId);

    const reissueUnauthenticated = await worker.fetch(new Request("https://api.example.test/api/admin/licenses/device-reissues", {
        method: "POST", headers: { origin: env.ADMIN_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ oldLicenseId: reissueLicenseId })
    }), env);
    assert.equal(reissueUnauthenticated.status, 401, "Device reissue requests must require an authenticated administrator.");
    const reissueCreated = await worker.fetch(new Request("https://api.example.test/api/admin/licenses/device-reissues", {
        method: "POST", headers: { origin: env.ADMIN_ORIGIN, "content-type": "application/json", cookie: adminCookie },
        body: JSON.stringify({ oldLicenseId: reissueLicenseId })
    }), env);
    assert.equal(reissueCreated.status, 201, "An authenticated administrator must be able to create a device handoff request.");
    const reissueBody = await reissueCreated.json();
    assert.match(reissueBody.request.code, /^THR-[A-F0-9]{24}$/, "Handoff code must contain 96 bits of cryptographic randomness.");
    assert.equal(reissueBody.request.studentId, reissueStudentId);
    assert.equal(Date.parse(reissueBody.request.expiresAt) - Date.parse(reissueBody.request.createdAt), 600000,
        "Handoff code must expire after ten minutes.");
    const storedReissue = db.prepare("SELECT * FROM admin_device_reissues WHERE request_id = ?")
        .get(reissueBody.request.requestId);
    assert.equal(storedReissue.code_hash, await sha256(reissueBody.request.code));
    assert(!JSON.stringify(storedReissue).includes(reissueBody.request.code),
        "The plaintext handoff code must never be stored in D1.");
    assert.equal(storedReissue.status, "pending");
    assert.equal(db.prepare("SELECT status FROM licenses WHERE license_id = ?").get(reissueLicenseId).status, "active",
        "Creating a handoff request must not revoke or mutate the old license.");
    const duplicateReissue = await worker.fetch(new Request("https://api.example.test/api/admin/licenses/device-reissues", {
        method: "POST", headers: { origin: env.ADMIN_ORIGIN, "content-type": "application/json", cookie: adminCookie },
        body: JSON.stringify({ oldLicenseId: reissueLicenseId })
    }), env);
    assert.equal(duplicateReissue.status, 409, "A second live handoff for the same license must be rejected.");
    const reissueList = await worker.fetch(new Request("https://api.example.test/api/admin/licenses/device-reissues", {
        headers: { cookie: adminCookie }
    }), env);
    assert.equal(reissueList.status, 200);
    const listedReissues = await reissueList.json();
    assert.equal(listedReissues.requests.length, 1);
    assert(!JSON.stringify(listedReissues).includes(reissueBody.request.code),
        "The handoff code must not be returned again by the list endpoint.");

    {
    const newDevicePair = await crypto.webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const newDeviceJwk = await crypto.webcrypto.subtle.exportKey("jwk", newDevicePair.publicKey);
    const newDeviceId = "new-device-key-" + crypto.randomUUID();
    const newBinding = "new-installation-" + crypto.randomUUID();
    const reissueChallengeResponse = await request(worker, env, "/api/students/device-reissues/challenge", "POST", {
        code: reissueBody.request.code, deviceKeyId: newDeviceId, publicKeyJwk: newDeviceJwk, installationBinding: newBinding
    });
    assert.equal(reissueChallengeResponse.status, 200, "A valid handoff code and new device public key must receive a proof challenge.");
    const reissueChallenge = await reissueChallengeResponse.json();
    assert.equal(reissueChallenge.studentId, reissueStudentId);
    assert.equal(db.prepare("SELECT status FROM admin_device_reissues WHERE request_id = ?").get(reissueBody.request.requestId).status, "pending");
    const reissueTimestamp = Date.now();
    const proofPayload = { purpose: "device-reissue", requestId: reissueBody.request.requestId,
        studentId: reissueStudentId, oldLicenseId: reissueLicenseId, deviceKeyId: newDeviceId, installationBinding: newBinding };
    const canonicalReissue = value => value === null || typeof value !== "object" ? JSON.stringify(value) :
        Array.isArray(value) ? "[" + value.map(canonicalReissue).join(",") + "]" :
        "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonicalReissue(value[key])).join(",") + "}";
    const proofMessage = reissueChallenge.nonce + "." + String(reissueTimestamp) + "." + canonicalReissue(proofPayload);
    const validSignature = Buffer.from(await crypto.webcrypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" }, newDevicePair.privateKey, new TextEncoder().encode(proofMessage))).toString("base64");
    const invalidProof = await request(worker, env, "/api/students/device-reissues/proof", "POST", {
        requestId: reissueBody.request.requestId, nonce: reissueChallenge.nonce, timestamp: reissueTimestamp, signature: "AA=="
    });
    assert.equal(invalidProof.status, 401, "An invalid device signature must not prove ownership.");
    assert.equal(db.prepare("SELECT status FROM admin_device_reissues WHERE request_id = ?").get(reissueBody.request.requestId).status, "pending");
    const validProof = await request(worker, env, "/api/students/device-reissues/proof", "POST", {
        requestId: reissueBody.request.requestId, nonce: reissueChallenge.nonce, timestamp: reissueTimestamp, signature: validSignature
    });
    assert.equal(validProof.status, 200, "The new device must prove possession of its non-exportable private key.");
    assert.equal((await validProof.json()).status, "proved");
    assert.equal(db.prepare("SELECT status FROM admin_device_reissues WHERE request_id = ?").get(reissueBody.request.requestId).status, "proved");
    assert.equal(db.prepare("SELECT status FROM licenses WHERE license_id = ?").get(reissueLicenseId).status, "active",
        "Proof alone must not revoke the old license.");
    const replayProof = await request(worker, env, "/api/students/device-reissues/proof", "POST", {
        requestId: reissueBody.request.requestId, nonce: reissueChallenge.nonce, timestamp: reissueTimestamp, signature: validSignature
    });
    assert.equal(replayProof.status, 409, "A device proof challenge must be one-time.");
    const unauthorizedFinalize = await worker.fetch(new Request("https://api.example.test/api/admin/licenses/device-reissues/finalize", {
        method: "POST", headers: { origin: env.ADMIN_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ requestId: reissueBody.request.requestId })
    }), env);
    assert.equal(unauthorizedFinalize.status, 401, "Finalization must require an authenticated administrator.");
    const finalize = await worker.fetch(new Request("https://api.example.test/api/admin/licenses/device-reissues/finalize", {
        method: "POST", headers: { origin: env.ADMIN_ORIGIN, "content-type": "application/json", cookie: adminCookie },
        body: JSON.stringify({ requestId: reissueBody.request.requestId })
    }), env);
    assert.equal(finalize.status, 200, "An administrator must be able to finalize a proved device transfer.");
    const finalized = await finalize.json();
    const replacement = db.prepare("SELECT * FROM licenses WHERE license_id = ?").get(finalized.replacementLicenseId);
    assert(replacement, "Finalization must create a replacement license.");
    assert.equal(replacement.status, "active");
    assert.equal(replacement.student_id, reissueStudentId);
    assert.equal(replacement.grade_id, "grade6");
    assert.equal(replacement.valid_until, oldClaims.validUntil, "Replacement must preserve the original expiry without extending validity.");
    assert.equal(replacement.installation_binding, newBinding);
    assert.equal(replacement.device_key_id, newDeviceId);
    assert.equal(db.prepare("SELECT status FROM licenses WHERE license_id = ?").get(reissueLicenseId).status, "revoked",
        "The old license is revoked only after the replacement license is inserted.");
    const replacementEnvelope = JSON.parse(replacement.entitlement_json);
    const replacementVerifier = crypto.createVerify("RSA-SHA256");
    replacementVerifier.update(JSON.stringify(replacementEnvelope.claims)); replacementVerifier.end();
    assert.equal(replacementVerifier.verify(pair.publicKey, Buffer.from(replacementEnvelope.signature, "base64")), true,
        "Replacement entitlement must be signed by the configured license signing key.");
    assert.equal(replacementEnvelope.claims.deviceKeyId, newDeviceId);
    const resultResponse = await request(worker, env, "/api/students/device-reissues/result?requestId=" +
        encodeURIComponent(reissueBody.request.requestId) + "&deviceKeyId=" + encodeURIComponent(newDeviceId), "GET");
    assert.equal(resultResponse.status, 200);
    const resultBody = await resultResponse.json();
    assert.equal(resultBody.ready, true);
    assert.equal(resultBody.entitlement.claims.licenseId, finalized.replacementLicenseId);
    const wrongDeviceResult = await request(worker, env, "/api/students/device-reissues/result?requestId=" +
        encodeURIComponent(reissueBody.request.requestId) + "&deviceKeyId=attacker-device", "GET");
    assert.equal((await wrongDeviceResult.json()).ready, false, "Only the proved device key may retrieve the replacement entitlement.");
    const finalizeReplay = await worker.fetch(new Request("https://api.example.test/api/admin/licenses/device-reissues/finalize", {
        method: "POST", headers: { origin: env.ADMIN_ORIGIN, "content-type": "application/json", cookie: adminCookie },
        body: JSON.stringify({ requestId: reissueBody.request.requestId })
    }), env);
    assert.equal(finalizeReplay.status, 409, "A completed transfer must not be finalized a second time.");
    }

    const invalidReissue = await worker.fetch(new Request("https://api.example.test/api/admin/licenses/device-reissues", {
        method: "POST", headers: { origin: env.ADMIN_ORIGIN, "content-type": "application/json", cookie: adminCookie },
        body: JSON.stringify({ oldLicenseId: "license-does-not-exist" })
    }), env);
    assert.equal(invalidReissue.status, 409, "Unknown or ineligible licenses must not create handoff requests.");

    // CSRF regression: a valid admin session must not authorize cross-origin mutations.
    const codeCountBeforeCsrf = Number(db.prepare("SELECT COUNT(*) AS count FROM activation_codes").get().count);
    const csrfBody = JSON.stringify({ gradeId: "grade6", academicYear: String(currentIranianYear()), count: 1 });
    const crossOriginMutation = await worker.fetch(new Request("https://api.example.test/api/admin/codes", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": "https://attacker.example", "cookie": adminCookie },
        body: csrfBody
    }), env);
    assert.equal(crossOriginMutation.status, 403,
        "An authenticated admin mutation from an untrusted Origin must be rejected.");

    const missingOriginMutation = await worker.fetch(new Request("https://api.example.test/api/admin/codes", {
        method: "POST",
        headers: { "content-type": "application/json", "cookie": adminCookie },
        body: csrfBody
    }), env);
    assert.equal(missingOriginMutation.status, 403,
        "An authenticated browser admin mutation without Origin must be rejected.");

    const simpleContentTypeMutation = await worker.fetch(new Request("https://api.example.test/api/admin/codes", {
        method: "POST",
        headers: { "content-type": "text/plain", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: csrfBody
    }), env);
    assert.equal(simpleContentTypeMutation.status, 415,
        "Admin mutations must reject simple text/plain content types.");

    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM activation_codes").get().count), codeCountBeforeCsrf,
        "Rejected CSRF attempts must not create activation codes.");
    const bulkCsrf = await worker.fetch(new Request("https://api.example.test/api/admin/codes/bulk", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": "https://attacker.example", "cookie": adminCookie },
        body: JSON.stringify({ studentIds: ["worker-test-student"] })
    }), env);
    assert.equal(bulkCsrf.status, 403, "Bulk code issuance must enforce the same trusted-Origin CSRF guard.");
    const bulkUnauthenticated = await worker.fetch(new Request("https://api.example.test/api/admin/codes/bulk", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN },
        body: JSON.stringify({ studentIds: ["worker-test-student"] })
    }), env);
    assert.equal(bulkUnauthenticated.status, 401, "Bulk code issuance must require an authenticated admin session.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM activation_codes").get().count), codeCountBeforeCsrf,
        "Rejected bulk requests must not create activation codes.");

    const registrationProfile = { studentId: "auto-register-profile", fullName: "پروفایل خودکار", gradeId: "grade6" };
    const publicRegistration = await request(worker, env, "/api/students/register", "POST", registrationProfile);
    assert.equal(publicRegistration.status, 410,
        "Public profile enrollment must be disabled and require an authenticated administrator import.");
    assert.deepEqual(await publicRegistration.json(), {
        ok: false,
        code: "enrollment_requires_admin",
        message: "ثبت عمومی پروفایل غیرفعال است؛ ورود پروفایل باید از پنل مدیریت انجام شود."
    });
    const repeatedPublicRegistration = await request(worker, env, "/api/students/register", "POST", registrationProfile);
    assert.equal(repeatedPublicRegistration.status, 410, "Repeated public enrollment attempts must remain disabled.");
    const publicRegistrationGet = await request(worker, env, "/api/students/register", "GET");
    assert.equal(publicRegistrationGet.status, 410, "The retired public enrollment route must not expose another method.");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM student_accounts WHERE student_id = ?").get(registrationProfile.studentId).count, 0,
        "Public enrollment attempts must not create student accounts.");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE event_type = 'student.registered'").get().count, 0,
        "Public enrollment attempts must not write student registration audit events.");

    const importedProfiles = [
        { studentId: "worker-test-student", fullName: "آزمایش دانش‌آموز", gradeId: "grade6" },
        { studentId: "student-1", fullName: "دانش‌آموز یک", gradeId: "grade6" },
        { studentId: "student-2", fullName: "دانش‌آموز دو", gradeId: "grade6" },
        { studentId: "student-future", fullName: "دانش‌آموز آینده", gradeId: "grade6" }
    ];
    const oversizedUnicodeBody = JSON.stringify({
        profiles: [{ studentId: "oversized-body-must-not-import", fullName: "آزمون", gradeId: "grade6" }],
        padding: "ا".repeat(33000)
    });
    assert(Buffer.byteLength(oversizedUnicodeBody, "utf8") > 65536,
        "The oversized Unicode regression fixture must exceed the byte limit.");
    const oversizedUnicodeImport = await worker.fetch(new Request("https://api.example.test/api/admin/students/import", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: oversizedUnicodeBody
    }), env);
    assert.equal(oversizedUnicodeImport.status, 413,
        "UTF-8 multibyte payloads over the byte limit must be rejected.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM student_accounts WHERE student_id = ?")
        .get("oversized-body-must-not-import").count), 0,
        "An oversized Unicode request must not create a student account.");

    const importResponse = await worker.fetch(new Request("https://api.example.test/api/admin/students/import", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ profiles: importedProfiles })
    }), env);
    assert.equal(importResponse.status, 200, "Existing profile import must succeed.");
    const importBody = await importResponse.json();
    assert.equal(importBody.imported, 4);
    assert.equal(importBody.alreadyRegistered, 0);
    const duplicateImport = await worker.fetch(new Request("https://api.example.test/api/admin/students/import", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ profiles: importedProfiles })
    }), env);
    assert.equal(duplicateImport.status, 200);
    assert.deepEqual(await duplicateImport.json(), { ok: true, imported: 0, alreadyRegistered: 4, total: 4 });
    const conflictImport = await worker.fetch(new Request("https://api.example.test/api/admin/students/import", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ profiles: [{ ...importedProfiles[0], fullName: "نام متفاوت" }] })
    }), env);
    assert.equal(conflictImport.status, 409, "Conflicting student IDs must not overwrite existing accounts.");
    const listedStudents = await worker.fetch(new Request("https://api.example.test/api/admin/students", {
        headers: { "origin": env.ADMIN_ORIGIN, "cookie": adminCookie }
    }), env);
    assert.equal(listedStudents.status, 200);
    assert.equal((await listedStudents.json()).students.length, 7, "Four administrator-imported profiles plus the guardian-link, invitation-race, and device-reissue fixtures should appear; public enrollment must not create accounts.");

    const bulkCodeCountBefore = Number(db.prepare("SELECT COUNT(*) AS count FROM activation_codes").get().count);
    const bulkCodesResponse = await worker.fetch(new Request("https://api.example.test/api/admin/codes/bulk", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ studentIds: importedProfiles.map(profile => profile.studentId) })
    }), env);
    assert.equal(bulkCodesResponse.status, 201, "Authenticated bulk issuance must create one current-year code per eligible profile.");
    const bulkCodesBody = await bulkCodesResponse.json();
    assert.equal(bulkCodesBody.count, 4);
    assert.equal(bulkCodesBody.academicYear, String(currentIranianYear()));
    assert.equal(bulkCodesBody.codes.length, 4);
    for (const profile of importedProfiles) {
        const issued = bulkCodesBody.codes.find(item => item.studentId === profile.studentId);
        assert.ok(issued, "Every requested profile must receive exactly one code.");
        assert.equal(issued.gradeId, profile.gradeId, "Bulk code grade must match the profile's current grade.");
        const stored = db.prepare("SELECT grade_id AS gradeId, academic_year AS academicYear, status FROM activation_codes WHERE code_hash = ?")
            .get(await sha256(issued.code));
        assert.deepEqual({ ...stored }, { gradeId: profile.gradeId, academicYear: String(currentIranianYear()), status: "active" });
    }
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE event_type = 'codes.created'").get().count), 4,
        "Each bulk-created code must have an individual audit event.");
    const duplicateBulk = await worker.fetch(new Request("https://api.example.test/api/admin/codes/bulk", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ studentIds: importedProfiles.map(profile => profile.studentId) })
    }), env);
    assert.equal(duplicateBulk.status, 409, "Bulk issuance must reject duplicate current-year issuance.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM activation_codes").get().count), bulkCodeCountBefore + 4,
        "A rejected duplicate bulk request must not create partial codes.");

    const manualProfile = {
        studentId: "manual-student-uuid-0001",
        fullName: "دانش‌آموز ثبت دستی",
        gradeId: "grade5"
    };
    const manualCreate = await worker.fetch(new Request("https://api.example.test/api/admin/students", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify(manualProfile)
    }), env);
    assert.equal(manualCreate.status, 201, "Manual student account registration must succeed.");
    assert.equal((await manualCreate.json()).student.studentId, manualProfile.studentId);

    const manualDuplicate = await worker.fetch(new Request("https://api.example.test/api/admin/students", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify(manualProfile)
    }), env);
    assert.equal(manualDuplicate.status, 200, "Repeated manual registration must be idempotent.");
    assert.equal((await manualDuplicate.json()).alreadyRegistered, true);

    const manualConflict = await worker.fetch(new Request("https://api.example.test/api/admin/students", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ ...manualProfile, fullName: "نام متعارض" })
    }), env);
    assert.equal(manualConflict.status, 409, "Manual registration must reject conflicting student IDs.");

    const manualCode = await worker.fetch(new Request("https://api.example.test/api/admin/codes", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ studentId: manualProfile.studentId, gradeId: "grade5", academicYear: String(currentIranianYear()), count: 1 })
    }), env);
    assert.equal(manualCode.status, 201, "An active registered student must be eligible for code issuance.");

    const manualFutureLicenseId = "lic_archived_student_future";
    db.prepare("INSERT INTO licenses (license_id, product_id, student_id, grade_id, academic_year, valid_from, valid_until, installation_binding, status, entitlement_json, created_at) VALUES (?, 'tahouri-edu', ?, 'grade5', ?, ?, ?, ?, 'future', '{}', ?)")
        .run(manualFutureLicenseId, manualProfile.studentId, String(currentIranianYear() + 1),
            new Date(Date.now() + 86400000).toISOString(), new Date(Date.now() + 366 * 86400000).toISOString(),
            "install-archived-future", new Date().toISOString());
    const archiveManual = await worker.fetch(new Request("https://api.example.test/api/admin/students/archive", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ studentId: manualProfile.studentId })
    }), env);
    assert.equal(archiveManual.status, 200, "Student archival must succeed.");
    const manualCodeValue = (await manualCode.json()).codes[0];
    assert.equal(db.prepare("SELECT status FROM activation_codes WHERE code_hash = ?").get(await sha256(manualCodeValue)).status, "revoked",
        "Archiving a student must revoke their unused active codes.");
    assert.equal(db.prepare("SELECT status FROM licenses WHERE license_id = ?").get(manualFutureLicenseId).status, "revoked",
        "Archiving a student must also revoke future license reservations.");

    const archivedCode = await worker.fetch(new Request("https://api.example.test/api/admin/codes", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ studentId: manualProfile.studentId, gradeId: "grade5", academicYear: String(currentIranianYear()), count: 1 })
    }), env);
    assert.equal(archivedCode.status, 409, "Archived students must not receive new activation codes.");

    const archivedImport = await worker.fetch(new Request("https://api.example.test/api/admin/students/import", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ profiles: [manualProfile] })
    }), env);
    assert.equal(archivedImport.status, 409, "Archived student IDs must not be silently reactivated.");

    const singleCodeAuditBefore = Number(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE event_type = 'codes.created'").get().count);
    const createCodes = await worker.fetch(new Request("https://api.example.test/api/admin/codes", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ studentId: "worker-test-student", gradeId: "grade7", academicYear: String(currentIranianYear() + 1), renewalMode: "promotion", count: 2 })
    }), env);
    assert.equal(createCodes.status, 201, "Worker admin code creation must succeed.");
    const createdCodes = await createCodes.json();
    assert.equal(createdCodes.codes.length, 2);
    const createdHash = await sha256(createdCodes.codes[0]);
    assert.equal(db.prepare("SELECT status FROM activation_codes WHERE code_hash = ?").get(createdHash).status, "active");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE event_type = 'codes.created'").get().count), singleCodeAuditBefore + 1,
        "Code creation must write its audit event in the same D1 batch.");

    const revokeCode = await worker.fetch(new Request("https://api.example.test/api/admin/codes/revoke", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ code: createdCodes.codes[0] })
    }), env);
    assert.equal(revokeCode.status, 200, "Worker admin code revocation must succeed.");
    assert.equal(db.prepare("SELECT status FROM activation_codes WHERE code_hash = ?").get(createdHash).status, "revoked");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE event_type = 'code.revoked'").get().count), 1,
        "Code revocation must write its audit event atomically.");

    const health = await request(worker, env, "/api/health", "GET");
    assert.equal(health.status, 200, "Health must be ready with D1 schema and signing key.");
    assert.equal((await health.json()).capabilities.licenseActivation, true);

    const year = currentIranianYear();
    const code = "THR-GRADE6-" + year + "-ONE-TIME-TEST";
    const codeHash = await sha256(code);
    db.prepare("INSERT INTO activation_codes (code_hash, code_preview, product_id, student_id, grade_id, academic_year, renewal_mode, status, created_at) VALUES (?, ?, 'tahouri-edu', 'student-1', 'grade6', ?, 'promotion', 'active', ?)")
        .run(codeHash, code.slice(0, 7) + "…" + code.slice(-6), String(year), new Date().toISOString());

    // The public activation endpoint must reject missing/untrusted browser origins and
    // simple content types before writing even an activation-attempt audit event.
    const activationAttemptsBeforeGuards = Number(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE event_type = 'activation.attempt'").get().count);
    const missingOriginActivation = await request(worker, env, "/api/licenses/activate", "POST", {
        code, gradeId: "grade6", studentId: "student-1", installationId: "install-no-origin"
    }, null);
    assert.equal(missingOriginActivation.status, 403,
        "Activation requests without an explicit Origin must be rejected.");
    const simpleContentTypeActivation = await request(worker, env, "/api/licenses/activate", "POST", {
        code, gradeId: "grade6", studentId: "student-1", installationId: "install-simple-content-type"
    }, "https://asada100.github.io", "203.0.113.10", "text/plain");
    assert.equal(simpleContentTypeActivation.status, 415,
        "Activation requests using a simple text/plain content type must be rejected.");
    const activationAttemptsAfterGuards = Number(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE event_type = 'activation.attempt'").get().count);
    assert.equal(activationAttemptsAfterGuards, activationAttemptsBeforeGuards,
        "Rejected activation request guards must not write activation-attempt audit events.");
    assert.equal(db.prepare("SELECT status FROM activation_codes WHERE code_hash = ?").get(codeHash).status, "active",
        "Rejected activation request guards must not consume the activation code.");

    const wrongStudent = await request(worker, env, "/api/licenses/activate", "POST", {
        code, gradeId: "grade6", studentId: "student-2", installationId: "install-wrong-student"
    });
    assert.equal(wrongStudent.status, 409, "A code must not activate a different registered student's profile.");
    assert.equal(db.prepare("SELECT status FROM activation_codes WHERE code_hash = ?").get(codeHash).status, "active",
        "A student ID mismatch must not consume the activation code.");

    const unregisteredCode = "THR-UNREGISTERED-" + year + "-TEST";
    const unregisteredHash = await sha256(unregisteredCode);
    db.prepare("INSERT INTO activation_codes (code_hash, code_preview, product_id, student_id, grade_id, academic_year, renewal_mode, status, created_at) VALUES (?, ?, 'tahouri-edu', 'student-not-registered', 'grade6', ?, 'promotion', 'active', ?)")
        .run(unregisteredHash, "UNREG…TEST", String(year), new Date().toISOString());
    const unregisteredAttempt = await request(worker, env, "/api/licenses/activate", "POST", {
        code: unregisteredCode, gradeId: "grade6", studentId: "student-not-registered", installationId: "install-unregistered"
    });
    assert.equal(unregisteredAttempt.status, 409, "A code bound to an unregistered student must not activate.");
    assert.equal(db.prepare("SELECT status FROM activation_codes WHERE code_hash = ?").get(unregisteredHash).status, "active",
        "An unregistered student attempt must not consume the code.");

    const legacyCode = "THR-LEGACY-UNBOUND-" + year + "-TEST";
    const legacyHash = await sha256(legacyCode);
    db.prepare("INSERT INTO activation_codes (code_hash, code_preview, product_id, student_id, grade_id, academic_year, renewal_mode, status, created_at) VALUES (?, ?, 'tahouri-edu', NULL, 'grade6', ?, 'promotion', 'active', ?)")
        .run(legacyHash, "LEGACY…TEST", String(year), new Date().toISOString());
    const legacyAttempt = await request(worker, env, "/api/licenses/activate", "POST", {
        code: legacyCode, gradeId: "grade6", studentId: "student-1", installationId: "install-legacy"
    });
    assert.equal(legacyAttempt.status, 409, "A legacy unbound activation code must not activate a student profile.");
    assert.equal(db.prepare("SELECT status FROM activation_codes WHERE code_hash = ?").get(legacyHash).status, "active",
        "A legacy unbound code must remain unused after rejection.");

    const wrongGrade = await request(worker, env, "/api/licenses/activate", "POST", {
        code, gradeId: "grade5", studentId: "student-1", installationId: "install-1"
    });
    assert.equal(wrongGrade.status, 400);
    assert.equal(db.prepare("SELECT status FROM activation_codes WHERE code_hash = ?").get(codeHash).status, "active");

    // Simulate another request consuming the code just before this request's D1 batch.
    // A profile archived after preflight but before the atomic D1 batch must not consume a code.
    const archiveRaceStudent = "student-archive-race";
    db.prepare("INSERT INTO student_accounts (student_id, full_name, grade_id, status, activation_status, created_at, updated_at) VALUES (?, ?, 'grade6', 'active', 'inactive', ?, ?)")
        .run(archiveRaceStudent, "آزمون بایگانی هم‌زمان", new Date().toISOString(), new Date().toISOString());
    const archiveRaceCode = "THR-ARCHIVE-RACE-" + year + "-TEST";
    const archiveRaceHash = await sha256(archiveRaceCode);
    db.prepare("INSERT INTO activation_codes (code_hash, code_preview, product_id, student_id, grade_id, academic_year, renewal_mode, status, created_at) VALUES (?, ?, 'tahouri-edu', ?, 'grade6', ?, 'promotion', 'active', ?)")
        .run(archiveRaceHash, "ARCHIVE…TEST", archiveRaceStudent, String(year), new Date().toISOString());
    const originalArchiveBatch = D1.batch;
    let injectConcurrentArchive = true;
    D1.batch = async statements => {
        if (injectConcurrentArchive) {
            injectConcurrentArchive = false;
            db.prepare("UPDATE student_accounts SET status = 'archived', updated_at = ? WHERE student_id = ? AND status = 'active'")
                .run(new Date().toISOString(), archiveRaceStudent);
        }
        return originalArchiveBatch.call(D1, statements);
    };
    const archiveRaceLoser = await request(worker, env, "/api/licenses/activate", "POST", {
        code: archiveRaceCode, gradeId: "grade6", studentId: archiveRaceStudent, installationId: "install-archive-race"
    }, "https://asada100.github.io", "203.0.113.99");
    D1.batch = originalArchiveBatch;
    assert.equal(archiveRaceLoser.status, 409, "An account archived immediately before the activation batch must be rejected.");
    assert.equal(db.prepare("SELECT status FROM activation_codes WHERE code_hash = ?").get(archiveRaceHash).status, "active",
        "A concurrent account archive must prevent activation-code consumption.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM licenses WHERE code_hash = ?").get(archiveRaceHash).count), 0,
        "A concurrent account archive must not create a license.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE code_hash = ?").get(archiveRaceHash).count), 0,
        "A concurrent account archive must not create an activation audit event.");

    const raceCode = "THR-RACE-" + year + "-TEST";
    const raceHash = await sha256(raceCode);
    db.prepare("UPDATE student_accounts SET activation_status = 'inactive' WHERE student_id = 'student-2'").run();
    db.prepare("INSERT INTO activation_codes (code_hash, code_preview, product_id, student_id, grade_id, academic_year, renewal_mode, status, created_at) VALUES (?, ?, 'tahouri-edu', 'student-2', 'grade6', ?, 'promotion', 'active', ?)")
        .run(raceHash, "RACE…TEST", String(year), new Date().toISOString());
    const originalBatch = D1.batch;
    let injectConcurrentConsumption = true;
    D1.batch = async statements => {
        if (injectConcurrentConsumption) {
            injectConcurrentConsumption = false;
            db.prepare("UPDATE activation_codes SET status = 'used', used_at = ?, license_id = 'lic_concurrent_winner' WHERE code_hash = ? AND status = 'active'")
                .run(new Date().toISOString(), raceHash);
        }
        return originalBatch.call(D1, statements);
    };
    const raceLoser = await request(worker, env, "/api/licenses/activate", "POST", {
        code: raceCode, gradeId: "grade6", studentId: "student-2", installationId: "install-race-loser"
    });
    D1.batch = originalBatch;
    assert.equal(raceLoser.status, 409, "A request that loses the one-time-code race must be rejected.");
    assert.equal(db.prepare("SELECT activation_status FROM student_accounts WHERE student_id = 'student-2'").get().activation_status, "inactive",
        "A losing activation race must not mark the student account as activated.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM licenses WHERE code_hash = ?").get().count), 0,
        "A losing activation race must not create a license.");

    const devicePair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const devicePublicKeyJwk = devicePair.publicKey.export({ format: "jwk" });
    const deviceKeyId = "device-test-1";
    const activated = await request(worker, env, "/api/licenses/activate", "POST", {
        code, gradeId: "grade6", studentId: "student-1", installationId: "install-1",
        deviceKeyId, devicePublicKeyJwk
    });
    assert.equal(activated.status, 200, "Valid one-time activation must succeed.");
    const activationBody = await activated.json();
    assert.equal(activationBody.valid, true);
    assert.equal(activationBody.entitlement.claims.studentId, "student-1");
    assert.equal(activationBody.entitlement.claims.gradeScope, "grade6");
    assert.equal(activationBody.entitlement.claims.deviceKeyId, deviceKeyId, "Signed entitlement must include the device key binding.");

    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(JSON.stringify(activationBody.entitlement.claims));
    verifier.end();
    assert.equal(verifier.verify(pair.publicKey, Buffer.from(activationBody.entitlement.signature, "base64")), true);

    const stored = db.prepare("SELECT status, license_id FROM activation_codes WHERE code_hash = ?").get(codeHash);
    assert.equal(stored.status, "used");
    assert.equal(stored.license_id, activationBody.entitlement.claims.licenseId);
    const boundLicense = db.prepare("SELECT device_key_id, device_public_key_jwk FROM licenses WHERE license_id = ?").get(stored.license_id);
    assert.equal(boundLicense.device_key_id, deviceKeyId, "Device key ID must be committed with the license.");
    assert.deepEqual(JSON.parse(boundLicense.device_public_key_jwk), devicePublicKeyJwk, "Device public key must be committed with the license.");
    assert.equal(db.prepare("SELECT activation_status FROM student_accounts WHERE student_id = 'student-1'").get().activation_status, "active", "Successful activation must mark the profile active.");


    const registerDevice = await request(worker, env, "/api/students/device/register", "POST", {
        licenseId: stored.license_id, studentId: "student-1", installationBinding: "install-1",
        deviceId: deviceKeyId, publicKey: devicePublicKeyJwk
    });
    assert.equal(registerDevice.status, 200, "The pre-bound device key must register for progress sync.");
    const wrongDevice = await request(worker, env, "/api/students/device/register", "POST", {
        licenseId: stored.license_id, studentId: "student-1", installationBinding: "install-1",
        deviceId: "attacker-device", publicKey: devicePublicKeyJwk
    });
    assert.equal(wrongDevice.status, 403, "A different device ID must not claim an activated license.");
    const challengeResponse = await request(worker, env, "/api/students/sync/challenge", "POST", {
        licenseId: stored.license_id, deviceId: deviceKeyId
    });
    assert.equal(challengeResponse.status, 200, "A valid bound device must receive a one-time challenge.");
    const challengeBody = await challengeResponse.json();
    const snapshot = {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        statistics: { overall: { totalActivities: 1, totalScore: 90, averageScore: 90, bestScore: 90, totalCorrect: 9, totalWrong: 1 }, subjects: {}, chapters: {}, activities: {} },
        dailyLearning: { days: {}, currentStreak: 1, bestStreak: 1, lastCompletedDate: new Date().toISOString().slice(0,10) }
    };
    const canonical = value => {
        if (value === null || typeof value !== "object") return JSON.stringify(value);
        if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
        return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
    };
    const timestamp = Date.now();
    const signedText = challengeBody.nonce + "." + String(timestamp) + "." + canonical(snapshot);
    const signature = crypto.sign("sha256", Buffer.from(signedText), { key: devicePair.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
    const syncPayload = { licenseId: stored.license_id, deviceId: deviceKeyId, nonce: challengeBody.nonce, timestamp, signature, snapshot };
    const invalidProof = await request(worker, env, "/api/students/progress/sync", "POST", {
        ...syncPayload, signature: Buffer.alloc(64).toString("base64")
    });
    assert.equal(invalidProof.status, 401, "An invalid device signature must be rejected.");
    const invalidSignature = await request(worker, env, "/api/students/progress/sync", "POST", {
        ...syncPayload, signature: Buffer.from("invalid-signature").toString("base64")
    });
    assert.equal(invalidSignature.status, 401, "A request with an invalid device signature must be rejected without consuming its challenge.");
    const synced = await request(worker, env, "/api/students/progress/sync", "POST", syncPayload);
    assert.equal(synced.status, 200, "A signed progress snapshot must be accepted.");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM student_progress_snapshots WHERE student_id='student-1'").get().count), 1);
    const replay = await request(worker, env, "/api/students/progress/sync", "POST", syncPayload);
    assert.equal(replay.status, 409, "A consumed challenge must reject replayed progress.");
    const unauthenticatedReport = await request(worker, env, "/api/guardians/students/student-1/report", "GET", undefined);
    assert.equal(unauthenticatedReport.status, 401, "Guardian report API must require an authenticated guardian.");

    const reportGuardianNow = new Date().toISOString();
    const reportGuardianId = "guardian-progress-report-test";
    const reportContactId = "guardian-progress-report-contact";
    const reportToken = crypto.randomBytes(32).toString("hex");
    const reportSessionHash = await sha256(reportToken);
    db.prepare("INSERT INTO guardian_accounts (guardian_account_id, full_name, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)")
        .run(reportGuardianId, "Guardian Progress Report Test", reportGuardianNow, reportGuardianNow);
    db.prepare("INSERT INTO guardian_contacts (contact_id, guardian_account_id, contact_type, normalized_value, display_value, status, verified_at, created_at, updated_at) VALUES (?, ?, 'mobile', ?, ?, 'verified', ?, ?, ?)")
        .run(reportContactId, reportGuardianId, "+989120000211", "09120000211", reportGuardianNow, reportGuardianNow, reportGuardianNow);
    db.prepare("INSERT INTO guardian_sessions (session_hash, guardian_account_id, contact_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
        .run(reportSessionHash, reportGuardianId, reportContactId, reportGuardianNow, new Date(Date.now() + 3600000).toISOString());
    db.prepare("INSERT INTO guardian_student_links (guardian_account_id, student_id, relationship, status, created_at, updated_at) VALUES (?, ?, 'guardian', 'active', ?, ?)")
        .run(reportGuardianId, "student-1", reportGuardianNow, reportGuardianNow);
    const authorizedReport = await worker.fetch(new Request(
        "https://api.example.test/api/guardians/students/student-1/report",
        { method: "GET", headers: { Origin: env.APP_ORIGIN, Authorization: "Bearer " + reportToken } }
    ), env);
    assert.equal(authorizedReport.status, 200, "An actively linked guardian must receive the report.");
    const authorizedReportBody = await authorizedReport.json();
    assert.equal(authorizedReportBody.available, true);
    assert.equal(authorizedReportBody.reports[0].report.statistics.overall.totalActivities, 1);

    db.prepare("UPDATE guardian_student_links SET status='revoked', updated_at=? WHERE guardian_account_id=? AND student_id=?")
        .run(new Date().toISOString(), reportGuardianId, "student-1");
    const revokedReport = await worker.fetch(new Request(
        "https://api.example.test/api/guardians/students/student-1/report",
        { method: "GET", headers: { Origin: env.APP_ORIGIN, Authorization: "Bearer " + reportToken } }
    ), env);
    assert.equal(revokedReport.status, 404, "A revoked guardian-student link must deny report access.");

    const status = await request(worker, env, "/api/licenses/status?licenseId=" + encodeURIComponent(stored.license_id), "GET");
    assert.equal(status.status, 200);
    assert.deepEqual(await status.json(), { ok: true, valid: true },
        "Public license status must not disclose student identity, grade, academic year, or validity dates.");
    assert.equal(db.prepare("SELECT status FROM licenses WHERE license_id = ?").get(stored.license_id).status,
        "active", "A status GET must not change the license record.");

    const archiveActivatedStudent = await worker.fetch(new Request("https://api.example.test/api/admin/students/archive", {
        method: "POST",
        headers: { "content-type": "application/json", "origin": env.ADMIN_ORIGIN, "cookie": adminCookie },
        body: JSON.stringify({ studentId: "student-1" })
    }), env);
    assert.equal(archiveActivatedStudent.status, 200, "Archiving a student with an active license must succeed.");
    assert.equal(db.prepare("SELECT status FROM licenses WHERE license_id = ?").get(stored.license_id).status,
        "revoked", "Archiving a student must revoke their existing active license.");
    const archivedStudentStatus = await request(worker, env,
        "/api/licenses/status?licenseId=" + encodeURIComponent(stored.license_id), "GET");
    assert.deepEqual(await archivedStudentStatus.json(), { ok: true, valid: false },
        "A license belonging to an archived student must no longer validate.");

    const duplicate = await request(worker, env, "/api/licenses/activate", "POST", {
        code, gradeId: "grade6", studentId: "student-2", installationId: "install-2"
    });
    assert.equal(duplicate.status, 409);

    db.prepare("UPDATE licenses SET status = 'revoked' WHERE license_id = ?").run(stored.license_id);
    const revoked = await request(worker, env, "/api/licenses/status?licenseId=" + encodeURIComponent(stored.license_id), "GET");
    assert.deepEqual(await revoked.json(), { ok: true, valid: false },
        "Revoked and unknown licenses must have the same public response shape.");
    const unknownStatus = await request(worker, env,
        "/api/licenses/status?licenseId=lic_unknown_privacy_test", "GET");
    assert.equal(unknownStatus.status, 200);
    assert.deepEqual(await unknownStatus.json(), { ok: true, valid: false },
        "Unknown license IDs must be indistinguishable from revoked licenses.");

    const futureStudent = "student-future";
    const now = Date.now();
    db.prepare("INSERT INTO licenses (license_id, product_id, student_id, grade_id, academic_year, valid_from, valid_until, installation_binding, status, entitlement_json, created_at) VALUES (?, 'tahouri-edu', ?, 'grade6', ?, ?, ?, ?, 'active', '{}', ?)")
        .run("lic_current_future_test", futureStudent, String(year),
            new Date(now - 86400000).toISOString(), new Date(now + 86400000).toISOString(),
            "install-future", new Date().toISOString());

    const futureCode = "THR-GRADE7-" + (year + 1) + "-FUTURE-TEST";
    const futureHash = await sha256(futureCode);
    db.prepare("INSERT INTO activation_codes (code_hash, code_preview, product_id, student_id, grade_id, academic_year, renewal_mode, status, created_at) VALUES (?, ?, 'tahouri-edu', 'student-future', 'grade7', ?, 'promotion', 'active', ?)")
        .run(futureHash, futureCode.slice(0, 7) + "…" + futureCode.slice(-6),
            String(year + 1), new Date().toISOString());

    const wrongRenewalMode = await request(worker, env, "/api/licenses/activate", "POST", {
        code: futureCode, gradeId: "grade7", studentId: futureStudent,
        installationId: "install-future", renewalMode: "repeat"
    });
    assert.equal(wrongRenewalMode.status, 409, "Future renewal mode must match the code's issued mode.");
    assert.equal(db.prepare("SELECT status FROM activation_codes WHERE code_hash = ?").get(futureHash).status,
        "active", "A renewal-mode mismatch must not consume the code.");

    const futureActivation = await request(worker, env, "/api/licenses/activate", "POST", {
        code: futureCode, gradeId: "grade7", studentId: futureStudent,
        installationId: "install-future", renewalMode: "promotion"
    });
    assert.equal(futureActivation.status, 200, "A valid next-grade reservation must succeed.");
    const futureBody = await futureActivation.json();
    assert.equal(futureBody.renewalStored, true);
    const futureLicense = db.prepare("SELECT status FROM licenses WHERE license_id = ?")
        .get(futureBody.entitlement.claims.licenseId);
    assert.equal(futureLicense.status, "future");

    const futureStatus = await request(worker, env,
        "/api/licenses/status?licenseId=" + encodeURIComponent(futureBody.entitlement.claims.licenseId), "GET");
    assert.equal(futureStatus.status, 200);
    assert.deepEqual(await futureStatus.json(), { ok: true, valid: false },
        "A future-dated reservation must not be reported as currently active or disclose its state.");

    const dueFutureLicenseId = "lic_due_future_readonly_test";
    db.prepare("INSERT INTO licenses (license_id, product_id, student_id, grade_id, academic_year, valid_from, valid_until, installation_binding, status, entitlement_json, created_at) VALUES (?, 'tahouri-edu', ?, 'grade6', ?, ?, ?, ?, 'future', '{}', ?)")
        .run(dueFutureLicenseId, futureStudent, String(year),
            new Date(now - 86400000).toISOString(), new Date(now + 86400000).toISOString(),
            "install-future", new Date().toISOString());
    const dueFutureStatus = await request(worker, env,
        "/api/licenses/status?licenseId=" + encodeURIComponent(dueFutureLicenseId), "GET");
    assert.equal(dueFutureStatus.status, 200);
    assert.deepEqual(await dueFutureStatus.json(), { ok: true, valid: true },
        "A future status whose validity window has begun must be effective without a write.");
    assert.equal(db.prepare("SELECT status FROM licenses WHERE license_id = ?").get(dueFutureLicenseId).status,
        "future", "GET must not persist a future-to-active status transition.");
    const repeatedDueFutureStatus = await request(worker, env,
        "/api/licenses/status?licenseId=" + encodeURIComponent(dueFutureLicenseId), "GET");
    assert.deepEqual(await repeatedDueFutureStatus.json(), { ok: true, valid: true });
    assert.equal(db.prepare("SELECT status FROM licenses WHERE license_id = ?").get(dueFutureLicenseId).status,
        "future", "Repeated GET requests must remain read-only.");

    const repeatCode = "THR-GRADE6-" + (year + 1) + "-REPEAT-TEST";
    const repeatHash = await sha256(repeatCode);
    db.prepare("INSERT INTO activation_codes (code_hash, code_preview, product_id, student_id, grade_id, academic_year, renewal_mode, status, created_at) VALUES (?, ?, 'tahouri-edu', 'student-future', 'grade6', ?, 'repeat', 'active', ?)")
        .run(repeatHash, repeatCode.slice(0, 7) + "…" + repeatCode.slice(-6),
            String(year + 1), new Date().toISOString());
    const repeatActivation = await request(worker, env, "/api/licenses/activate", "POST", {
        code: repeatCode, gradeId: "grade6", studentId: futureStudent,
        installationId: "install-future", renewalMode: "repeat"
    });
    assert.equal(repeatActivation.status, 200, "A valid same-grade repeat reservation must succeed.");
    assert.equal((await repeatActivation.json()).renewalStored, true);

    // Worker-level guardian integration: OTP verification, one-time invitation acceptance,
    // per-guardian student isolation, and session revocation. All records are synthetic/in-memory.
    async function registerTestGuardian(fullName, mobile, ip) {
        const start = await request(worker, env, "/api/guardians/otp/request", "POST",
            { fullName, mobile }, "https://asada100.github.io", ip);
        assert.equal(start.status, 202, "Synthetic guardian OTP request must succeed.");
        const challenge = await start.json();
        assert.match(challenge.testCode || "", /^\d{6}$/);
        const verified = await request(worker, env, "/api/guardians/otp/verify", "POST",
            { challengeId: challenge.challengeId, code: challenge.testCode },
            "https://asada100.github.io", ip);
        assert.equal(verified.status, 200, "Synthetic guardian OTP verification must succeed.");
        const session = await verified.json();
        assert.match(session.sessionToken || "", /^[a-f0-9]{64}$/);
        return session.sessionToken;
    }
    async function guardianApi(pathName, method, body, token) {
        const headers = {
            origin: "https://asada100.github.io",
            "content-type": "application/json",
            authorization: "Bearer " + token
        };
        return worker.fetch(new Request("https://api.example.test" + pathName, {
            method, headers, body: body === undefined ? undefined : JSON.stringify(body)
        }), env);
    }

    const guardianAToken = await registerTestGuardian(
        "Guardian Isolation A", "09120007891", "203.0.113.181");
    const guardianBToken = await registerTestGuardian(
        "Guardian Isolation B", "09120007892", "203.0.113.182");
    const guardianStudentA = "guardian-isolation-student-a";
    const guardianStudentB = "guardian-isolation-student-b";
    const guardianNow = new Date().toISOString();
    for (const [studentId, fullName] of [
        [guardianStudentA, "Synthetic Student A"],
        [guardianStudentB, "Synthetic Student B"]
    ]) {
        db.prepare("INSERT INTO student_accounts (student_id, full_name, grade_id, status, created_at, updated_at) VALUES (?, ?, 'grade6', 'active', ?, ?)")
            .run(studentId, fullName, guardianNow, guardianNow);
    }
    const guardianAInitial = await guardianApi("/api/guardians/students", "GET", undefined, guardianAToken);
    const guardianBInitial = await guardianApi("/api/guardians/students", "GET", undefined, guardianBToken);
    assert.deepEqual((await guardianAInitial.json()).students, []);
    assert.deepEqual((await guardianBInitial.json()).students, []);

    const guardianAAccept = await guardianApi("/api/guardians/invitations/accept", "POST",
        { invitationToken: "a".repeat(64) }, guardianAToken);
    const guardianBAccept = await guardianApi("/api/guardians/invitations/accept", "POST",
        { invitationToken: "b".repeat(64) }, guardianBToken);
    assert.equal(guardianAAccept.status, 410, "Guardian A cannot link through legacy invitation acceptance.");
    assert.equal(guardianBAccept.status, 410, "Guardian B cannot link through legacy invitation acceptance.");

    const guardianAStudentsBeforeApproval = await guardianApi("/api/guardians/students", "GET", undefined, guardianAToken);
    const guardianBStudentsBeforeApproval = await guardianApi("/api/guardians/students", "GET", undefined, guardianBToken);
    assert.equal(guardianAStudentsBeforeApproval.status, 200);
    assert.equal(guardianBStudentsBeforeApproval.status, 200);
    assert.deepEqual((await guardianAStudentsBeforeApproval.json()).students, [],
        "Guardian A must have no linked students before student-device approval.");
    assert.deepEqual((await guardianBStudentsBeforeApproval.json()).students, [],
        "Guardian B must have no linked students before student-device approval.");

    // Use a dedicated active synthetic student/license; student-1 was intentionally archived earlier.
    const guardianDeviceStudentId = "guardian-device-flow-student";
    const guardianDeviceLicenseId = "lic_guardian_device_flow";
    const guardianDeviceBinding = "guardian-device-flow-installation";
    const guardianDeviceKeyId = "guardian-device-flow-key";
    const guardianDeviceNow = new Date().toISOString();
    const guardianDeviceUntil = new Date(Date.now() + 86400000).toISOString();
    const guardianDevicePair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const guardianDevicePublicJwk = guardianDevicePair.publicKey.export({ format: "jwk" });
    db.prepare("INSERT INTO student_accounts (student_id, full_name, grade_id, status, activation_status, created_at, updated_at) VALUES (?, ?, 'grade6', 'active', 'active', ?, ?)")
        .run(guardianDeviceStudentId, "Synthetic Guardian Approval Student", guardianDeviceNow, guardianDeviceNow);
    const guardianDeviceClaims = {
        productId: "tahouri-edu", licenseId: guardianDeviceLicenseId,
        studentId: guardianDeviceStudentId, gradeScope: "grade6",
        installationBinding: guardianDeviceBinding, deviceKeyId: guardianDeviceKeyId,
        academicYear: String(year)
    };
    const guardianDeviceSigner = crypto.createSign("RSA-SHA256");
    guardianDeviceSigner.update(JSON.stringify(guardianDeviceClaims));
    guardianDeviceSigner.end();
    const guardianDeviceEntitlement = JSON.stringify({
        claims: guardianDeviceClaims,
        signature: guardianDeviceSigner.sign(pair.privateKey, "base64")
    });
    db.prepare("INSERT INTO licenses (license_id, product_id, student_id, grade_id, academic_year, valid_from, valid_until, installation_binding, status, entitlement_json, device_key_id, device_public_key_jwk, created_at) VALUES (?, 'tahouri-edu', ?, 'grade6', ?, ?, ?, ?, 'active', ?, ?, ?, ?)")
        .run(guardianDeviceLicenseId, guardianDeviceStudentId, String(year),
            new Date(Date.now() - 60000).toISOString(), guardianDeviceUntil,
            guardianDeviceBinding, guardianDeviceEntitlement, guardianDeviceKeyId,
            JSON.stringify(guardianDevicePublicJwk), guardianDeviceNow);
    const guardianDeviceSnapshot = JSON.stringify({
        schemaVersion: 1, generatedAt: guardianDeviceNow,
        statistics: { overall: { totalActivities: 4, totalScore: 360, averageScore: 90, bestScore: 90, totalCorrect: 36, totalWrong: 4 }, subjects: {}, chapters: {}, activities: {} },
        dailyLearning: { days: {}, currentStreak: 2, bestStreak: 2, lastCompletedDate: guardianDeviceNow.slice(0, 10) }
    });
    db.prepare("INSERT INTO student_progress_snapshots (snapshot_id, student_id, license_id, device_key_id, schema_version, snapshot_date, payload_json, payload_hash, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)")
        .run("snapshot_guardian_device_flow", guardianDeviceStudentId, guardianDeviceLicenseId,
            guardianDeviceKeyId, guardianDeviceNow.slice(0, 10), guardianDeviceSnapshot,
            await sha256(guardianDeviceSnapshot), guardianDeviceNow);

    // Exercise the complete in-memory parent -> student -> signed approval -> report path.
    const realFlowRequest = await guardianApi("/api/guardians/link-requests", "POST",
        { studentId: guardianDeviceStudentId }, guardianAToken);
    assert.equal(realFlowRequest.status, 202, "An authenticated guardian request must be accepted.");
    const realFlowRequestBody = await realFlowRequest.json();
    assert.equal(realFlowRequestBody.requestReceived, true);

    async function signedGuardianDeviceRequest(pathName, purpose, requestId = "", decision = "", signatureOverride) {
        const challengeResponse = await request(worker, env,
            "/api/students/guardian-link-requests/challenge", "POST",
            { licenseId: guardianDeviceLicenseId, deviceId: guardianDeviceKeyId });
        const challengeText = await challengeResponse.clone().text();
        assert.equal(challengeResponse.status, 200,
            "The active synthetic student device must receive a one-time proof challenge: " + challengeText);
        const challenge = JSON.parse(challengeText);
        const timestamp = Date.now();
        const signedPayload = { purpose, requestId, decision };
        const signedText = challenge.nonce + "." + String(timestamp) + "." + canonical(signedPayload);
        const signature = signatureOverride || crypto.sign("sha256", Buffer.from(signedText), {
            key: guardianDevicePair.privateKey, dsaEncoding: "ieee-p1363"
        }).toString("base64");
        const body = {
            licenseId: guardianDeviceLicenseId, deviceId: guardianDeviceKeyId,
            nonce: challenge.nonce, timestamp, signature
        };
        if (pathName.endsWith("/resolve")) {
            body.requestId = requestId;
            body.decision = decision;
        }
        return request(worker, env, pathName, "POST", body);
    }

    const forgedPending = await signedGuardianDeviceRequest(
        "/api/students/guardian-link-requests/pending", "pending", "", "",
        Buffer.alloc(64).toString("base64"));
    assert.equal(forgedPending.status, 401,
        "A forged ECDSA proof must not expose pending guardian requests.");

    const pendingForStudent = await signedGuardianDeviceRequest(
        "/api/students/guardian-link-requests/pending", "pending");
    assert.equal(pendingForStudent.status, 200);
    const pendingBody = await pendingForStudent.json();
    assert.equal(pendingBody.requests.length, 1);
    assert.equal(pendingBody.requests[0].guardianName, "Guardian Isolation A");
    const approvedRequestId = pendingBody.requests[0].requestId;

    const approval = await signedGuardianDeviceRequest(
        "/api/students/guardian-link-requests/resolve", "resolve", approvedRequestId, "approve");
    assert.equal(approval.status, 200,
        "A valid student-device ECDSA approval must create the guardian-student link.");
    const approvalBody = await approval.json();
    assert.equal(approvalBody.ok, true);
    const approvedLink = db.prepare(
        "SELECT status FROM guardian_student_links WHERE guardian_account_id=? AND student_id=?"
    ).get(db.prepare("SELECT guardian_account_id FROM guardian_sessions WHERE session_hash=?")
        .get(await sha256(guardianAToken)).guardian_account_id, guardianDeviceStudentId);
    assert.equal(approvedLink.status, "active");

    const replayedApproval = await request(worker, env,
        "/api/students/guardian-link-requests/resolve", "POST", {
            licenseId: guardianDeviceLicenseId, deviceId: guardianDeviceKeyId,
            nonce: "0".repeat(64), timestamp: Date.now(),
            signature: Buffer.alloc(64).toString("base64"),
            requestId: approvedRequestId, decision: "approve"
        });
    assert.equal(replayedApproval.status, 409,
        "A used or unknown proof challenge must not permit replayed student approval.");

    const guardianAStudentsAfterApproval = await guardianApi("/api/guardians/students", "GET", undefined, guardianAToken);
    const guardianBStudentsAfterApproval = await guardianApi("/api/guardians/students", "GET", undefined, guardianBToken);
    assert.equal(guardianAStudentsAfterApproval.status, 200);
    assert.equal(guardianBStudentsAfterApproval.status, 200);
    const guardianAStudentRows = (await guardianAStudentsAfterApproval.json()).students;
    assert.equal(guardianAStudentRows.length, 1);
    assert.equal(guardianAStudentRows[0].studentId, guardianDeviceStudentId);
    assert.deepEqual((await guardianBStudentsAfterApproval.json()).students, [],
        "A different guardian must not see a student who approved only Guardian A.");

    const guardianARealReport = await guardianApi(
        "/api/guardians/students/" + guardianDeviceStudentId + "/report", "GET", undefined, guardianAToken);
    assert.equal(guardianARealReport.status, 200,
        "The guardian must gain report access only after the student's valid approval.");
    const guardianARealReportBody = await guardianARealReport.json();
    assert.equal(guardianARealReportBody.available, true);
    assert.equal(guardianARealReportBody.reports[0].report.statistics.overall.totalActivities, 4);
    const guardianBCrossReport = await guardianApi(
        "/api/guardians/students/" + guardianDeviceStudentId + "/report", "GET", undefined, guardianBToken);
    assert.equal(guardianBCrossReport.status, 404,
        "A guardian without student approval must not read the student's report.");

    const guardianAId = db.prepare("SELECT g.guardian_account_id FROM guardian_accounts g JOIN guardian_contacts c ON c.guardian_account_id=g.guardian_account_id WHERE c.normalized_value='+989120007891'").get().guardian_account_id;
    // Seed an active link only for the isolated report-authorization test.
    db.prepare("INSERT INTO guardian_student_links (guardian_account_id, student_id, relationship, status, created_at, updated_at) VALUES (?, ?, 'guardian', 'active', ?, ?)")
        .run(guardianAId, guardianStudentA, guardianNow, guardianNow);
    const reportLicenseId = "lic_guardian_report_synthetic";
    const reportNow = new Date().toISOString();
    db.prepare("INSERT INTO licenses (license_id,product_id,student_id,grade_id,academic_year,valid_from,valid_until,installation_binding,status,entitlement_json,created_at) VALUES (?,'tahouri-edu',?,'grade6',?,?,?,?,'active','{}',?)")
        .run(reportLicenseId, guardianStudentA, String(year), reportNow, new Date(Date.now()+86400000).toISOString(), "guardian-report-device", reportNow);
    const reportPayload = JSON.stringify({
        schemaVersion:1, generatedAt:reportNow,
        statistics:{overall:{totalActivities:3,totalScore:240,averageScore:80,totalCorrect:24,totalWrong:6},subjects:{},chapters:{},activities:{}},
        dailyLearning:{days:{},currentStreak:2,bestStreak:3,lastCompletedDate:reportNow.slice(0,10)}
    });
    db.prepare("INSERT INTO student_progress_snapshots (snapshot_id,student_id,license_id,device_key_id,schema_version,snapshot_date,payload_json,payload_hash,created_at) VALUES (?,?,?,?,1,?,?,?,?)")
        .run("snapshot_guardian_report_a",guardianStudentA,reportLicenseId,"device-guardian-report-a",reportNow.slice(0,10),reportPayload,await sha256(reportPayload),reportNow);
    const activeGuardianReport = await guardianApi("/api/guardians/students/"+guardianStudentA+"/report","GET",undefined,guardianAToken);
    assert.equal(activeGuardianReport.status,200,"An active linked guardian must read the student's report.");
    const activeGuardianReportBody = await activeGuardianReport.json();
    assert.equal(activeGuardianReportBody.available,true);
    assert.equal(activeGuardianReportBody.reports[0].report.statistics.overall.totalActivities,3);
    const crossGuardianReport = await guardianApi("/api/guardians/students/"+guardianStudentA+"/report","GET",undefined,guardianBToken);
    assert.equal(crossGuardianReport.status,404,"A different guardian must not read an unlinked student's report.");
    db.prepare("UPDATE guardian_student_links SET status='revoked',updated_at=? WHERE guardian_account_id=? AND student_id=?")
        .run(new Date().toISOString(),guardianAId,guardianStudentA);
    const revokedGuardianReport = await guardianApi("/api/guardians/students/"+guardianStudentA+"/report","GET",undefined,guardianAToken);
    assert.equal(revokedGuardianReport.status,404,"A revoked guardian-student link must block report access.");

    const guardianALogout = await guardianApi("/api/guardians/logout", "POST", {}, guardianAToken);
    assert.equal(guardianALogout.status, 200);
    const revokedGuardianSession = await guardianApi("/api/guardians/students", "GET", undefined, guardianAToken);
    assert.equal(revokedGuardianSession.status, 401, "A logged-out guardian bearer session must be rejected.");
    const unaffectedGuardianSession = await guardianApi("/api/guardians/students", "GET", undefined, guardianBToken);
    assert.equal(unaffectedGuardianSession.status, 200, "Revoking one guardian session must not affect another guardian.");

    const noKey = { DB: D1, ADMIN_ORIGIN: env.ADMIN_ORIGIN, APP_ORIGIN: env.APP_ORIGIN };
    assert.equal((await request(worker, noKey, "/api/health", "GET")).status, 503);
    const malformedKey = { ...env, LICENSE_PRIVATE_KEY_PEM: "-----BEGIN PRIVATE KEY-----\\ninvalid\\n-----END PRIVATE KEY-----" };
    assert.equal((await request(worker, malformedKey, "/api/health", "GET")).status, 503,
        "Health must reject a malformed private signing key.");
    const otherPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const mismatchedKey = {
        ...env,
        LICENSE_PUBLIC_KEY_PEM: otherPair.publicKey.export({ type: "spki", format: "pem" })
    };
    assert.equal((await request(worker, mismatchedKey, "/api/health", "GET")).status, 503,
        "Health must reject a public key that does not match the signing private key.");

    const blockedOrigin = await request(worker, env, "/api/licenses/activate", "POST", {
        code: "invalid", gradeId: "grade6", studentId: "student-3", installationId: "install-3"
    }, "https://evil.example");
    assert.equal(blockedOrigin.status, 403);

    const rateLimitResponses = [];
    for (let attempt = 0; attempt < 11; attempt++) {
        rateLimitResponses.push(await request(worker, env, "/api/licenses/activate", "POST", {
            code: "INVALID-WORKER-RATE-" + attempt,
            gradeId: "grade6",
            studentId: "rate-limit-student",
            installationId: "rate-limit-installation"
        }, "https://asada100.github.io", "203.0.113.250"));
    }
    assert(rateLimitResponses.slice(0, 10).every(response => response.status === 400),
        "Worker rate limit rejected requests before its configured threshold.");
    assert.equal(rateLimitResponses[10].status, 429,
        "Worker activation endpoint did not enforce its per-IP rate limit.");

    db.close();
    console.log("Cloudflare Worker activation integration test: PASS");
}
main().catch(error => {
    console.error("Cloudflare Worker activation integration test: FAIL", error);
    try { db.close(); } catch {}
    process.exitCode = 1;
});
