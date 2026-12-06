/**
 * Tahouri License API — Cloudflare Workers + D1.
 *
 * Implemented here: health, admin session/login/logout, code management,
 * signed student-bound activation/status, license/payment/audit read views,
 * license revocation, and admin search. Payment verification and signed
 * entitlement extension remain disabled until separately ported and tested.
 */
const SERVICE_VERSION = "0.4.0-guardian-otp-test-auth";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const COOKIE_NAME = "tahouri_admin_session";
const PRODUCT_ID = "tahouri-edu";
const MAX_BODY_BYTES = 64 * 1024;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      ...extraHeaders,
    },
  });
}
function error(message, status = 400, headers = {}) { return json({ ok: false, message }, status, headers); }
function nowIso() { return new Date().toISOString(); }
function cookieHeader(value, maxAge) {
  return `${COOKIE_NAME}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}
function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin");
  const requestOrigin = new URL(request.url).origin;
  const allowed = [requestOrigin, env.ADMIN_ORIGIN, env.APP_ORIGIN, env.GUARDIAN_PREVIEW_ORIGIN, env.STUDENT_PREVIEW_ORIGIN].filter(Boolean);
  return origin && allowed.includes(origin) ? origin : null;
}
function corsHeaders(request, env) {
  const origin = allowedOrigin(request, env);
  return origin ? { "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true", "vary": "Origin" } : {};
}
function bearerOrCookieToken(request, name) {
  const authorization = String(request.headers.get("Authorization") || "");
  const match = /^Bearer ([A-Fa-f0-9]{64})$/.exec(authorization);
  if (match) return match[1];
  return parseCookie(request, name);
}
function parseCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}
async function sha256(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function constantTimeEqual(a, b) {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i % (x.length || 1)] || 0) ^ (y[i % (y.length || 1)] || 0);
  return diff === 0;
}
function randomHex(bytes = 16) {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return [...data].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function bodyJson(request) {
  const reader = request.body?.getReader();
  if (!reader) return {};

  const chunks = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      await reader.cancel();
      throw Object.assign(new Error("حجم درخواست بیش از حد مجاز است."), { status: 413 });
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw Object.assign(new Error("کدگذاری متن درخواست معتبر نیست."), { status: 400 });
  }
  try { return text ? JSON.parse(text) : {}; }
  catch { throw Object.assign(new Error("JSON درخواست معتبر نیست."), { status: 400 }); }
}
function bounded(value, max, field) {
  const text = String(value ?? "").trim();
  if (!text || text.length > max) throw Object.assign(new Error(field + " معتبر نیست."), { status: 400 });
  return text;
}
function validIdentifier(value, field) {
  const text = bounded(value, 128, field);
  if (!/^[A-Za-z0-9._:-]+$/.test(text)) throw Object.assign(new Error(field + " دارای نویسه نامعتبر است."), { status: 400 });
  return text;
}
function iranianYear(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US-u-ca-persian", {
    timeZone: "Asia/Tehran", year: "numeric", month: "numeric"
  }).formatToParts(date);
  const p = Object.fromEntries(parts.filter(x => x.type !== "literal").map(x => [x.type, Number(x.value)]));
  return p.month >= 7 ? p.year : p.year - 1;
}
function preview(code) { return code.slice(0, 7) + "…" + code.slice(-6); }
function makeCode(grade, year) {
  return "THR-" + grade.replace(/[^a-z0-9]/gi, "").toUpperCase() + "-" + year + "-" + randomHex(12).toUpperCase();
}
async function audit(env, eventType, actor, values = {}) {
  await env.DB.prepare(`INSERT INTO audit_log
    (event_type, actor, license_id, code_hash, created_at, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(eventType, actor, values.licenseId || null, values.codeHash || null,
      nowIso(), JSON.stringify(values.metadata || {})).run();
}
async function requireAdmin(request, env) {
  const id = parseCookie(request, COOKIE_NAME);
  if (!id) return false;
  const hash = await sha256(id);
  const row = await env.DB.prepare(
    "SELECT expires_at FROM admin_sessions WHERE session_hash = ?"
  ).bind(hash).first();
  if (!row || Number(row.expires_at) <= Date.now()) {
    if (row) await env.DB.prepare("DELETE FROM admin_sessions WHERE session_hash = ?").bind(hash).run();
    return false;
  }
  return true;
}
async function login(request, env, headers) {
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 16) {
    return json({ ok: false, message: "رمز مدیریت در تنظیمات امن Worker تعریف نشده است." }, 503, headers);
  }
  const origin = request.headers.get("Origin");
  if (origin && !allowedOrigin(request, env)) return json({ ok: false, message: "مبدأ درخواست مجاز نیست." }, 403, headers);
  const ipHash = await sha256(request.headers.get("CF-Connecting-IP") || "unknown");
  const prior = await env.DB.prepare("SELECT attempts, window_started_at, locked_until FROM admin_login_attempts WHERE ip_hash = ?").bind(ipHash).first();
  if (Number(prior?.locked_until || 0) > Date.now()) {
    return json({ ok: false, message: "ورود موقتاً قفل شده است. بعداً دوباره تلاش کنید." }, 429, headers);
  }
  const body = await bodyJson(request);
  const suppliedHash = await sha256(String(body.password || ""));
  const expectedHash = await sha256(env.ADMIN_PASSWORD);
  if (!constantTimeEqual(suppliedHash, expectedHash)) {
    await env.DB.prepare(`INSERT INTO admin_login_attempts (ip_hash, attempts, window_started_at, locked_until)
      VALUES (?, 1, ?, 0)
      ON CONFLICT(ip_hash) DO UPDATE SET
        attempts = CASE WHEN excluded.window_started_at - admin_login_attempts.window_started_at >= 60000
          THEN 1 ELSE admin_login_attempts.attempts + 1 END,
        window_started_at = CASE WHEN excluded.window_started_at - admin_login_attempts.window_started_at >= 60000
          THEN excluded.window_started_at ELSE admin_login_attempts.window_started_at END,
        locked_until = CASE WHEN admin_login_attempts.attempts + 1 >= 5
          AND excluded.window_started_at - admin_login_attempts.window_started_at < 60000
          THEN excluded.window_started_at + 900000 ELSE admin_login_attempts.locked_until END`)
      .bind(ipHash, Date.now()).run();
    const state = await env.DB.prepare("SELECT attempts, locked_until FROM admin_login_attempts WHERE ip_hash = ?").bind(ipHash).first();
    await audit(env, "admin.login.failed", "security", { metadata: { ipHash: ipHash.slice(0, 16), attempts: state?.attempts || 1 } });
    return json({ ok: false, message: Number(state?.locked_until || 0) > Date.now()
      ? "ورود موقتاً قفل شده است. بعداً دوباره تلاش کنید." : "رمز مدیریت نادرست است." },
      Number(state?.locked_until || 0) > Date.now() ? 429 : 401, headers);
  }
  const id = randomHex(32);
  const expiresAt = Date.now() + SESSION_TTL_MS;
  await env.DB.prepare("INSERT INTO admin_sessions (session_hash, expires_at, created_at) VALUES (?, ?, ?)")
    .bind(await sha256(id), expiresAt, nowIso()).run();
  const successIpHash = await sha256(request.headers.get("CF-Connecting-IP") || "unknown");
  await env.DB.prepare("DELETE FROM admin_login_attempts WHERE ip_hash = ?").bind(successIpHash).run();
  await audit(env, "admin.login.success", "admin");
  return json({ ok: true }, 200, { ...headers, "set-cookie": cookieHeader(id, SESSION_TTL_MS / 1000) });
}

const GUARDIAN_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GUARDIAN_COOKIE_NAME = "tahouri_guardian_session";
const OTP_TTL_MS = 2 * 60 * 1000;
const OTP_IP_WINDOW_MS = 15 * 60 * 1000;
const OTP_IP_LIMIT = 5;
const OTP_CONTACT_LIMIT = 3;

function normalizeIranianMobile(value) {
  let digits = String(value ?? "").replace(/[\s()-]/g, "");
  if (digits.startsWith("+98")) digits = "0" + digits.slice(3);
  else if (digits.startsWith("0098")) digits = "0" + digits.slice(4);
  if (!/^09\d{9}$/.test(digits)) throw Object.assign(new Error("شمارهٔ همراه معتبر نیست."), { status: 400 });
  return { normalized: "+98" + digits.slice(1), display: digits };
}
async function hmacOtp(challengeId, code, env) {
  const secret = String(env.GUARDIAN_OTP_HMAC_SECRET || "");
  if (secret.length < 32) throw Object.assign(new Error("کلید امن OTP در تنظیمات Worker تعریف نشده است."), { status: 503 });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key,
    new TextEncoder().encode(challengeId + ":" + code));
  return [...new Uint8Array(signature)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function testOtpMode(env) {
  return env.GUARDIAN_OTP_TEST_MODE === "true" && env.SERVICE_ENVIRONMENT !== "production";
}
function guardianCookie(value, maxAge) {
  return GUARDIAN_COOKIE_NAME + "=" + value + "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=" + maxAge;
}
async function sendGuardianOtp(mobile, code, env) {
  const provider = String(env.GUARDIAN_OTP_PROVIDER || "").trim().toLowerCase();
  if (provider !== "kavenegar") {
    throw Object.assign(new Error("OTP provider is not configured."), { code: "provider_not_configured" });
  }
  const apiKey = String(env.KAVENEGAR_API_KEY || "").trim();
  const template = String(env.KAVENEGAR_OTP_TEMPLATE || "").trim();
  if (!apiKey || !template) {
    throw Object.assign(new Error("OTP provider credentials are incomplete."), { code: "provider_not_configured" });
  }

  const endpoint = new URL("https://api.kavenegar.com/v1/" +
    encodeURIComponent(apiKey) + "/verify/lookup.json");
  const form = new URLSearchParams({
    receptor: mobile,
    token: code,
    template
  });

  const response = await fetch(endpoint.toString(), {
    method: "POST",
    headers: {
      "accept": "application/json",
      "content-type": "application/x-www-form-urlencoded",
      "cache-control": "no-store"
    },
    body: form.toString(),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    throw Object.assign(new Error("OTP provider HTTP request failed."), { code: "provider_http_error" });
  }
  const payload = await response.json();
  if (Number(payload?.return?.status) !== 200) {
    throw Object.assign(new Error("OTP provider rejected the request."), { code: "provider_rejected" });
  }
  const entry = Array.isArray(payload.entries) ? payload.entries[0] : payload.entries;
  if (!entry || entry.messageid == null || !Number.isInteger(Number(entry.status))) {
    throw Object.assign(new Error("OTP provider returned an incomplete acceptance response."), { code: "provider_invalid_response" });
  }
  const reference = String(entry.messageid);
  return { provider: "kavenegar", reference };
}

async function guardianOtpRequest(request, env, headers) {
  const origin = request.headers.get("Origin");
  if (!origin || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  const contentType = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
  const isTestDelivery = testOtpMode(env);
  if (!isTestDelivery && (env.GUARDIAN_OTP_PRODUCTION_ENABLED !== "true" ||
      String(env.GUARDIAN_OTP_PROVIDER || "").toLowerCase() !== "kavenegar" ||
      !env.KAVENEGAR_API_KEY || !env.KAVENEGAR_OTP_TEMPLATE)) {
    return json({ ok: false, code: "delivery_not_configured",
      message: "ارسال پیامک تا تکمیل تنظیمات امن درگاه غیرفعال است." }, 503, headers);
  }

  const body = await bodyJson(request);
  const fullName = bounded(body.fullName, 120, "fullName");
  const mobile = normalizeIranianMobile(body.mobile);
  const ipHash = await sha256(request.headers.get("CF-Connecting-IP") || "unknown");
  const now = Date.now();
  const since = new Date(now - OTP_IP_WINDOW_MS).toISOString();
  const ipCount = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM otp_challenges WHERE request_ip_hash = ? AND created_at >= ?"
  ).bind(ipHash, since).first();
  if (Number(ipCount?.count || 0) >= OTP_IP_LIMIT) {
    return json({ ok: false, code: "otp_rate_limited", message: "درخواست کد بیش از حد مجاز است. کمی بعد دوباره تلاش کنید." }, 429, headers);
  }

  const verified = await env.DB.prepare(
    "SELECT c.contact_id AS contactId, c.guardian_account_id AS guardianAccountId FROM guardian_contacts c JOIN guardian_accounts g ON g.guardian_account_id = c.guardian_account_id WHERE c.contact_type = 'mobile' AND c.normalized_value = ? AND c.status = 'verified' AND g.status = 'active' LIMIT 1"
  ).bind(mobile.normalized).first();
  let contact = verified;
  let purpose = verified ? "sign_in" : "registration";

  if (!contact) {
    contact = await env.DB.prepare(
      "SELECT c.contact_id AS contactId, c.guardian_account_id AS guardianAccountId FROM guardian_contacts c JOIN guardian_accounts g ON g.guardian_account_id = c.guardian_account_id WHERE c.contact_type = 'mobile' AND c.normalized_value = ? AND c.status = 'pending' AND g.status = 'active' ORDER BY c.created_at DESC LIMIT 1"
    ).bind(mobile.normalized).first();
  }
  if (contact) {
    const contactCount = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM otp_challenges WHERE contact_id = ? AND created_at >= ?"
    ).bind(contact.contactId, since).first();
    if (Number(contactCount?.count || 0) >= OTP_CONTACT_LIMIT) {
      return json({ ok: false, code: "otp_rate_limited", message: "درخواست کد بیش از حد مجاز است. کمی بعد دوباره تلاش کنید." }, 429, headers);
    }
  }

  const challengeId = "otp_" + crypto.randomUUID();
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
  const codeHash = await hmacOtp(challengeId, code, env);
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + OTP_TTL_MS).toISOString();
  const statements = [];

  if (!contact) {
    const guardianAccountId = "gua_" + crypto.randomUUID();
    const contactId = "gct_" + crypto.randomUUID();
    statements.push(env.DB.prepare(
      "INSERT INTO guardian_accounts (guardian_account_id, full_name, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)"
    ).bind(guardianAccountId, fullName, createdAt, createdAt));
    statements.push(env.DB.prepare(
      "INSERT INTO guardian_contacts (contact_id, guardian_account_id, contact_type, normalized_value, display_value, status, created_at, updated_at) VALUES (?, ?, 'mobile', ?, ?, 'pending', ?, ?)"
    ).bind(contactId, guardianAccountId, mobile.normalized, mobile.display, createdAt, createdAt));
    contact = { contactId, guardianAccountId };
  }
  statements.push(env.DB.prepare(
    "INSERT INTO otp_challenges (challenge_id, guardian_account_id, contact_id, purpose, code_hash, created_at, expires_at, failed_attempts, max_attempts, request_ip_hash, delivery_provider, delivery_reference) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 5, ?, ?, ?)"
  ).bind(challengeId, contact.guardianAccountId, contact.contactId, purpose, codeHash, createdAt, expiresAt,
      ipHash, isTestDelivery ? "test" : "pending", isTestDelivery ? "test-only" : null));
  try {
    await env.DB.batch(statements);
  } catch (cause) {
    // A concurrent first request may have inserted this pending contact after
    // our lookup. The unique partial index rolls back this whole batch, so no
    // orphan guardian account or OTP challenge is created.
    const existingContact = await env.DB.prepare(
      "SELECT contact_id FROM guardian_contacts WHERE contact_type = 'mobile' AND normalized_value = ? AND status IN ('pending','verified') LIMIT 1"
    ).bind(mobile.normalized).first();
    if (existingContact) {
      return json({ ok: false, code: "guardian_contact_request_in_progress",
        message: "برای این شماره درخواست ثبت‌نام در حال انجام است. کمی بعد دوباره تلاش کنید." }, 409, headers);
    }
    throw cause;
  }

  if (!isTestDelivery) {
    try {
      const delivery = await sendGuardianOtp(mobile.display, code, env);
      await env.DB.prepare(
        "UPDATE otp_challenges SET delivery_provider = ?, delivery_reference = ? WHERE challenge_id = ?"
      ).bind(delivery.provider, delivery.reference, challengeId).run();
    } catch {
      const failedAt = nowIso();
      await env.DB.prepare(
        "UPDATE otp_challenges SET delivery_provider = 'kavenegar_failed', expires_at = ? WHERE challenge_id = ? AND consumed_at IS NULL"
      ).bind(failedAt, challengeId).run();
      return json({ ok: false, code: "otp_delivery_failed",
        message: "ارسال کد انجام نشد. لطفاً کمی بعد دوباره تلاش کنید." }, 503, headers);
    }
  }

  const response = { ok: true, challengeId, expiresInSeconds: 120 };
  if (isTestDelivery) response.testCode = code;
  return json(response, 202, headers);
}
async function guardianOtpVerify(request, env, headers) {
  const origin = request.headers.get("Origin");
  if (!origin || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  const contentType = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
  const body = await bodyJson(request);
  const challengeId = bounded(body.challengeId, 100, "challengeId");
  const code = String(body.code ?? "").trim();
  if (!/^\d{6}$/.test(code)) return error("کد تأیید معتبر نیست یا منقضی شده است.", 400, headers);
  const codeHash = await hmacOtp(challengeId, code, env);
  const sessionToken = randomHex(32);
  const sessionHash = await sha256(sessionToken);
  const now = Date.now();
  const nowText = new Date(now).toISOString();
  const sessionExpires = new Date(now + GUARDIAN_SESSION_TTL_MS).toISOString();

  const consumed = await env.DB.batch([
    env.DB.prepare("UPDATE otp_challenges SET consumed_at = ? WHERE challenge_id = ? AND code_hash = ? AND consumed_at IS NULL AND expires_at > ? AND failed_attempts < max_attempts")
      .bind(nowText, challengeId, codeHash, nowText),
    env.DB.prepare("UPDATE guardian_contacts SET status = 'verified', verified_at = COALESCE(verified_at, ?), updated_at = ? WHERE contact_id = (SELECT contact_id FROM otp_challenges WHERE challenge_id = ? AND consumed_at = ?) AND status IN ('pending','verified')")
      .bind(nowText, nowText, challengeId, nowText),
    env.DB.prepare("INSERT INTO guardian_sessions (session_hash, guardian_account_id, contact_id, created_at, expires_at) SELECT ?, guardian_account_id, contact_id, ?, ? FROM otp_challenges WHERE challenge_id = ? AND consumed_at = ?")
      .bind(sessionHash, nowText, sessionExpires, challengeId, nowText)
  ]);
  if (Number(consumed?.[0]?.meta?.changes || 0) !== 1 ||
      Number(consumed?.[1]?.meta?.changes || 0) !== 1 ||
      Number(consumed?.[2]?.meta?.changes || 0) !== 1) {
    await env.DB.prepare("UPDATE otp_challenges SET failed_attempts = failed_attempts + 1 WHERE challenge_id = ? AND code_hash <> ? AND consumed_at IS NULL AND expires_at > ? AND failed_attempts < max_attempts")
      .bind(challengeId, codeHash, nowText).run();
    return error("کد تأیید معتبر نیست یا منقضی شده است.", 400, headers);
  }
  return json({ ok: true, authenticated: true, sessionToken }, 200,
    { ...headers, "set-cookie": guardianCookie(sessionToken, GUARDIAN_SESSION_TTL_MS / 1000) });
}

async function guardianIdentity(request, env) {
  const token = bearerOrCookieToken(request, GUARDIAN_COOKIE_NAME);
  if (!token) return null;
  const sessionHash = await sha256(token);
  const now = nowIso();
  const row = await env.DB.prepare(
    "SELECT s.guardian_account_id AS guardianAccountId, s.contact_id AS contactId, g.full_name AS fullName FROM guardian_sessions s JOIN guardian_accounts g ON g.guardian_account_id = s.guardian_account_id JOIN guardian_contacts c ON c.contact_id = s.contact_id WHERE s.session_hash = ? AND s.expires_at > ? AND s.revoked_at IS NULL AND g.status = 'active' AND c.status = 'verified' AND c.contact_type = 'mobile'"
  ).bind(sessionHash, now).first();
  if (!row) return null;
  await env.DB.prepare("UPDATE guardian_sessions SET last_seen_at = ? WHERE session_hash = ?").bind(now, sessionHash).run();
  return row;
}

function canonicalJson(value) {
 if(value===null||typeof value!=="object")return JSON.stringify(value);
 if(Array.isArray(value))return "["+value.map(canonicalJson).join(",")+"]";
 return "{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonicalJson(value[k])).join(",")+"}";
}
function publicPemBytes(pem) {
 const raw=String(pem||"").replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\s/g,"");
 const binary=atob(raw); return Uint8Array.from(binary,c=>c.charCodeAt(0));
}
async function verifyStudentLicense(env,licenseId,studentId,installationBinding) {
 const row=await env.DB.prepare("SELECT license_id AS licenseId,student_id AS studentId,grade_id AS gradeId,installation_binding AS installationBinding,valid_from AS validFrom,valid_until AS validUntil,status,entitlement_json AS entitlementJson,device_key_id AS deviceKeyId,device_public_key_jwk AS devicePublicKeyJwk FROM licenses WHERE license_id=?").bind(licenseId).first();
 if(!row||row.studentId!==studentId||row.installationBinding!==installationBinding||!["active","future"].includes(row.status))return null;
 const from=Date.parse(row.validFrom),until=Date.parse(row.validUntil),now=Date.now();
 if(!Number.isFinite(from)||!Number.isFinite(until)||now<from||now>=until)return null;
 let envelope; try{envelope=JSON.parse(row.entitlementJson||"null");}catch{return null;}
 const claims=envelope&&envelope.claims;
 if(!claims||!envelope.signature||claims.productId!==PRODUCT_ID||claims.licenseId!==row.licenseId||
  claims.studentId!==row.studentId||claims.gradeScope!==row.gradeId||claims.installationBinding!==row.installationBinding||(row.deviceKeyId&&claims.deviceKeyId!==row.deviceKeyId))return null;
 const pem=String(env.LICENSE_PUBLIC_KEY_PEM||"").trim(); if(!pem)return null;
 const key=await crypto.subtle.importKey("spki",publicPemBytes(pem),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
 const sig=Uint8Array.from(atob(envelope.signature),c=>c.charCodeAt(0));
 const valid=await crypto.subtle.verify({name:"RSASSA-PKCS1-v1_5"},key,sig,new TextEncoder().encode(JSON.stringify(claims)));
 return valid?row:null;
}
function validProgressSnapshot(snapshot) {
 if(!snapshot||typeof snapshot!=="object"||Array.isArray(snapshot)||Number(snapshot.schemaVersion)!==1)return false;
 const stats=snapshot.statistics,days=snapshot.dailyLearning;
 if(!stats||!stats.overall||!stats.subjects||!stats.chapters||!stats.activities||!days||typeof days!=="object")return false;
 if(new TextEncoder().encode(JSON.stringify(snapshot)).byteLength>48000)return false;
 return Object.keys(stats.activities).length<=600&&Object.keys(stats.chapters).length<=120&&
  Object.keys(stats.subjects).length<=30&&Object.keys(days.days||{}).length<=400;
}


const DEVICE_REISSUE_PROOF_TTL_MS = 2 * 60 * 1000;
async function studentDeviceReissueChallenge(request, env, headers) {
  if (!request.headers.get("Origin") || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  if (String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase() !== "application/json")
    return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
  const body = await bodyJson(request);
  const code = bounded(body.code, 64, "code").toUpperCase();
  const deviceKeyId = validIdentifier(body.deviceKeyId, "deviceKeyId");
  const installationBinding = validIdentifier(body.installationBinding, "installationBinding");
  const jwk = body.publicKeyJwk;
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" ||
      typeof jwk.y !== "string" || jwk.d || jwk.x.length > 128 || jwk.y.length > 128)
    return error("کلید عمومی دستگاه جدید معتبر نیست.", 400, headers);
  try { await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]); }
  catch { return error("کلید عمومی دستگاه جدید معتبر نیست.", 400, headers); }
  const now = nowIso(), codeHash = await sha256(code);
  const row = await env.DB.prepare(`SELECT r.request_id AS requestId, r.student_id AS studentId,
    r.old_license_id AS oldLicenseId, l.grade_id AS gradeId, l.academic_year AS academicYear,
    l.installation_binding AS oldBinding, l.device_key_id AS oldDeviceKeyId,
    l.valid_from AS validFrom, l.valid_until AS validUntil
    FROM admin_device_reissues r JOIN licenses l ON l.license_id = r.old_license_id
    JOIN student_accounts s ON s.student_id = r.student_id
    WHERE r.code_hash = ? AND r.status = 'pending' AND r.expires_at > ? AND l.status = 'active'
      AND s.status = 'active' AND s.activation_status = 'active' LIMIT 1`)
    .bind(codeHash, now).first();
  if (!row || Date.parse(row.validUntil) <= Date.now() || Date.parse(row.validFrom) > Date.now() ||
      row.oldBinding === installationBinding || (row.oldDeviceKeyId && row.oldDeviceKeyId === deviceKeyId) ||
      !await verifyStudentLicense(env, row.oldLicenseId, row.studentId, row.oldBinding))
    return error("کد انتقال معتبر نیست یا منقضی شده است.", 409, headers);
  const nonce = randomHex(32), expiresAt = new Date(Date.now() + DEVICE_REISSUE_PROOF_TTL_MS).toISOString();
  const updated = await env.DB.prepare(`UPDATE admin_device_reissues
    SET device_key_id = ?, device_public_key_jwk = ?, installation_binding = ?, proof_nonce_hash = ?
    WHERE request_id = ? AND code_hash = ? AND status = 'pending' AND expires_at > ?
      AND EXISTS (SELECT 1 FROM licenses WHERE license_id = ? AND status = 'active')`)
    .bind(deviceKeyId, JSON.stringify(jwk), installationBinding, await sha256(nonce),
      row.requestId, codeHash, now, row.oldLicenseId).run();
  if (Number(updated?.meta?.changes || 0) !== 1)
    return error("درخواست انتقال هم‌زمان تغییر کرده یا منقضی شده است.", 409, headers);
  return json({ ok: true, requestId: row.requestId, studentId: row.studentId, oldLicenseId: row.oldLicenseId,
    gradeId: row.gradeId, academicYear: row.academicYear, deviceKeyId, installationBinding, nonce, expiresAt }, 200, headers);
}
async function studentDeviceReissueProof(request, env, headers) {
  if (!request.headers.get("Origin") || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  if (String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase() !== "application/json")
    return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
  const body = await bodyJson(request), requestId = validIdentifier(body.requestId, "requestId");
  const nonce = bounded(body.nonce, 128, "nonce"), timestamp = Number(body.timestamp);
  if (!/^[a-f0-9]{64}$/.test(nonce) || !Number.isFinite(timestamp) ||
      Math.abs(Date.now() - timestamp) > DEVICE_REISSUE_PROOF_TTL_MS)
    return error("اثبات دستگاه منقضی یا نامعتبر است.", 400, headers);
  const now = nowIso(), nonceHash = await sha256(nonce);
  const row = await env.DB.prepare(`SELECT request_id AS requestId, student_id AS studentId,
    old_license_id AS oldLicenseId, device_key_id AS deviceKeyId,
    device_public_key_jwk AS publicKeyJwk, installation_binding AS installationBinding
    FROM admin_device_reissues WHERE request_id = ? AND status = 'pending'
      AND expires_at > ? AND proof_nonce_hash = ?`)
    .bind(requestId, now, nonceHash).first();
  if (!row || !row.deviceKeyId || !row.publicKeyJwk || !row.installationBinding)
    return error("چالش انتقال معتبر نیست یا قبلاً استفاده شده است.", 409, headers);
  const payload = { purpose: "device-reissue", requestId: row.requestId, studentId: row.studentId,
    oldLicenseId: row.oldLicenseId, deviceKeyId: row.deviceKeyId, installationBinding: row.installationBinding };
  let signature, key;
  try {
    signature = Uint8Array.from(atob(String(body.signature || "")), c => c.charCodeAt(0));
    key = await crypto.subtle.importKey("jwk", JSON.parse(row.publicKeyJwk),
      { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  } catch { return error("امضای دستگاه معتبر نیست.", 401, headers); }
  const message = nonce + "." + String(timestamp) + "." + canonicalJson(payload);
  if (!await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, new TextEncoder().encode(message)))
    return error("امضای دستگاه معتبر نیست.", 401, headers);
  const updated = await env.DB.prepare(`UPDATE admin_device_reissues SET status = 'proved', proof_verified_at = ?
    WHERE request_id = ? AND status = 'pending' AND expires_at > ? AND proof_nonce_hash = ?`)
    .bind(now, requestId, now, nonceHash).run();
  if (Number(updated?.meta?.changes || 0) !== 1)
    return error("اثبات دستگاه قبلاً ثبت شده یا درخواست منقضی است.", 409, headers);
  await env.DB.prepare("INSERT INTO audit_log(event_type,actor,license_id,created_at,metadata_json) VALUES('license.device_reissue.proved',?,?,?,?)")
    .bind("new-device:" + row.deviceKeyId, row.oldLicenseId, now,
      JSON.stringify({ requestId, studentId: row.studentId, deviceKeyId: row.deviceKeyId })).run();
  return json({ ok: true, requestId, status: "proved",
    message: "دستگاه جدید با موفقیت اثبات شد؛ تأیید نهایی مدیر لازم است." }, 200, headers);
}
async function studentDeviceReissueResult(request, env, url, headers) {
  if (!request.headers.get("Origin") || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  const requestId = bounded(url.searchParams.get("requestId"), 128, "requestId");
  const deviceKeyId = bounded(url.searchParams.get("deviceKeyId"), 128, "deviceKeyId");
  const row = await env.DB.prepare(`SELECT r.device_key_id AS deviceKeyId,
    l.entitlement_json AS entitlementJson FROM admin_device_reissues r
    JOIN licenses l ON l.license_id = r.replacement_license_id
    WHERE r.request_id = ? AND r.device_key_id = ? AND r.status = 'completed'
      AND r.replacement_license_id IS NOT NULL AND l.status = 'active'`)
    .bind(requestId, deviceKeyId).first();
  if (!row) return json({ ok: true, ready: false }, 200, headers);
  let entitlement;
  try { entitlement = JSON.parse(row.entitlementJson); }
  catch { return error("مجوز جایگزین قابل خواندن نیست.", 500, headers); }
  return json({ ok: true, ready: true, entitlement }, 200, headers);
}
async function finalizeDeviceReissue(request, env, headers) {
  const body = await bodyJson(request), requestId = validIdentifier(body.requestId, "requestId"), now = nowIso();
  const row = await env.DB.prepare(`SELECT r.request_id AS requestId, r.student_id AS studentId,
    r.old_license_id AS oldLicenseId, r.device_key_id AS deviceKeyId,
    r.device_public_key_jwk AS publicKeyJwk, r.installation_binding AS installationBinding,
    l.product_id AS productId, l.grade_id AS gradeId, l.academic_year AS academicYear,
    l.valid_from AS validFrom, l.valid_until AS validUntil, l.status AS licenseStatus,
    l.installation_binding AS oldBinding, l.device_key_id AS oldDeviceKeyId,
    s.status AS studentStatus, s.activation_status AS activationStatus
    FROM admin_device_reissues r JOIN licenses l ON l.license_id = r.old_license_id
    JOIN student_accounts s ON s.student_id = r.student_id
    WHERE r.request_id = ? AND r.status = 'proved' AND r.expires_at > ?`)
    .bind(requestId, now).first();
  if (!row || row.productId !== PRODUCT_ID || row.licenseStatus !== "active" ||
      row.studentStatus !== "active" || row.activationStatus !== "active" ||
      !row.deviceKeyId || !row.publicKeyJwk || !row.installationBinding ||
      row.deviceKeyId === row.oldDeviceKeyId || row.installationBinding === row.oldBinding ||
      !Number.isFinite(Date.parse(row.validFrom)) || Date.parse(row.validFrom) > Date.now() ||
      !Number.isFinite(Date.parse(row.validUntil)) || Date.parse(row.validUntil) <= Date.now() ||
      !await verifyStudentLicense(env, row.oldLicenseId, row.studentId, row.oldBinding))
    return error("درخواست اثبات‌شده یا مجوز قبلی دیگر واجد شرایط صدور نیست.", 409, headers);
  const replacementLicenseId = "lic_" + crypto.randomUUID();
  const claims = { licenseId: replacementLicenseId, productId: row.productId,
    academicYear: String(row.academicYear), gradeScope: row.gradeId, studentId: row.studentId,
    validFrom: row.validFrom, validUntil: row.validUntil, installationBinding: row.installationBinding,
    entitlementVersion: 1, deviceKeyId: row.deviceKeyId };
  const entitlement = await signEntitlement(claims, env);
  const statements = [
    env.DB.prepare(`INSERT INTO licenses
      (license_id, code_hash, product_id, student_id, grade_id, academic_year, valid_from, valid_until,
       installation_binding, device_key_id, device_public_key_jwk, status, entitlement_json, created_at)
      SELECT ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?
      WHERE EXISTS (SELECT 1 FROM admin_device_reissues r JOIN licenses old ON old.license_id = r.old_license_id
        JOIN student_accounts s ON s.student_id = r.student_id
        WHERE r.request_id = ? AND r.status = 'proved' AND r.expires_at > ?
          AND old.status = 'active' AND s.status = 'active' AND s.activation_status = 'active')`)
      .bind(replacementLicenseId, row.productId, row.studentId, row.gradeId, String(row.academicYear),
        row.validFrom, row.validUntil, row.installationBinding, row.deviceKeyId, row.publicKeyJwk,
        JSON.stringify(entitlement), now, requestId, now),
    env.DB.prepare(`UPDATE licenses SET status = 'revoked', revoked_at = ?
      WHERE license_id = ? AND status = 'active'
        AND EXISTS (SELECT 1 FROM licenses WHERE license_id = ? AND status = 'active')`)
      .bind(now, row.oldLicenseId, replacementLicenseId),
    env.DB.prepare(`UPDATE admin_device_reissues SET status = 'completed', replacement_license_id = ?, completed_at = ?
      WHERE request_id = ? AND status = 'proved' AND expires_at > ?
        AND EXISTS (SELECT 1 FROM licenses WHERE license_id = ? AND status = 'active')
        AND EXISTS (SELECT 1 FROM licenses WHERE license_id = ? AND status = 'revoked')`)
      .bind(replacementLicenseId, now, requestId, now, replacementLicenseId, row.oldLicenseId),
    env.DB.prepare(`INSERT INTO audit_log(event_type,actor,license_id,created_at,metadata_json)
      SELECT 'license.device_reissue.completed','admin',?,?,?
      WHERE EXISTS (SELECT 1 FROM admin_device_reissues WHERE request_id = ? AND status = 'completed')`)
      .bind(replacementLicenseId, now, JSON.stringify({ requestId, oldLicenseId: row.oldLicenseId,
        replacementLicenseId, studentId: row.studentId, deviceKeyId: row.deviceKeyId }), requestId)
  ];
  const results = await env.DB.batch(statements);
  if (results.length !== 4 || results.some(result => Number(result?.meta?.changes || 0) !== 1))
    return error("صدور و جایگزینی مجوز کامل نشد؛ مجوز قبلی بدون تغییر باقی ماند.", 409, headers);
  return json({ ok: true, requestId, oldLicenseId: row.oldLicenseId, replacementLicenseId, status: "completed" }, 200, headers);
}

async function studentDeviceRegister(request,env,headers) {
 if(!request.headers.get("Origin")||!allowedOrigin(request,env))return error("مبدأ درخواست مجاز نیست.",403,headers);
 if(String(request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/json")return error("نوع محتوای درخواست باید application/json باشد.",415,headers);
 const b=await bodyJson(request),licenseId=validIdentifier(b.licenseId,"licenseId"),studentId=validIdentifier(b.studentId,"studentId");
 const binding=validIdentifier(b.installationBinding,"installationBinding"),deviceId=validIdentifier(b.deviceId,"deviceId"),jwk=b.publicKey;
 if(!jwk||jwk.kty!=="EC"||jwk.crv!=="P-256"||typeof jwk.x!=="string"||typeof jwk.y!=="string")return error("کلید عمومی دستگاه معتبر نیست.",400,headers);
 const license=await verifyStudentLicense(env,licenseId,studentId,binding);
 if(!license||license.status!=="active"||license.deviceKeyId!==deviceId||license.devicePublicKeyJwk!==JSON.stringify(jwk))
  return error("کلید دستگاه باید هنگام صدور همین مجوز ثبت شده باشد.",403,headers);
 await crypto.subtle.importKey("jwk",jwk,{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
 return json({ok:true,registered:true,deviceId},200,headers);
}
async function studentSyncChallenge(request,env,headers) {
 if(!request.headers.get("Origin")||!allowedOrigin(request,env))return error("مبدأ درخواست مجاز نیست.",403,headers);
 if(String(request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/json")return error("نوع محتوای درخواست باید application/json باشد.",415,headers);
 const b=await bodyJson(request),deviceId=validIdentifier(b.deviceId,"deviceId"),licenseId=validIdentifier(b.licenseId,"licenseId");
 const row=await env.DB.prepare("SELECT student_id AS studentId,installation_binding AS installationBinding,device_key_id AS deviceKeyId FROM licenses WHERE license_id=? AND status='active'").bind(licenseId).first();
 if(!row||row.deviceKeyId!==deviceId||!await verifyStudentLicense(env,licenseId,row.studentId,row.installationBinding))return error("دستگاه یا مجوز معتبر نیست.",403,headers);
 const nonce=randomHex(32),now=Date.now(),expires=new Date(now+300000).toISOString();
 await env.DB.prepare("DELETE FROM student_sync_challenges WHERE expires_at < ?").bind(new Date(now-86400000).toISOString()).run();
 await env.DB.prepare("INSERT INTO student_sync_challenges(nonce_hash,license_id,device_key_id,expires_at,created_at) VALUES(?,?,?,?,?)")
  .bind(await sha256(nonce),licenseId,deviceId,expires,new Date(now).toISOString()).run();
 return json({ok:true,nonce,expiresAt:expires},200,headers);
}
async function studentProgressSync(request,env,headers) {
 if(!request.headers.get("Origin")||!allowedOrigin(request,env))return error("مبدأ درخواست مجاز نیست.",403,headers);
 if(String(request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/json")return error("نوع محتوای درخواست باید application/json باشد.",415,headers);
 const b=await bodyJson(request),deviceId=validIdentifier(b.deviceId,"deviceId"),licenseId=validIdentifier(b.licenseId,"licenseId");
 const nonce=bounded(b.nonce,128,"nonce"),timestamp=Number(b.timestamp);
 if(!/^[a-f0-9]{64}$/.test(nonce)||!Number.isFinite(timestamp)||Math.abs(Date.now()-timestamp)>300000)return error("درخواست همگام‌سازی منقضی یا نامعتبر است.",400,headers);
 if(!validProgressSnapshot(b.snapshot))return error("ساختار آمار آموزشی معتبر نیست یا حجم آن بیش از حد مجاز است.",400,headers);
 const device=await env.DB.prepare("SELECT student_id AS studentId,installation_binding AS installationBinding,device_key_id AS deviceKeyId,device_public_key_jwk AS publicKeyJwk FROM licenses WHERE license_id=? AND status='active'").bind(licenseId).first();
 if(!device||device.deviceKeyId!==deviceId||!await verifyStudentLicense(env,licenseId,device.studentId,device.installationBinding))return error("دستگاه یا مجوز معتبر نیست.",403,headers);
 const hash=await sha256(nonce),now=nowIso();
 const challenge=await env.DB.prepare("SELECT nonce_hash FROM student_sync_challenges WHERE nonce_hash=? AND license_id=? AND device_key_id=? AND used_at IS NULL AND expires_at>?").bind(hash,licenseId,deviceId,now).first();
 if(!challenge)return error("چالش امنیتی استفاده‌شده یا منقضی است.",409,headers);
 const key=await crypto.subtle.importKey("jwk",JSON.parse(device.publicKeyJwk),{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
 let sig;try{sig=Uint8Array.from(atob(String(b.signature||"")),c=>c.charCodeAt(0));}catch{return error("امضای دستگاه معتبر نیست.",401,headers);}
 const message=nonce+"."+String(timestamp)+"."+canonicalJson(b.snapshot);
 if(!await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},key,sig,new TextEncoder().encode(message)))return error("امضای دستگاه معتبر نیست.",401,headers);
 const used=await env.DB.prepare("UPDATE student_sync_challenges SET used_at=? WHERE nonce_hash=? AND license_id=? AND device_key_id=? AND used_at IS NULL AND expires_at>? RETURNING nonce_hash")
  .bind(now,hash,licenseId,deviceId,now).first();
 if(!used)return error("چالش امنیتی قبلاً استفاده شده است.",409,headers);
 const payload=JSON.stringify(b.snapshot),payloadHash=await sha256(payload),snapshotId=crypto.randomUUID();
 const snapshotDate=String(b.snapshot.generatedAt||now).slice(0,10);
 await env.DB.prepare("INSERT INTO student_progress_snapshots(snapshot_id,student_id,license_id,device_key_id,schema_version,snapshot_date,payload_json,payload_hash,created_at) VALUES(?,?,?,?,1,?,?,?,?)")
  .bind(snapshotId,device.studentId,licenseId,deviceId,snapshotDate,payload,payloadHash,now).run();
 await env.DB.prepare("INSERT INTO audit_log(event_type,actor,license_id,created_at,metadata_json) VALUES('student.progress.synced',?,?,?,?)")
  .bind("student-device:"+deviceId,licenseId,now,JSON.stringify({snapshotId,payloadHash})).run();
 return json({ok:true,studentId:device.studentId,syncedAt:now,snapshotId,payloadHash},200,headers);
}

const GUARDIAN_LINK_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GUARDIAN_LINK_PROOF_TTL_MS = 2 * 60 * 1000;

async function createGuardianLinkRequest(request, env, headers) {
  const origin = request.headers.get("Origin");
  if (!origin || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  if (String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase() !== "application/json")
    return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
  const guardian = await guardianIdentity(request, env);
  if (!guardian) return json({ ok: false, authenticated: false }, 401, headers);
  const body = await bodyJson(request);
  const studentId = validIdentifier(body.studentId, "studentId");
  const now = nowIso();
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const rate = await env.DB.prepare("SELECT COUNT(*) AS count FROM guardian_link_requests WHERE guardian_account_id = ? AND created_at >= ?")
    .bind(guardian.guardianAccountId, since).first();
  if (Number(rate?.count || 0) >= 10)
    return error("تعداد درخواست‌های اتصال بیش از حد مجاز است. کمی بعد دوباره تلاش کنید.", 429, headers);

  // Deliberately return the same response for unknown, inactive, already-linked,
  // and accepted requests so this endpoint cannot be used to enumerate students.
  const student = await env.DB.prepare("SELECT student_id AS studentId FROM student_accounts WHERE student_id = ? AND status = 'active'")
    .bind(studentId).first();
  if (student) {
    await env.DB.prepare("UPDATE guardian_link_requests SET status='expired', resolved_at=? WHERE guardian_account_id=? AND student_id=? AND status='pending' AND expires_at<=?")
      .bind(now, guardian.guardianAccountId, studentId, now).run();
    const existingLink = await env.DB.prepare("SELECT 1 AS linked FROM guardian_student_links WHERE guardian_account_id=? AND student_id=? AND status='active'")
      .bind(guardian.guardianAccountId, studentId).first();
    if (!existingLink) {
      const prior = await env.DB.prepare("SELECT request_id AS requestId FROM guardian_link_requests WHERE guardian_account_id=? AND student_id=? AND status='pending' AND expires_at>?")
        .bind(guardian.guardianAccountId, studentId, now).first();
      if (!prior) {
        const requestId = "glr-" + crypto.randomUUID();
        const expiresAt = new Date(Date.now() + GUARDIAN_LINK_REQUEST_TTL_MS).toISOString();
        try {
          await env.DB.batch([
            env.DB.prepare("INSERT INTO guardian_link_requests(request_id,guardian_account_id,student_id,status,created_at,expires_at) VALUES(?,?,?,'pending',?,?)")
              .bind(requestId, guardian.guardianAccountId, studentId, now, expiresAt),
            env.DB.prepare("INSERT INTO audit_log(event_type,actor,created_at,metadata_json) VALUES('guardian.link_request.created','guardian',?,?)")
              .bind(now, JSON.stringify({ requestId, studentId }))
          ]);
        } catch (cause) {
          const concurrent = await env.DB.prepare("SELECT 1 AS pending FROM guardian_link_requests WHERE guardian_account_id=? AND student_id=? AND status='pending' AND expires_at>?")
            .bind(guardian.guardianAccountId, studentId, now).first();
          if (!concurrent) throw cause;
        }
      }
    }
  }
  return json({ ok: true, requestReceived: true,
    message: "اگر شناسه متعلق به یک پروفایل فعال باشد، درخواست برای تأیید در همان برنامه دانش‌آموز ثبت می‌شود." }, 202, headers);
}

async function createGuardianLinkProofChallenge(request, env, headers) {
  if (!request.headers.get("Origin") || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  if (String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase() !== "application/json")
    return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
  const body = await bodyJson(request);
  const licenseId = validIdentifier(body.licenseId, "licenseId");
  const deviceId = validIdentifier(body.deviceId, "deviceId");
  const row = await env.DB.prepare("SELECT student_id AS studentId, installation_binding AS installationBinding, device_key_id AS deviceKeyId FROM licenses WHERE license_id=? AND status='active'")
    .bind(licenseId).first();
  if (!row || row.deviceKeyId !== deviceId ||
      !await verifyStudentLicense(env, licenseId, row.studentId, row.installationBinding))
    return error("مجوز یا دستگاه دانش‌آموز معتبر نیست.", 403, headers);
  const nonce = randomHex(32), now = nowIso();
  const expiresAt = new Date(Date.now() + GUARDIAN_LINK_PROOF_TTL_MS).toISOString();
  await env.DB.prepare("DELETE FROM guardian_link_proof_challenges WHERE expires_at < ?")
    .bind(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()).run();
  await env.DB.prepare("INSERT INTO guardian_link_proof_challenges(nonce_hash,license_id,student_id,device_key_id,expires_at,created_at) VALUES(?,?,?,?,?,?)")
    .bind(await sha256(nonce), licenseId, row.studentId, deviceId, expiresAt, now).run();
  return json({ ok: true, nonce, expiresAt }, 200, headers);
}

async function verifyGuardianLinkDeviceProof(request, env, body, purpose, requestId = "", decision = "") {
  const licenseId = validIdentifier(body.licenseId, "licenseId");
  const deviceId = validIdentifier(body.deviceId, "deviceId");
  const nonce = bounded(body.nonce, 128, "nonce");
  const timestamp = Number(body.timestamp);
  if (!/^[a-f0-9]{64}$/.test(nonce) || !Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > 120000)
    throw Object.assign(new Error("درخواست تأیید منقضی یا نامعتبر است."), { status: 400 });
  const device = await env.DB.prepare("SELECT student_id AS studentId,installation_binding AS installationBinding,device_key_id AS deviceKeyId,device_public_key_jwk AS publicKeyJwk FROM licenses WHERE license_id=? AND status='active'")
    .bind(licenseId).first();
  if (!device || device.deviceKeyId !== deviceId ||
      !await verifyStudentLicense(env, licenseId, device.studentId, device.installationBinding))
    throw Object.assign(new Error("مجوز یا دستگاه دانش‌آموز معتبر نیست."), { status: 403 });
  const nonceHash = await sha256(nonce), now = nowIso();
  const challenge = await env.DB.prepare("SELECT nonce_hash FROM guardian_link_proof_challenges WHERE nonce_hash=? AND license_id=? AND student_id=? AND device_key_id=? AND used_at IS NULL AND expires_at>?")
    .bind(nonceHash, licenseId, device.studentId, deviceId, now).first();
  if (!challenge) throw Object.assign(new Error("چالش امنیتی استفاده‌شده یا منقضی است."), { status: 409 });
  const key = await crypto.subtle.importKey("jwk", JSON.parse(device.publicKeyJwk),
    { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  let signature;
  try { signature = Uint8Array.from(atob(String(body.signature || "")), c => c.charCodeAt(0)); }
  catch { throw Object.assign(new Error("امضای دستگاه معتبر نیست."), { status: 401 }); }
  const signedPayload = { purpose, requestId: String(requestId || ""), decision: String(decision || "") };
  const message = nonce + "." + String(timestamp) + "." + canonicalJson(signedPayload);
  if (!await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, new TextEncoder().encode(message)))
    throw Object.assign(new Error("امضای دستگاه معتبر نیست."), { status: 401 });
  const used = await env.DB.prepare("UPDATE guardian_link_proof_challenges SET used_at=? WHERE nonce_hash=? AND license_id=? AND student_id=? AND device_key_id=? AND used_at IS NULL AND expires_at>? RETURNING nonce_hash")
    .bind(now, nonceHash, licenseId, device.studentId, deviceId, now).first();
  if (!used) throw Object.assign(new Error("چالش امنیتی قبلاً استفاده شده است."), { status: 409 });
  return { studentId: device.studentId, deviceId, licenseId, now };
}

async function listStudentGuardianLinkRequests(request, env, headers) {
  if (!request.headers.get("Origin") || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  if (String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase() !== "application/json")
    return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
  const body = await bodyJson(request);
  const identity = await verifyGuardianLinkDeviceProof(request, env, body, "pending");
  const rows = await env.DB.prepare("SELECT r.request_id AS requestId,g.full_name AS guardianName,r.created_at AS createdAt,r.expires_at AS expiresAt FROM guardian_link_requests r JOIN guardian_accounts g ON g.guardian_account_id=r.guardian_account_id WHERE r.student_id=? AND r.status='pending' AND r.expires_at>? AND g.status='active' ORDER BY r.created_at LIMIT 30")
    .bind(identity.studentId, identity.now).all();
  return json({ ok: true, requests: rows.results || [] }, 200, headers);
}

async function resolveStudentGuardianLinkRequest(request, env, headers) {
  if (!request.headers.get("Origin") || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  if (String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase() !== "application/json")
    return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
  const body = await bodyJson(request);
  const requestId = validIdentifier(body.requestId, "requestId");
  const decision = String(body.decision || "");
  if (!["approve", "reject"].includes(decision)) return error("تصمیم دانش‌آموز معتبر نیست.", 400, headers);
  const identity = await verifyGuardianLinkDeviceProof(request, env, body, "resolve", requestId, decision);
  const now = identity.now;
  const newStatus = decision === "approve" ? "approved" : "rejected";
  const statements = [
    env.DB.prepare("UPDATE guardian_link_requests SET status=?,resolved_at=?,resolved_device_key_id=? WHERE request_id=? AND student_id=? AND status='pending' AND expires_at>?")
      .bind(newStatus, now, identity.deviceId, requestId, identity.studentId, now)
  ];
  if (decision === "approve") {
    statements.push(env.DB.prepare("INSERT INTO guardian_student_links(guardian_account_id,student_id,relationship,status,created_at,updated_at) SELECT guardian_account_id,student_id,'guardian','active',?,? FROM guardian_link_requests WHERE request_id=? AND student_id=? AND status='approved' AND resolved_at=? ON CONFLICT(guardian_account_id,student_id) DO UPDATE SET status='active',updated_at=excluded.updated_at")
      .bind(now, now, requestId, identity.studentId, now));
  }
  statements.push(env.DB.prepare("INSERT INTO audit_log(event_type,actor,created_at,metadata_json) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM guardian_link_requests WHERE request_id=? AND student_id=? AND status=? AND resolved_at=?)")
    .bind(decision === "approve" ? "guardian.student.linked" : "guardian.link_request.rejected",
      "student-device:" + identity.deviceId, now,
      JSON.stringify({ requestId, studentId: identity.studentId }), requestId, identity.studentId, newStatus, now));
  const results = await env.DB.batch(statements);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1)
    return error("درخواست پیدا نشد، منقضی شده یا قبلاً تعیین تکلیف شده است.", 409, headers);
  if (decision === "approve" && Number(results?.[1]?.meta?.changes || 0) !== 1)
    return error("ثبت اتصال والد کامل نشد.", 500, headers);
  const auditResult = results[results.length - 1];
  if (Number(auditResult?.meta?.changes || 0) !== 1)
    return error("ثبت گزارش امنیتی درخواست کامل نشد.", 500, headers);
  return json({ ok: true, requestId, decision, linked: decision === "approve" }, 200, headers);
}

async function guardianStudentReport(request,env,studentId,headers) {
 const guardian=await guardianIdentity(request,env);if(!guardian)return json({ok:false,authenticated:false},401,headers);
 const link=await env.DB.prepare("SELECT 1 AS allowed FROM guardian_student_links l JOIN student_accounts s ON s.student_id=l.student_id WHERE l.guardian_account_id=? AND l.student_id=? AND l.status='active' AND s.status='active'").bind(guardian.guardianAccountId,studentId).first();
 if(!link)return error("گزارش این دانش‌آموز در دسترس نیست.",404,headers);
 const rows=await env.DB.prepare("SELECT snapshot_id AS snapshotId,schema_version AS schemaVersion,snapshot_date AS snapshotDate,payload_json AS payloadJson,created_at AS createdAt FROM student_progress_snapshots WHERE student_id=? ORDER BY created_at DESC LIMIT 30").bind(studentId).all();
 const reports=(rows.results||[]).map(row=>{let payload=null;try{payload=JSON.parse(row.payloadJson);}catch{}return {snapshotId:row.snapshotId,schemaVersion:row.schemaVersion,snapshotDate:row.snapshotDate,createdAt:row.createdAt,report:payload};});
 return json({ok:true,available:reports.length>0,studentId,reports},200,headers);
}

async function guardianStudentLinks(request, env, headers) {
  const guardian = await guardianIdentity(request, env);
  if (!guardian) return json({ ok: false, authenticated: false }, 401, headers);
  const links = await env.DB.prepare(
    "SELECT s.student_id AS studentId, s.full_name AS fullName, s.grade_id AS gradeId, l.relationship AS relationship, l.created_at AS linkedAt FROM guardian_student_links l JOIN student_accounts s ON s.student_id = l.student_id WHERE l.guardian_account_id = ? AND l.status = 'active' AND s.status = 'active' ORDER BY l.created_at"
  ).bind(guardian.guardianAccountId).all();
  return json({ ok: true, students: links.results || [] }, 200, headers);
}
async function acceptGuardianInvitation(request, env, headers) {
  const origin = request.headers.get("Origin");
  if (!origin || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  const contentType = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
  const guardian = await guardianIdentity(request, env);
  if (!guardian) return json({ ok: false, authenticated: false }, 401, headers);
  const body = await bodyJson(request);
  const token = bounded(body.invitationToken, 128, "invitationToken");
  if (!/^[a-f0-9]{64}$/.test(token)) return error("دعوت‌نامه معتبر نیست یا منقضی شده است.", 400, headers);
  const tokenHash = await sha256(token);
  const now = nowIso();
  const invitation = await env.DB.prepare(
    "SELECT invitation_id AS invitationId, student_id AS studentId FROM guardian_student_invitations WHERE token_hash = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?"
  ).bind(tokenHash, now).first();
  if (!invitation) return error("دعوت‌نامه معتبر نیست یا منقضی شده است.", 400, headers);
  const results = await env.DB.batch([
    env.DB.prepare("UPDATE guardian_student_invitations SET consumed_at = ?, consumed_by_guardian_account_id = ? WHERE invitation_id = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?")
      .bind(now, guardian.guardianAccountId, invitation.invitationId, now),
    env.DB.prepare("INSERT INTO guardian_student_links (guardian_account_id, student_id, relationship, status, created_at, updated_at) SELECT ?, student_id, 'guardian', 'active', ?, ? FROM guardian_student_invitations WHERE invitation_id = ? AND consumed_at = ? AND consumed_by_guardian_account_id = ? ON CONFLICT(guardian_account_id, student_id) DO UPDATE SET status = 'active', updated_at = excluded.updated_at")
      .bind(guardian.guardianAccountId, now, now, invitation.invitationId, now, guardian.guardianAccountId),
    env.DB.prepare("INSERT INTO audit_log (event_type, actor, license_id, code_hash, created_at, metadata_json) SELECT 'guardian.student.linked', 'guardian', NULL, NULL, ?, ? WHERE EXISTS (SELECT 1 FROM guardian_student_links WHERE guardian_account_id = ? AND student_id = ? AND status = 'active')")
      .bind(now, JSON.stringify({ studentId: invitation.studentId, invitationId: invitation.invitationId }), guardian.guardianAccountId, invitation.studentId)
  ]);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1 || Number(results?.[1]?.meta?.changes || 0) !== 1 || Number(results?.[2]?.meta?.changes || 0) !== 1) {
    return error("دعوت‌نامه معتبر نیست یا قبلاً استفاده شده است.", 400, headers);
  }
  return json({ ok: true, linked: true, studentId: invitation.studentId }, 200, headers);
}
async function createGuardianInvitation(request, env, headers) {
  const body = await bodyJson(request);
  const studentId = validIdentifier(body.studentId, "studentId");
  const student = await env.DB.prepare(
    "SELECT student_id AS studentId, full_name AS fullName FROM student_accounts WHERE student_id = ? AND status = 'active'"
  ).bind(studentId).first();
  if (!student) return error("پروفایل فعال دانش‌آموز پیدا نشد.", 404, headers);
  const invitationId = "gsi_" + crypto.randomUUID();
  const token = randomHex(32);
  const tokenHash = await sha256(token);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const results = await env.DB.batch([
    env.DB.prepare("INSERT INTO guardian_student_invitations (invitation_id, student_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, 'admin', ?, ?)")
      .bind(invitationId, studentId, tokenHash, now, expiresAt),
    env.DB.prepare("INSERT INTO audit_log (event_type, actor, license_id, code_hash, created_at, metadata_json) VALUES ('guardian.invitation.created', 'admin', NULL, NULL, ?, ?)")
      .bind(now, JSON.stringify({ invitationId, studentId, expiresAt }))
  ]);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1 || Number(results?.[1]?.meta?.changes || 0) !== 1)
    return error("ایجاد دعوت‌نامه کامل نشد.", 500, headers);
  return json({ ok: true, invitation: { invitationId, studentId, studentName: student.fullName, token, expiresAt } }, 201, headers);
}

async function revokeGuardianInvitation(request, env, headers) {
  const body = await bodyJson(request);
  const invitationId = bounded(body.invitationId, 128, "invitationId");
  const now = nowIso();
  const results = await env.DB.batch([
    env.DB.prepare("UPDATE guardian_student_invitations SET revoked_at = ? WHERE invitation_id = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?")
      .bind(now, invitationId, now),
    env.DB.prepare("INSERT INTO audit_log (event_type, actor, license_id, code_hash, created_at, metadata_json) SELECT 'guardian.invitation.revoked', 'admin', NULL, NULL, ?, ? WHERE EXISTS (SELECT 1 FROM guardian_student_invitations WHERE invitation_id = ? AND revoked_at = ?)")
      .bind(now, JSON.stringify({ invitationId }), invitationId, now)
  ]);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1 || Number(results?.[1]?.meta?.changes || 0) !== 1)
    return error("دعوت‌نامه پیدا نشد یا قابل لغو نیست.", 404, headers);
  return json({ ok: true, revoked: true, invitationId }, 200, headers);
}
async function listGuardianInvitations(env, headers) {
  const rows = await env.DB.prepare(
    "SELECT i.invitation_id AS invitationId, i.student_id AS studentId, s.full_name AS studentName, i.created_at AS createdAt, i.expires_at AS expiresAt, i.consumed_at AS consumedAt, i.revoked_at AS revokedAt FROM guardian_student_invitations i JOIN student_accounts s ON s.student_id = i.student_id ORDER BY i.created_at DESC LIMIT 200"
  ).all();
  return json({ ok: true, invitations: rows.results || [] }, 200, headers);
}

async function guardianSession(request, env, headers) {
  const token = bearerOrCookieToken(request, GUARDIAN_COOKIE_NAME);
  if (!token) return json({ ok: false, authenticated: false }, 401, headers);
  const sessionHash = await sha256(token);
  const now = nowIso();
  const row = await env.DB.prepare(
    "SELECT s.guardian_account_id AS guardianAccountId, g.full_name AS fullName FROM guardian_sessions s JOIN guardian_accounts g ON g.guardian_account_id = s.guardian_account_id JOIN guardian_contacts c ON c.contact_id = s.contact_id WHERE s.session_hash = ? AND s.expires_at > ? AND s.revoked_at IS NULL AND g.status = 'active' AND c.status = 'verified' AND c.contact_type = 'mobile'"
  ).bind(sessionHash, now).first();
  if (!row) return json({ ok: false, authenticated: false }, 401, headers);
  await env.DB.prepare("UPDATE guardian_sessions SET last_seen_at = ? WHERE session_hash = ?").bind(now, sessionHash).run();
  return json({ ok: true, authenticated: true, guardian: { fullName: row.fullName } }, 200, headers);
}
async function guardianLogout(request, env, headers) {
  const origin = request.headers.get("Origin");
  if (!origin || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  const contentType = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
  const token = bearerOrCookieToken(request, GUARDIAN_COOKIE_NAME);
  if (token) await env.DB.prepare("UPDATE guardian_sessions SET revoked_at = ? WHERE session_hash = ? AND revoked_at IS NULL")
    .bind(nowIso(), await sha256(token)).run();
  return json({ ok: true }, 200, { ...headers, "set-cookie": guardianCookie("", 0) });
}

async function listRows(env, sql, ...values) {
  const result = await env.DB.prepare(sql).bind(...values).all();
  return result.results || [];
}

// Signed student-bound license activation. The private key is a Worker secret.
let signingKeyPromise = null;
let signingKeyPem = null;
async function loadSigningKey(env) {
  const pem = String(env.LICENSE_PRIVATE_KEY_PEM || "").trim();
  if (!pem || !pem.includes("-----BEGIN PRIVATE KEY-----") || !pem.includes("-----END PRIVATE KEY-----")) {
    throw Object.assign(new Error("کلید امضای مجوز در سرویس تعریف نشده است."), { status: 503 });
  }
  if (signingKeyPromise && signingKeyPem === pem) return signingKeyPromise;
  signingKeyPem = pem;
  const b64 = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = atob(b64);
  const der = Uint8Array.from(binary, ch => ch.charCodeAt(0));
  signingKeyPromise = crypto.subtle.importKey("pkcs8", der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  return signingKeyPromise;
}
let publicKeyPromise = null;
let publicKeyPemCache = null;
async function loadPublicKey(env) {
  const pem = String(env.LICENSE_PUBLIC_KEY_PEM || "").trim();
  if (!pem || !pem.includes("-----BEGIN PUBLIC KEY-----") || !pem.includes("-----END PUBLIC KEY-----")) {
    throw Object.assign(new Error("کلید عمومی مجوز در سرویس تعریف نشده است."), { status: 503 });
  }
  if (publicKeyPromise && publicKeyPemCache === pem) return publicKeyPromise;
  publicKeyPemCache = pem;
  const b64 = pem.replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\s/g, "");
  const binary = atob(b64);
  const der = Uint8Array.from(binary, ch => ch.charCodeAt(0));
  publicKeyPromise = crypto.subtle.importKey("spki", der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  return publicKeyPromise;
}
async function verifySigningPair(env) {
  const privateKey = await loadSigningKey(env);
  const publicKey = await loadPublicKey(env);
  const message = new TextEncoder().encode("tahouri-license-signing-key-pair-check-v1");
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, message);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, signature, message);
  if (!valid) throw Object.assign(new Error("کلید خصوصی و عمومی مجوز با هم مطابقت ندارند."), { status: 503 });
  return true;
}

async function signEntitlement(claims, env) {
  const key = await loadSigningKey(env);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key,
    new TextEncoder().encode(JSON.stringify(claims)));
  const bytes = new Uint8Array(sig);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { claims, signature: btoa(binary), algorithm: "RSASSA-PKCS1-v1_5-SHA256" };
}
function iranianDateParts(date) {
  const parts = new Intl.DateTimeFormat("en-US-u-ca-persian", {
    timeZone: "Asia/Tehran", year: "numeric", month: "numeric", day: "numeric"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.filter(x => x.type !== "literal").map(x => [x.type, Number(x.value)]));
  return { year: values.year, month: values.month, day: values.day };
}
function findPersianDateUtc(year, month, day) {
  const start = Date.UTC(Number(year) + 621, 2, 1);
  const end = Date.UTC(Number(year) + 621, 8, 30);
  const target = Number(year) * 10000 + Number(month) * 100 + Number(day);
  for (let time = start; time <= end; time += 86400000) {
    const date = new Date(time), p = iranianDateParts(date);
    if (p.year * 10000 + p.month * 100 + p.day === target) return date;
  }
  throw new Error("تاریخ سال تحصیلی قابل محاسبه نیست.");
}
function tehranMidnight(year, month, day) {
  return new Date(findPersianDateUtc(year, month, day).getTime() - 12600000);
}
function academicPeriodForYear(value) {
  const year = Number(value);
  if (!Number.isInteger(year) || year < 1300 || year > 1600) throw Object.assign(new Error("سال تحصیلی نامعتبر است."), { status: 400 });
  const from = tehranMidnight(year, 7, 1);
  const next = tehranMidnight(year + 1, 7, 1);
  return { academicYear: String(year), validFrom: from.toISOString(), validUntil: new Date(next.getTime() - 1).toISOString() };
}
function gradeLevel(gradeId) {
  const match = String(gradeId || "").match(/^(?:grade)?(\d+)$/i);
  return match ? Number(match[1]) : null;
}
async function activateLicense(request, env, headers) {
  // Activation is a browser-facing cross-origin POST: require an explicitly trusted Origin.
  // Reject simple content types so cross-site HTML forms cannot submit activation payloads.
  const origin = request.headers.get("Origin");
  if (!origin || !allowedOrigin(request, env)) return error("مبدأ درخواست مجاز نیست.", 403, headers);
  const contentType = String(request.headers.get("Content-Type") || "")
    .split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
  }
  const body = await bodyJson(request);
  const code = bounded(body.code, 256, "code").toUpperCase();
  const gradeId = validIdentifier(body.gradeId, "gradeId");
  const studentId = validIdentifier(body.studentId, "studentId");
  const installationId = validIdentifier(body.installationId, "installationId");
  const deviceKeyId = body.deviceKeyId ? validIdentifier(body.deviceKeyId, "deviceKeyId") : null;
  const devicePublicKeyJwk = body.devicePublicKeyJwk || null;
  if (Boolean(deviceKeyId) !== Boolean(devicePublicKeyJwk)) return error("شناسه و کلید عمومی دستگاه باید با هم ارسال شوند.", 400, headers);
  if (devicePublicKeyJwk) {
    if (devicePublicKeyJwk.kty !== "EC" || devicePublicKeyJwk.crv !== "P-256" ||
        typeof devicePublicKeyJwk.x !== "string" || typeof devicePublicKeyJwk.y !== "string") {
      return error("کلید عمومی دستگاه معتبر نیست.", 400, headers);
    }
    await crypto.subtle.importKey("jwk", devicePublicKeyJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  }
  const renewalMode = String(body.renewalMode || "promotion").trim().toLowerCase();
  if (!["promotion", "repeat"].includes(renewalMode)) return error("نوع رزرو سال بعد معتبر نیست.", 400, headers);

  const ipHash = await sha256(request.headers.get("CF-Connecting-IP") || "unknown");
  const actor = "activation:" + ipHash;
  const since = new Date(Date.now() - 60000).toISOString();
  const attempts = await env.DB.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE event_type = 'activation.attempt' AND actor = ? AND created_at >= ?").bind(actor, since).first();
  if (Number(attempts?.count || 0) >= 10) {
    return error("تعداد تلاش‌های فعال‌سازی بیش از حد مجاز است.", 429, headers);
  }
  await audit(env, "activation.attempt", actor, { metadata: { gradeId } });

  const codeHash = await sha256(code);
  const codeRecord = await env.DB.prepare("SELECT code_hash AS codeHash, student_id AS studentId, grade_id AS gradeId, academic_year AS academicYear, renewal_mode AS renewalMode, status, used_at AS usedAt FROM activation_codes WHERE code_hash = ?").bind(codeHash).first();
  if (!codeRecord) return error("کد فعال‌سازی معتبر نیست.", 400, headers);
  if (!codeRecord.studentId || codeRecord.studentId !== studentId) return error("این کد برای پروفایل انتخاب‌شده صادر نشده است.", 409, headers);
  const studentAccount = await env.DB.prepare("SELECT status FROM student_accounts WHERE student_id = ?").bind(studentId).first();
  if (!studentAccount || studentAccount.status !== "active") return error("حساب این پروفایل فعال نیست یا در فهرست دانش‌آموزان ثبت نشده است.", 409, headers);
  if (codeRecord.gradeId !== gradeId) return error("این کد مربوط به پایه انتخاب‌شده نیست.", 400, headers);

  const requestedYear = Number(codeRecord.academicYear), activeYear = iranianYear();
  if (!Number.isInteger(requestedYear) || requestedYear < activeYear || requestedYear > activeYear + 1) {
    return error("این کد مربوط به سال تحصیلی مجاز فعلی یا سال تحصیلی بعد است.", 400, headers);
  }
  if (codeRecord.status !== "active" || codeRecord.usedAt) return error("این کد قبلاً استفاده شده یا غیرفعال است.", 409, headers);

  const futureRenewal = requestedYear > activeYear;
  if (futureRenewal && codeRecord.renewalMode !== renewalMode) {
    return error(renewalMode === "repeat" ? "این کد برای رزرو پایه تکراری صادر نشده است." : "این کد برای انتقال به پایه بعدی صادر نشده است.", 409, headers);
  }
  if (futureRenewal) {
    const now = nowIso();
    const current = await env.DB.prepare("SELECT license_id AS licenseId, grade_id AS gradeId FROM licenses WHERE product_id = ? AND student_id = ? AND status = 'active' AND valid_from <= ? AND valid_until > ? ORDER BY valid_until DESC LIMIT 1").bind(PRODUCT_ID, studentId, now, now).first();
    if (!current) return error("رزرو سال بعد فقط برای پروفایلی که مجوز فعال فعلی دارد مجاز است.", 409, headers);
    const currentLevel = gradeLevel(current.gradeId), targetLevel = gradeLevel(gradeId);
    if (currentLevel === null || targetLevel === null) return error("پایه فعلی یا پایه مقصد برای رزرو سال بعد قابل تشخیص نیست.", 409, headers);
    if (renewalMode === "promotion" && targetLevel !== currentLevel + 1) return error("رزرو سال بعد باید برای پایه تحصیلی بعدی انجام شود.", 409, headers);
    if (renewalMode === "repeat" && targetLevel !== currentLevel) return error("تکرار پایه فقط برای همان پایه فعلی مجاز است.", 409, headers);
    const existing = await env.DB.prepare("SELECT license_id AS licenseId FROM licenses WHERE product_id = ? AND student_id = ? AND grade_id = ? AND academic_year = ? AND status = 'future' LIMIT 1").bind(PRODUCT_ID, studentId, gradeId, String(requestedYear)).first();
    if (existing) return error("برای این پروفایل و سال تحصیلی، رزرو قبلاً ثبت شده است.", 409, headers);
  }

  const period = academicPeriodForYear(requestedYear);
  const licenseId = "lic_" + crypto.randomUUID();
  const claims = {
    licenseId, productId: PRODUCT_ID, academicYear: String(period.academicYear),
    gradeScope: gradeId, studentId, validFrom: period.validFrom,
    validUntil: period.validUntil, installationBinding: installationId, entitlementVersion: 1,
    ...(deviceKeyId ? { deviceKeyId } : {})
  };
  const entitlement = await signEntitlement(claims, env);
  const now = nowIso();
  const results = await env.DB.batch([
    env.DB.prepare("UPDATE activation_codes SET status = 'used', used_at = ?, license_id = ? WHERE code_hash = ? AND status = 'active' AND used_at IS NULL AND EXISTS (SELECT 1 FROM student_accounts WHERE student_id = ? AND status = 'active')").bind(now, licenseId, codeHash, studentId),
    env.DB.prepare("INSERT INTO licenses (license_id, code_hash, product_id, student_id, grade_id, academic_year, valid_from, valid_until, installation_binding, device_key_id, device_public_key_jwk, status, entitlement_json, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM activation_codes WHERE code_hash = ? AND status = 'used' AND license_id = ?)").bind(licenseId, codeHash, PRODUCT_ID, studentId, gradeId, period.academicYear, period.validFrom, period.validUntil, installationId, deviceKeyId, devicePublicKeyJwk ? JSON.stringify(devicePublicKeyJwk) : null, futureRenewal ? "future" : "active", JSON.stringify(entitlement), now, codeHash, licenseId),
    env.DB.prepare("INSERT INTO audit_log (event_type, actor, license_id, code_hash, created_at, metadata_json) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM licenses WHERE license_id = ?)").bind(futureRenewal ? "license.renewal_reserved" : "license.activated", "client", licenseId, codeHash, now, JSON.stringify({ gradeId, studentId, academicYear: period.academicYear, validFrom: period.validFrom }), licenseId),
    env.DB.prepare(`UPDATE student_accounts SET activation_status = 'active', updated_at = ?
      WHERE student_id = ? AND status = 'active'
      AND EXISTS (SELECT 1 FROM licenses WHERE license_id = ? AND student_id = ?)`).bind(now, studentId, licenseId, studentId)
  ]);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1 ||
      Number(results?.[1]?.meta?.changes || 0) !== 1 ||
      Number(results?.[2]?.meta?.changes || 0) !== 1 ||
      Number(results?.[3]?.meta?.changes || 0) !== 1) {
    return error("این کد قبلاً استفاده شده یا غیرفعال است.", 409, headers);
  }
  return json({ valid: true, renewalStored: futureRenewal, entitlement }, 200, headers);
}
async function licenseStatus(request, env, url, headers) {
  const licenseId = String(url.searchParams.get("licenseId") || "").trim();
  if (!licenseId) return json({ ok: false, valid: false, message: "licenseId الزامی است." }, 400, headers);
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(licenseId)) return json({ ok: false, valid: false, message: "licenseId نامعتبر است." }, 400, headers);

  // This public endpoint is deliberately read-only and returns no student or enrollment metadata.
  // Keep invalid outcomes indistinguishable so callers cannot enumerate license state.
  const row = await env.DB.prepare(
    "SELECT valid_from AS validFrom, valid_until AS validUntil, status FROM licenses WHERE license_id = ?"
  ).bind(licenseId).first();
  if (!row || row.status === "revoked") return json({ ok: true, valid: false }, 200, headers);

  const from = Date.parse(row.validFrom), until = Date.parse(row.validUntil);
  if (!Number.isFinite(from) || !Number.isFinite(until) ||
      from > Date.now() || until <= Date.now()) {
    return json({ ok: true, valid: false }, 200, headers);
  }
  if (row.status !== "active" && row.status !== "future") {
    return json({ ok: true, valid: false }, 200, headers);
  }

  // A due future license is effective by date, but GET must never persist a status transition.
  return json({ ok: true, valid: true }, 200, headers);
}

function normalizeStudentProfiles(profiles) {
  if (!Array.isArray(profiles) || profiles.length < 1 || profiles.length > 100) {
    throw Object.assign(new Error("فهرست پروفایل‌ها باید بین ۱ تا ۱۰۰ مورد داشته باشد."), { status: 400 });
  }
  const normalized = new Map();
  for (const item of profiles) {
    const studentId = validIdentifier(item?.studentId, "studentId");
    const fullName = bounded(item?.fullName ?? item?.name, 160, "نام دانش‌آموز");
    const gradeId = validIdentifier(item?.gradeId ?? item?.grade, "gradeId");
    if (!/^grade[1-6]$/.test(gradeId)) throw Object.assign(new Error("پایهٔ دانش‌آموز معتبر نیست."), { status: 400 });
    const prior = normalized.get(studentId);
    if (prior && (prior.fullName !== fullName || prior.gradeId !== gradeId)) {
      throw Object.assign(new Error("یک شناسه در فایل با اطلاعات متفاوت تکرار شده است."), { status: 400 });
    }
    normalized.set(studentId, { studentId, fullName, gradeId });
  }
  return [...normalized.values()];
}

async function importStudentProfiles(env, profiles) {
  const normalized = normalizeStudentProfiles(profiles);
  const imported = [];
  let alreadyRegistered = 0;
  for (const profile of normalized) {
    const existing = await env.DB.prepare("SELECT full_name AS fullName, grade_id AS gradeId, status FROM student_accounts WHERE student_id = ?").bind(profile.studentId).first();
    if (!existing) { imported.push(profile); continue; }
    if (existing.fullName !== profile.fullName || existing.gradeId !== profile.gradeId || existing.status !== "active") {
      throw Object.assign(new Error("این شناسه قبلاً با اطلاعات متفاوت ثبت شده یا بایگانی شده است: " + profile.studentId), { status: 409 });
    }
    alreadyRegistered++;
  }
  if (imported.length) {
    const createdAt = nowIso();
    const statements = [];
    for (const profile of imported) {
      statements.push(env.DB.prepare("INSERT INTO student_accounts (student_id, full_name, grade_id, status, activation_status, created_at, updated_at) VALUES (?, ?, ?, 'active', 'inactive', ?, ?)").bind(profile.studentId, profile.fullName, profile.gradeId, createdAt, createdAt));
      statements.push(env.DB.prepare("INSERT INTO audit_log (event_type, actor, license_id, code_hash, created_at, metadata_json) VALUES ('student.imported', 'admin', NULL, NULL, ?, ?)").bind(createdAt, JSON.stringify({ studentId: profile.studentId, gradeId: profile.gradeId })));
    }
    const results = await env.DB.batch(statements);
    if (results.length !== statements.length || results.some(result => Number(result?.meta?.changes || 0) !== 1)) {
      throw Object.assign(new Error("ورود فهرست پروفایل‌ها کامل نشد."), { status: 500 });
    }
  }
  return { imported: imported.length, alreadyRegistered, total: normalized.length };
}

async function adminRoute(request, env, url, headers) {
  const path = url.pathname;

  // Browser admin mutations must carry a trusted Origin and JSON content type.
  // SameSite cookies are defense in depth, not a replacement for server-side CSRF checks.
  if (request.method === "POST") {
    const origin = request.headers.get("Origin");
    if (!origin || !allowedOrigin(request, env)) {
      return error("مبدأ درخواست مجاز نیست.", 403, headers);
    }
    if (path === "/api/admin/login" || path === "/api/admin/logout") {
      const contentType = String(request.headers.get("Content-Type") || "")
        .split(";")[0].trim().toLowerCase();
      if (contentType !== "application/json") {
        return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
      }
    }
  }
  if (path === "/api/admin/login" && request.method === "POST") return login(request, env, headers);
  if (path === "/api/admin/logout" && request.method === "POST") {
    const id = parseCookie(request, COOKIE_NAME);
    if (id) await env.DB.prepare("DELETE FROM admin_sessions WHERE session_hash = ?").bind(await sha256(id)).run();
    return json({ ok: true }, 200, { ...headers, "set-cookie": cookieHeader("", 0) });
  }
  if (path === "/api/admin/session" && request.method === "GET") {
    return await requireAdmin(request, env) ? json({ ok: true }, 200, headers) : json({ ok: false }, 401, headers);
  }
  if (!await requireAdmin(request, env)) return json({ ok: false, message: "نشست مدیر معتبر نیست." }, 401, headers);

  if (request.method === "POST") {
    const contentType = String(request.headers.get("Content-Type") || "")
      .split(";")[0].trim().toLowerCase();
    if (contentType !== "application/json") {
      return error("نوع محتوای درخواست باید application/json باشد.", 415, headers);
    }
  }

  if (path === "/api/admin/sessions/revoke-all" && request.method === "POST") {
    const revokedAt = nowIso();
    const results = await env.DB.batch([
      env.DB.prepare("DELETE FROM admin_sessions"),
      env.DB.prepare("INSERT INTO audit_log (event_type, actor, license_id, code_hash, created_at, metadata_json) VALUES (?, ?, NULL, NULL, ?, ?)")
        .bind("admin.sessions.revoked", "admin", revokedAt, JSON.stringify({ reason: "manual_global_revocation" }))
    ]);
    if (!Array.isArray(results) || results.length !== 2 || Number(results[1]?.meta?.changes || 0) !== 1) {
      return error("لغو نشست‌ها و ثبت گزارش عملیات کامل نشد.", 500, headers);
    }
    const revokedSessions = Number(results[0]?.meta?.changes || 0);
    return json({ ok: true, revokedSessions }, 200, { ...headers, "set-cookie": cookieHeader("", 0) });
  }

  if (path === "/api/admin/guardians/invitations" && request.method === "GET")
    return await listGuardianInvitations(env, headers);
  if (path === "/api/admin/guardians/invitations" && request.method === "POST")
    return error("صدور دعوت‌نامه قدیمی غیرفعال است؛ اتصال باید با درخواست والد و تأیید دانش‌آموز انجام شود.", 410, headers);
  if (path === "/api/admin/guardians/invitations/revoke" && request.method === "POST")
    return await revokeGuardianInvitation(request, env, headers);
  if (path === "/api/metrics" && request.method === "GET") {
    const [activations, activationAttempts, licenseRevocations, activeLicenses, activeStudents] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE event_type IN ('license.activated', 'license.renewal_reserved')").first(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE event_type = 'activation.attempt'").first(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE event_type = 'license.revoked'").first(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM licenses WHERE status = 'active'").first(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM student_accounts WHERE status = 'active' AND activation_status = 'active'").first()
    ]);
    return json({ ok: true, metrics: {
      activations: Number(activations?.count || 0),
      activationAttempts: Number(activationAttempts?.count || 0),
      licenseRevocations: Number(licenseRevocations?.count || 0),
      activeLicenses: Number(activeLicenses?.count || 0),
      activeStudents: Number(activeStudents?.count || 0),
      note: "آمار از گزارش عملیات و جداول زنده D1 خوانده می‌شود؛ درخواست‌ها و خطاهای 5xx در این نسخه ثبت نمی‌شوند."
    } }, 200, headers);
  }
  if (path === "/api/metrics/alerts" && request.method === "GET") return json({ ok: true, alerts: [] }, 200, headers);
  if (path === "/api/admin/students" && request.method === "GET") {
    const students = await listRows(env, "SELECT student_id AS studentId, full_name AS fullName, grade_id AS gradeId, status, activation_status AS activationStatus, created_at AS createdAt, updated_at AS updatedAt FROM student_accounts ORDER BY created_at DESC LIMIT 1000");
    return json({ ok: true, students }, 200, headers);
  }
  if (path === "/api/admin/students" && request.method === "POST") {
    const body = await bodyJson(request);
    const result = await importStudentProfiles(env, [body]);
    const profile = normalizeStudentProfiles([body])[0];
    const student = await env.DB.prepare("SELECT student_id AS studentId, full_name AS fullName, grade_id AS gradeId, status, activation_status AS activationStatus, created_at AS createdAt, updated_at AS updatedAt FROM student_accounts WHERE student_id = ?").bind(profile.studentId).first();
    return json({ ok: true, student, alreadyRegistered: result.alreadyRegistered === 1 }, result.imported ? 201 : 200, headers);
  }
  if (path === "/api/admin/students/import" && request.method === "POST") {
    const body = await bodyJson(request);
    const result = await importStudentProfiles(env, body.profiles);
    return json({ ok: true, ...result }, 200, headers);
  }
  if (path === "/api/admin/students/archive" && request.method === "POST") {
    const body = await bodyJson(request);
    const studentId = validIdentifier(body.studentId, "studentId");
    const updatedAt = nowIso();
    const results = await env.DB.batch([
      env.DB.prepare("INSERT INTO audit_log (event_type, actor, license_id, code_hash, created_at, metadata_json) SELECT 'student.archived', 'admin', NULL, NULL, ?, ? WHERE EXISTS (SELECT 1 FROM student_accounts WHERE student_id = ? AND status = 'active')").bind(updatedAt, JSON.stringify({ studentId }), studentId),
      env.DB.prepare("UPDATE student_accounts SET status = 'archived', updated_at = ? WHERE student_id = ? AND status = 'active'").bind(updatedAt, studentId),
      env.DB.prepare("UPDATE activation_codes SET status = 'revoked' WHERE student_id = ? AND status = 'active' AND used_at IS NULL").bind(studentId),
      env.DB.prepare("UPDATE licenses SET status = 'revoked', revoked_at = ? WHERE student_id = ? AND status IN ('active', 'future')").bind(updatedAt, studentId)
    ]);
    if (!results?.[0]?.meta?.changes || !results?.[1]?.meta?.changes) return error("حساب فعال دانش‌آموز پیدا نشد.", 404, headers);
    return json({ ok: true }, 200, headers);
  }
  if (path === "/api/admin/codes/bulk" && request.method === "POST") {
    const body = await bodyJson(request);
    if (!Array.isArray(body.studentIds) || body.studentIds.length < 1 || body.studentIds.length > 100) {
      return error("فهرست شناسه‌ها باید بین ۱ تا ۱۰۰ پروفایل داشته باشد.", 400, headers);
    }
    const studentIds = body.studentIds.map(value => validIdentifier(value, "studentId"));
    if (new Set(studentIds).size !== studentIds.length) {
      return error("شناسه‌های تکراری در فهرست صدور گروهی مجاز نیستند.", 400, headers);
    }
    const academicYear = String(body.academicYear || iranianYear()).trim();
    const currentYear = iranianYear();
    if (academicYear !== String(currentYear)) {
      return error("صدور گروهی در این مرحله فقط برای سال تحصیلی جاری مجاز است.", 400, headers);
    }

    const placeholders = studentIds.map(() => "?").join(", ");
    const students = await listRows(env, `SELECT student_id AS studentId, full_name AS fullName,
      grade_id AS gradeId, status, activation_status AS activationStatus
      FROM student_accounts WHERE student_id IN (${placeholders})`, ...studentIds);
    if (students.length !== studentIds.length) {
      return error("یک یا چند پروفایل در فهرست دانش‌آموزان ثبت‌شده پیدا نشد؛ هیچ کدی صادر نشد.", 409, headers);
    }
    const byId = new Map(students.map(student => [student.studentId, student]));
    const orderedStudents = studentIds.map(id => byId.get(id));
    if (orderedStudents.some(student => student.status !== "active" || student.activationStatus === "active")) {
      return error("فقط پروفایل‌های ثبت‌شده و هنوز فعال‌نشده مجازند؛ هیچ کدی صادر نشد.", 409, headers);
    }
    if (orderedStudents.some(student => {
      const level = gradeLevel(student.gradeId);
      return !Number.isInteger(level) || level < 1 || level > 6;
    })) {
      return error("پایهٔ یکی از پروفایل‌ها معتبر نیست؛ هیچ کدی صادر نشد.", 409, headers);
    }

    const existingCodes = await listRows(env, `SELECT student_id AS studentId FROM activation_codes
      WHERE student_id IN (${placeholders}) AND academic_year = ? AND status IN ('active', 'used')`,
      ...studentIds, academicYear);
    if (existingCodes.length) {
      return json({ ok: false, message: "برای یک یا چند پروفایل در سال جاری قبلاً کد فعال یا مصرف‌شده وجود دارد؛ هیچ کدی صادر نشد.", conflicts: existingCodes.map(row => row.studentId) }, 409, headers);
    }

    const createdAt = nowIso();
    const codes = [];
    const statements = [];
    for (const student of orderedStudents) {
      const code = makeCode(student.gradeId, academicYear);
      codes.push({ studentId: student.studentId, fullName: student.fullName, gradeId: student.gradeId, code });
      statements.push(env.DB.prepare(`INSERT INTO activation_codes
        (code_hash, code_preview, product_id, student_id, grade_id, academic_year, renewal_mode, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'promotion', 'active', ?)`)
        .bind(await sha256(code.toUpperCase()), preview(code), PRODUCT_ID, student.studentId, student.gradeId, academicYear, createdAt));
      statements.push(env.DB.prepare(`INSERT INTO audit_log
        (event_type, actor, license_id, code_hash, created_at, metadata_json)
        VALUES ('codes.created', 'admin', NULL, NULL, ?, ?)`)
        .bind(createdAt, JSON.stringify({ studentId: student.studentId, gradeId: student.gradeId, academicYear, renewalMode: "promotion", count: 1, batch: true })));
    }
    const results = await env.DB.batch(statements);
    if (results.length !== statements.length || results.some(result => Number(result?.meta?.changes || 0) !== 1)) {
      return error("ثبت گروهی کدها و گزارش عملیات کامل نشد.", 500, headers);
    }
    return json({ ok: true, academicYear, count: codes.length, codes }, 201, headers);
  }

  if (path === "/api/admin/codes" && request.method === "GET") {
    const codes = await listRows(env, `SELECT code_preview AS codePreview, product_id AS productId, student_id AS studentId,
      grade_id AS gradeId, academic_year AS academicYear, renewal_mode AS renewalMode, status,
      created_at AS createdAt, used_at AS usedAt, license_id AS licenseId
      FROM activation_codes ORDER BY created_at DESC LIMIT 500`);
    return json({ ok: true, codes }, 200, headers);
  }
  if (path === "/api/admin/codes" && request.method === "POST") {
    const body = await bodyJson(request);
    const studentId = validIdentifier(body.studentId, "studentId");
    const gradeId = validIdentifier(body.gradeId, "gradeId");
    const student = await env.DB.prepare("SELECT student_id AS studentId, grade_id AS gradeId, status FROM student_accounts WHERE student_id = ?").bind(studentId).first();
    if (!student || student.status !== "active") return error("ابتدا پروفایل موجود را در پنل مدیریت ثبت کنید.", 409, headers);
    const academicYear = String(body.academicYear || iranianYear()).trim();
    const renewalMode = String(body.renewalMode || "promotion").toLowerCase();
    const currentYear = iranianYear();
    if (!/^[0-9]{4}$/.test(academicYear) || Number(academicYear) < currentYear || Number(academicYear) > currentYear + 1)
      return error("سال تحصیلی باید سال جاری یا سال تحصیلی بعد باشد.", 400, headers);
    if (!["promotion", "repeat"].includes(renewalMode)) return error("نوع رزرو معتبر نیست.", 400, headers);
    if (Number(academicYear) === currentYear && renewalMode === "repeat")
      return error("کد تکرار پایه فقط برای سال تحصیلی بعد قابل ساخت است.", 400, headers);
    const currentLevel = gradeLevel(student.gradeId), targetLevel = gradeLevel(gradeId);
    const allowedGrade = Number(academicYear) === currentYear ? targetLevel === currentLevel :
      renewalMode === "promotion" ? targetLevel === currentLevel + 1 : targetLevel === currentLevel;
    if (!Number.isInteger(currentLevel) || !Number.isInteger(targetLevel) ||
        currentLevel < 1 || currentLevel > 6 || targetLevel < 1 || targetLevel > 7 || !allowedGrade) {
      return error("پایهٔ کد با پایهٔ فعلی پروفایل و نوع تمدید سازگار نیست.", 409, headers);
    }
    const count = Math.min(Math.max(Number(body.count || 1), 1), 100);
    if (!Number.isInteger(count)) return error("تعداد کد نامعتبر است.", 400, headers);
    const created = [];
    const statements = [];
    const createdAt = nowIso();
    for (let i = 0; i < count; i++) {
      const code = makeCode(gradeId, academicYear);
      created.push(code);
      statements.push(env.DB.prepare(`INSERT INTO activation_codes
        (code_hash, code_preview, product_id, student_id, grade_id, academic_year, renewal_mode, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`)
        .bind(await sha256(code.toUpperCase()), preview(code), PRODUCT_ID, studentId, gradeId, academicYear, renewalMode, createdAt));
    }
    statements.push(env.DB.prepare(`INSERT INTO audit_log
      (event_type, actor, license_id, code_hash, created_at, metadata_json)
      VALUES ('codes.created', 'admin', NULL, NULL, ?, ?)`)
      .bind(createdAt, JSON.stringify({ studentId, gradeId, academicYear, renewalMode, count })));
    const results = await env.DB.batch(statements);
    if (results.length !== count + 1 || results.some(result => Number(result?.meta?.changes || 0) !== 1)) {
      return error("ثبت کدها و گزارش عملیات کامل نشد.", 500, headers);
    }
    return json({ ok: true, codes: created, studentId }, 201, headers);
  }
  if (path === "/api/admin/codes/revoke" && request.method === "POST") {
    const body = await bodyJson(request);
    const code = bounded(body.code, 256, "code").toUpperCase();
    const codeHash = await sha256(code);
    const revokedAt = nowIso();
    const results = await env.DB.batch([
      env.DB.prepare(`INSERT INTO audit_log
        (event_type, actor, license_id, code_hash, created_at, metadata_json)
        SELECT 'code.revoked', 'admin', NULL, ?, ?, '{}'
        WHERE EXISTS (SELECT 1 FROM activation_codes
          WHERE code_hash = ? AND status = 'active' AND used_at IS NULL)`)
        .bind(codeHash, revokedAt, codeHash),
      env.DB.prepare(`UPDATE activation_codes SET status = 'revoked'
        WHERE code_hash = ? AND status = 'active' AND used_at IS NULL`).bind(codeHash)
    ]);
    if (!results?.[0]?.meta?.changes || !results?.[1]?.meta?.changes) {
      return error("کد فعال و قابل لغو پیدا نشد.", 404, headers);
    }
    return json({ ok: true }, 200, headers);
  }
  if (path === "/api/admin/licenses/device-reissues/finalize" && request.method === "POST") return await finalizeDeviceReissue(request, env, headers);
  if (path === "/api/admin/licenses/device-reissues" && request.method === "GET") {
    const requests = await listRows(env, `SELECT r.request_id AS requestId, r.student_id AS studentId,
      s.full_name AS studentName, r.old_license_id AS oldLicenseId, r.status,
      r.created_at AS createdAt, r.expires_at AS expiresAt,
      r.device_key_id AS deviceKeyId, r.proof_verified_at AS proofVerifiedAt,
      r.replacement_license_id AS replacementLicenseId, r.completed_at AS completedAt
      FROM admin_device_reissues r JOIN student_accounts s ON s.student_id = r.student_id
      ORDER BY r.created_at DESC LIMIT 100`);
    return json({ ok: true, requests }, 200, headers);
  }
  if (path === "/api/admin/licenses/device-reissues" && request.method === "POST") {
    const body = await bodyJson(request);
    const oldLicenseId = validIdentifier(body.oldLicenseId, "oldLicenseId");
    const now = Date.now();
    const nowText = new Date(now).toISOString();
    const oldLicense = await env.DB.prepare(`SELECT l.license_id AS licenseId, l.product_id AS productId,
      l.student_id AS studentId, l.grade_id AS gradeId, l.academic_year AS academicYear,
      l.valid_from AS validFrom, l.valid_until AS validUntil, l.status,
      s.full_name AS fullName, s.status AS studentStatus, s.activation_status AS activationStatus
      FROM licenses l JOIN student_accounts s ON s.student_id = l.student_id
      WHERE l.license_id = ?`).bind(oldLicenseId).first();
    if (!oldLicense || oldLicense.productId !== PRODUCT_ID ||
        oldLicense.status !== "active" || oldLicense.studentStatus !== "active" ||
        oldLicense.activationStatus !== "active" ||
        !Number.isFinite(Date.parse(oldLicense.validFrom)) || Date.parse(oldLicense.validFrom) > now ||
        !Number.isFinite(Date.parse(oldLicense.validUntil)) || Date.parse(oldLicense.validUntil) <= now) {
      return error("مجوز فعال و معتبر برای دانش‌آموز فعال پیدا نشد.", 409, headers);
    }
    await env.DB.prepare(`UPDATE admin_device_reissues SET status = 'expired'
      WHERE old_license_id = ? AND status IN ('pending','proved') AND expires_at <= ?`)
      .bind(oldLicenseId, nowText).run();
    const pending = await env.DB.prepare(`SELECT request_id FROM admin_device_reissues
      WHERE old_license_id = ? AND status IN ('pending','proved') AND expires_at > ? LIMIT 1`)
      .bind(oldLicenseId, nowText).first();
    if (pending) return error("برای این مجوز درخواست انتقال باز وجود دارد.", 409, headers);

    const requestId = "dvr_" + randomHex(16);
    const code = "THR-" + randomHex(12).toUpperCase();
    const codeHash = await sha256(code);
    const expiresAt = new Date(now + 10 * 60 * 1000).toISOString();
    const statements = [
      env.DB.prepare(`INSERT INTO admin_device_reissues
        (request_id, code_hash, student_id, old_license_id, status, created_at, expires_at)
        SELECT ?, ?, ?, ?, 'pending', ?, ?
        WHERE EXISTS (SELECT 1 FROM licenses l JOIN student_accounts s ON s.student_id = l.student_id
          WHERE l.license_id = ? AND l.student_id = ? AND l.status = 'active'
            AND l.product_id = ? AND s.status = 'active' AND s.activation_status = 'active'
            AND l.valid_from <= ? AND l.valid_until > ?)
          AND NOT EXISTS (SELECT 1 FROM admin_device_reissues
            WHERE old_license_id = ? AND status IN ('pending','proved') AND expires_at > ?)`)
        .bind(requestId, codeHash, oldLicense.studentId, oldLicenseId, nowText, expiresAt,
          oldLicenseId, oldLicense.studentId, PRODUCT_ID, nowText, nowText, oldLicenseId, nowText),
      env.DB.prepare(`INSERT INTO audit_log
        (event_type, actor, license_id, code_hash, created_at, metadata_json)
        SELECT 'license.device_reissue.requested', 'admin', ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM admin_device_reissues WHERE request_id = ?)`)
        .bind(oldLicenseId, codeHash, nowText,
          JSON.stringify({ requestId, studentId: oldLicense.studentId, expiresAt }), requestId)
    ];
    const results = await env.DB.batch(statements);
    if (Number(results?.[0]?.meta?.changes || 0) !== 1 ||
        Number(results?.[1]?.meta?.changes || 0) !== 1) {
      return error("درخواست انتقال ایجاد نشد؛ وضعیت مجوز را دوباره بررسی کنید.", 409, headers);
    }
    return json({ ok: true, request: {
      requestId, studentId: oldLicense.studentId, studentName: oldLicense.fullName || null,
      oldLicenseId, code, status: "pending", createdAt: nowText, expiresAt
    } }, 201, headers);
  }
  if (path === "/api/admin/licenses" && request.method === "GET") {
    const licenses = await listRows(env, `SELECT l.license_id AS licenseId, l.product_id AS productId,
      l.student_id AS studentId, l.grade_id AS gradeId, l.academic_year AS academicYear,
      l.valid_from AS validFrom, l.valid_until AS validUntil, l.installation_binding AS installationBinding,
      l.status AS status, l.created_at AS createdAt, l.revoked_at AS revokedAt,
      s.full_name AS studentName, s.status AS studentStatus, s.activation_status AS activationStatus
      FROM licenses l JOIN student_accounts s ON s.student_id = l.student_id
      ORDER BY l.created_at DESC LIMIT 500`);
    const now = Date.now();
    for (const item of licenses) {
      if (item.status === "revoked") continue;
      const from = Date.parse(item.validFrom), until = Date.parse(item.validUntil);
      item.status = Number.isFinite(from) && from > now ? "future" :
        Number.isFinite(until) && until <= now ? "expired" : item.status;
    }
    return json({ ok: true, licenses }, 200, headers);
  }
  if (path === "/api/admin/licenses/revoke" && request.method === "POST") {
    const body = await bodyJson(request);
    const licenseId = validIdentifier(body.licenseId, "licenseId");
    const result = await env.DB.prepare(`UPDATE licenses SET status = 'revoked', revoked_at = ?
      WHERE license_id = ? AND status = 'active'`).bind(nowIso(), licenseId).run();
    if (!result.meta?.changes) return error("مجوز فعال پیدا نشد.", 404, headers);
    await audit(env, "license.revoked", "admin", { licenseId });
    return json({ ok: true }, 200, headers);
  }
  if (path === "/api/admin/licenses/extend" && request.method === "POST") {
    return error("تمدید تا زمان انتقال و آزمون امضای امن مجوز غیرفعال است.", 501, headers);
  }
  if (path === "/api/admin/payments" && request.method === "GET") {
    const payments = await listRows(env, `SELECT payment_id AS paymentId, provider, authority, status,
      amount, currency, product_id AS productId, grade_id AS gradeId, academic_year AS academicYear,
      license_id AS licenseId, created_at AS createdAt, verified_at AS verifiedAt
      FROM payments ORDER BY created_at DESC LIMIT 500`);
    return json({ ok: true, payments }, 200, headers);
  }
  if (path === "/api/admin/audit" && request.method === "GET") {
    const rows = await listRows(env, `SELECT id, event_type AS eventType, actor,
      license_id AS licenseId, created_at AS createdAt, metadata_json AS metadata
      FROM audit_log ORDER BY id DESC LIMIT 500`);
    return json({ ok: true, audit: rows.map(row => ({ ...row, metadata: parseMetadata(row.metadata) })) }, 200, headers);
  }
  if (path === "/api/admin/search" && request.method === "GET") {
    const q = (url.searchParams.get("q") || "").trim();
    if (!q) return error("عبارت جستجو الزامی است.", 400, headers);
    const like = "%" + q.replace(/[%_]/g, "") + "%";
    const licenses = await listRows(env, `SELECT license_id AS licenseId, student_id AS studentId,
      grade_id AS gradeId, academic_year AS academicYear, valid_from AS validFrom,
      valid_until AS validUntil, status, created_at AS createdAt FROM licenses
      WHERE license_id = ? OR student_id = ? OR grade_id = ? OR LOWER(license_id) LIKE LOWER(?)
      OR LOWER(student_id) LIKE LOWER(?) OR LOWER(grade_id) LIKE LOWER(?) ORDER BY created_at DESC LIMIT 100`,
      q, q, q, like, like, like);
    const codes = await listRows(env, `SELECT code_preview AS codePreview, grade_id AS gradeId,
      academic_year AS academicYear, status, created_at AS createdAt, used_at AS usedAt,
      license_id AS licenseId FROM activation_codes WHERE code_preview LIKE ? OR grade_id LIKE ?
      ORDER BY created_at DESC LIMIT 100`, like, like);
    return json({ ok: true, licenses, codes }, 200, headers);
  }
  if (path === "/api/health" && request.method === "GET") {
    return health(env, headers, requestId);
  }
  return json({ ok: false, error: "not_implemented", message: "این مسیر هنوز پیاده‌سازی نشده است." }, 501, headers);
}
function parseMetadata(value) {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}
async function health(env, headers, requestId) {
  let database = "unavailable", schemaVersion = null;
  try {
    const result = await env.DB.prepare("SELECT MAX(version) AS version FROM schema_migrations").first();
    schemaVersion = Number(result?.version || 0);
    const requiredTables = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name IN ('activation_codes','licenses','audit_log','payments','admin_sessions','admin_login_attempts','schema_migrations','student_accounts','guardian_accounts','guardian_contacts','guardian_student_links','otp_challenges','guardian_sessions','guardian_student_invitations','guardian_link_requests','guardian_link_proof_challenges','admin_device_reissues')"
    ).first();
    const requiredIndexes = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'index' AND name IN ('idx_audit_actor_event_created','idx_licenses_code_hash_unique','idx_activation_grade_year_status','idx_student_accounts_grade_status','idx_activation_student_status','idx_guardian_link_requests_one_pending','idx_guardian_link_requests_student_pending','idx_guardian_link_proof_challenges_expiry')"
    ).first();
    database = schemaVersion >= 13 && Number(requiredTables?.count || 0) === 17 &&
      Number(requiredIndexes?.count || 0) === 8
      ? "connected" : "schema_incomplete";
  } catch { database = "unavailable_or_unmigrated"; }
  let signingReady = false;
  try {
    await verifySigningPair(env);
    signingReady = true;
  } catch {
    signingReady = false;
  }
  const ready = database === "connected" && signingReady;
  return json({ ok: ready, status: ready ? "healthy" : "not_ready",
    service: "tahouri-license-api", version: SERVICE_VERSION, runtime: "cloudflare-workers",
    database, schemaVersion, capabilities: { adminApi: true, codeManagement: true,
      licenseActivation: signingReady, licenseVerification: signingReady, paymentVerification: false,
      signedEntitlementExtension: false }, requestId }, ready ? 200 : 503,
    { ...headers, "x-request-id": requestId });
}


const ADMIN_HTML = "<!doctype html>\n<html lang=\"fa\" dir=\"rtl\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<title>پنل مدیریت طهوری</title>\n<link rel=\"stylesheet\" href=\"/admin.css?v=20261206-3\">\n</head>\n<body>\n<main>\n<header class=\"topbar\">\n  <div><h1>پنل مدیریت طهوری</h1><p>مدیریت فعال‌سازی، مجوزها و عملیات سرویس</p></div>\n  <div class=\"status\"><span id=\"healthDot\"></span><span id=\"health\">در حال اتصال...</span></div>\n</header>\n\n<section class=\"card\" id=\"loginCard\">\n  <h2>ورود مدیر</h2>\n  <p class=\"muted\">دسترسی این صفحه فقط برای مدیر سرویس است.</p>\n  <div class=\"form-row\"><input id=\"adminKey\" type=\"password\" autocomplete=\"current-password\" placeholder=\"رمز مدیریت\"><button data-action=\"login\">ورود</button></div>\n  <div id=\"loginError\" class=\"error\" hidden></div>\n</section>\n\n<section id=\"panel\" hidden>\n  <div class=\"toolbar\">\n    <button data-action=\"loadAll\">↻ به‌روزرسانی همه</button>\n    <button class=\"secondary\" data-action=\"logout\">خروج</button>\n    <button class=\"danger\" data-action=\"revokeAllSessions\">خروج از همه دستگاه‌ها</button>\n  </div>\n\n  <section class=\"stats\" id=\"stats\"></section>\n  <section class=\"card\" id=\"alertsCard\" hidden><h2>هشدارهای عملیاتی</h2><div id=\"alerts\"></div></section>\n\n  <section class=\"card\">\n    <h2>اتصال پروفایل‌های موجود بازی</h2>\n    <p class=\"muted\">فقط فایل خروجی پروفایل‌های طهوری را وارد کنید؛ شناسه‌ها حفظ می‌شوند و نمره‌ها و تنظیمات منتقل نمی‌شوند.</p>\n    <label>فایل فهرست پروفایل‌ها (JSON)<input id=\"studentProfilesFile\" type=\"file\" accept=\".json,application/json\"></label>\n    <button class=\"secondary\" data-action=\"importStudentsFile\">وارد کردن فهرست پروفایل‌ها</button>\n    <div id=\"students\"></div>\n  </section>\n\n  <section class=\"card\" id=\"guardianInvitationsCard\">\n    <div class=\"section-head\"><h2>دعوت والد برای اتصال به دانش‌آموز</h2><button class=\"secondary\" data-action=\"loadGuardianInvitations\">به‌روزرسانی</button></div>\n    <p class=\"muted\">برای حساب‌های ثبت‌شده با وضعیت فعال، دعوت‌نامه یک‌بارمصرف با اعتبار ۲۴ ساعت صادر می‌شود. وضعیت فعال حساب با فعال‌سازی مجوز دانش‌آموز متفاوت است.</p>\n    <div class=\"form-row\">\n      <select id=\"guardianStudentId\"><option value=\"\">انتخاب دانش‌آموز با حساب فعال</option></select>\n      <button disabled title=\"روش قدیمی غیرفعال است\">صدور دعوت‌نامه غیرفعال</button>\n    </div>\n    <div id=\"guardianInvitationResult\" class=\"code-box\" hidden></div>\n    <div id=\"guardianInvitations\"></div>\n  </section>\n\n  <section class=\"card\">\n    <h2>صدور گروهی کد فعال‌سازی</h2>\n    <p class=\"muted\">همان فایل JSON خروجی پروفایل‌ها را انتخاب کنید. برای هر پروفایل فعال و هنوز فعال‌نشده، دقیقاً یک کد برای پایه فعلی و سال تحصیلی جاری ساخته می‌شود. اگر حتی یک پروفایل قبلاً کد فعال یا مصرف‌شده داشته باشد، هیچ کدی صادر نمی‌شود.</p>\n    <label>فایل فهرست پروفایل‌ها (JSON)<input id=\"bulkProfilesFile\" type=\"file\" accept=\".json,application/json\"></label>\n    <button id=\"bulkIssueButton\" data-action=\"createBulkCodesFromFile\">صدور یک کد برای هر پروفایل فایل</button>\n    <div id=\"bulkNewCodes\" class=\"code-box\" hidden></div>\n  </section>\n\n  <section class=\"grid\">\n    <div class=\"card\">\n      <h2>ساخت کد فعال‌سازی</h2>\n      <div class=\"form-grid\">\n        <label>حساب دانش‌آموز<select id=\"studentId\"><option value=\"\">ابتدا فهرست را وارد کنید</option></select></label>\n        <label>پایه<input id=\"grade\" value=\"grade6\"></label>\n        <label>سال تحصیلی<input id=\"year\" value=\"1405\"></label>\n        <label>تعداد<input id=\"count\" type=\"number\" min=\"1\" max=\"100\" value=\"5\"></label>\n        <label>نوع کد<select id=\"renewalMode\"><option value=\"promotion\" selected>پایه سال بعد</option><option value=\"repeat\">تکرار پایه (مردودی)</option></select></label>\n      </div>\n      <button data-action=\"createCodes\">ساخت کدهای جدید</button>\n      <div id=\"newCodes\" class=\"code-box\" hidden></div>\n    </div>\n\n    <div class=\"card\">\n      <h2>لغو کد فعال‌سازی</h2>\n      <p class=\"muted\">کد کامل را وارد کنید. کدهای استفاده‌شده قابل لغو نیستند.</p>\n      <div class=\"form-row\"><input id=\"revokeCode\" placeholder=\"THR-GRADE6-1405-...\"><button class=\"danger\" data-action=\"revokeCode\">لغو کد</button></div>\n    </div>\n  </section>\n\n  <section class=\"card\">\n    <div class=\"section-head\"><h2>جست‌وجو</h2><button class=\"secondary\" data-action=\"searchAll\">جست‌وجو</button></div>\n    <div class=\"form-row\"><input id=\"searchQ\" placeholder=\"شناسه مجوز، پروفایل یا پایه\" data-enter-action=\"searchAll\"></div>\n    <div id=\"searchResults\"></div>\n  </section>\n\n  <section class=\"card\"><div class=\"section-head\"><h2>کدهای فعال‌سازی</h2><button class=\"secondary\" data-action=\"loadCodes\">به‌روزرسانی</button></div><div id=\"codes\"></div></section>\n\n  <section class=\"card\">\n    <div class=\"section-head\"><h2>مجوزها</h2><button class=\"secondary\" data-action=\"loadLicenses\">به‌روزرسانی</button></div>\n    <div id=\"licenses\"></div>\n    <div class=\"device-reissue card\" id=\"deviceReissueCard\">\n      <h3>انتقال مجوز به دستگاه جدید</h3>\n      <p class=\"muted\">فقط مجوز فعال دانش‌آموز را انتخاب کنید. کد انتقال ۱۰ دقیقه اعتبار دارد و فقط یک‌بار نمایش داده می‌شود. ساخت درخواست، مجوز فعلی را لغو نمی‌کند.</p>\n      <div class=\"form-row\">\n        <select id=\"deviceReissueLicense\"><option value=\"\">انتخاب مجوز فعال دانش‌آموز</option></select>\n        <button id=\"deviceReissueButton\" data-action=\"createDeviceReissue\">ساخت کد انتقال</button>\n      </div>\n      <div id=\"deviceReissueOutput\" class=\"code-box\" hidden>\n        <div>دانش‌آموز: <span id=\"deviceReissueStudent\"></span></div>\n        <div>کد انتقال: <strong id=\"deviceReissueCode\"></strong></div>\n        <div>اعتبار تا: <span id=\"deviceReissueExpiry\"></span></div>\n        <button class=\"secondary\" data-action=\"copyDeviceReissueCode\">کپی کد</button>\n        <p>این کد را اکنون به دانش‌آموز بدهید. پس از بستن یا تازه‌سازی صفحه، کد قابل بازیابی نیست؛ فقط وضعیت درخواست در تاریخچه می‌ماند.</p>\n      </div>\n      <div class=\"section-head\"><h3>درخواست‌های انتقال اخیر</h3><button class=\"secondary\" data-action=\"loadDeviceReissues\">به‌روزرسانی</button></div>\n      <div id=\"deviceReissueHistory\"></div>\n    </div>\n    <div class=\"action-box\">\n      <input id=\"licenseIdAction\" placeholder=\"License ID\">\n      <input id=\"extendUntil\" type=\"datetime-local\">\n      <button disabled title=\"تا تکمیل و آزمون امضای امن مجوز غیرفعال است\">تمدید (فعلاً غیرفعال)</button>\n      <button class=\"danger\" data-action=\"revokeLicense\">لغو مجوز</button>\n    </div>\n  </section>\n\n  <section class=\"card\"><div class=\"section-head\"><h2>پرداخت‌ها</h2><button class=\"secondary\" data-action=\"loadPayments\">به‌روزرسانی</button></div><div id=\"payments\"></div></section>\n  <section class=\"card\"><div class=\"section-head\"><h2>گزارش عملیات</h2><button class=\"secondary\" data-action=\"loadAudit\">به‌روزرسانی</button></div><div id=\"audit\"></div></section>\n</section>\n</main>\n<script src=\"/admin.js?v=20261206-3\"></script>\n</body>\n</html>";
const ADMIN_CSS = "*{box-sizing:border-box}body{margin:0;background:#f4f6f8;color:#18212b;font-family:Tahoma,Arial,sans-serif}main{max-width:1280px;margin:auto;padding:20px}.topbar{display:flex;justify-content:space-between;gap:20px;align-items:center;margin-bottom:18px}.topbar h1{margin:0 0 6px}.topbar p,.muted{color:#68737d}.status{display:flex;align-items:center;gap:8px;white-space:nowrap}#healthDot{width:10px;height:10px;border-radius:50%;background:#9aa3aa}#healthDot.ok{background:#2e9b5b}#healthDot.bad{background:#c74b4b}.card{background:#fff;border:1px solid #dfe4e8;border-radius:14px;padding:18px;margin-bottom:16px;box-shadow:0 2px 8px rgba(0,0,0,.03)}h2{font-size:18px;margin:0 0 14px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.form-row{display:flex;gap:8px;align-items:center}.form-row input{flex:1}.form-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px}.form-grid label{display:flex;flex-direction:column;gap:5px;font-size:13px}input,button{font:inherit;padding:10px 12px;border-radius:9px;border:1px solid #ccd3da}input{background:#fff;width:100%}button{cursor:pointer;background:#18212b;color:#fff}button.secondary{background:#eef1f3;color:#18212b}.danger{background:#a83232}.toolbar,.section-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px}.action-box{display:grid;grid-template-columns:2fr 1fr auto auto;gap:8px;margin-top:12px}.table-wrap{overflow:auto;border:1px solid #e4e8eb;border-radius:9px}table{width:100%;border-collapse:collapse;min-width:760px}th,td{text-align:right;padding:9px;border-bottom:1px solid #e5e8eb;white-space:nowrap;font-size:13px}th{background:#f7f8f9}.stats{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-bottom:16px}.stat{background:#fff;border:1px solid #dfe4e8;border-radius:12px;padding:14px}.stat strong,.stat span{display:block}.stat strong{font-size:22px;margin-bottom:5px}.stat span{color:#68737d;font-size:12px}.code-box{white-space:pre-wrap;background:#f6f7f8;padding:12px;border-radius:8px;margin-top:10px;direction:ltr;text-align:left;font-family:monospace}.alert{padding:12px;border-radius:9px;margin:7px 0;background:#fff1d6}.alert.critical{background:#ffe0e0}.alert.warning{background:#fff1d6}.alert span{margin-right:10px}.error{color:#a83232;margin-top:10px}@media(max-width:800px){main{padding:12px}.topbar{align-items:flex-start;flex-direction:column}.grid{grid-template-columns:1fr}.form-grid{grid-template-columns:1fr}.action-box{grid-template-columns:1fr}.stats{grid-template-columns:repeat(2,1fr)}.form-row{flex-direction:column;align-items:stretch}.form-row button{width:100%}}";
const ADMIN_JS = "const API=window.location.origin;\nlet loggedIn=false;\nasync function api(p,o={}){const r=await fetch(API+p,{...o,credentials:\"include\",headers:{\"Content-Type\":\"application/json\",...(o.headers||{})}});const d=await r.json().catch(()=>({message:\"پاسخ نامعتبر\"}));if(r.status===401&&p.indexOf('/login')<0){showLogin();throw Error(\"نشست مدیر معتبر نیست.\");}if(!r.ok)throw Error(d.message||\"خطا\");return d}\nfunction e(v){return String(v??\"\").replace(/[&<>\"']/g,c=>({\"&\":\"&amp;\",\"<\":\"&lt;\",\">\":\"&gt;\",'\"':\"&quot;\",\"'\":\"&#39;\"}[c]))}\nfunction showLogin(){loggedIn=false;document.getElementById(\"loginCard\").hidden=false;document.getElementById(\"panel\").hidden=true}\nfunction showPanel(){loggedIn=true;document.getElementById(\"loginCard\").hidden=true;document.getElementById(\"panel\").hidden=false}\nasync function login(){const input=document.getElementById(\"adminKey\"),err=document.getElementById(\"loginError\");err.hidden=true;try{await api(\"/api/admin/login\",{method:\"POST\",body:JSON.stringify({password:input.value})});input.value=\"\";showPanel();await loadAll()}catch(x){err.textContent=x.message;err.hidden=false}}\nasync function logout(){try{await api(\"/api/admin/logout\",{method:\"POST\"})}finally{showLogin()}}\nasync function revokeAllSessions(){if(!confirm(\"همه نشست‌های مدیریت در تمام دستگاه‌ها باطل می‌شوند و همه مدیران باید دوباره وارد شوند. ادامه می‌دهید؟\"))return;try{const d=await api(\"/api/admin/sessions/revoke-all\",{method:\"POST\"});alert(\"همه نشست‌ها باطل شدند. تعداد نشست‌های لغوشده: \"+d.revokedSessions);showLogin()}catch(x){alert(x.message)}}\nasync function checkSession(){try{const d=await api(\"/api/admin/session\");if(d.ok){showPanel();await loadAll()}else showLogin()}catch{showLogin()}}\nasync function loadHealth(){try{const d=await fetch(API+\"/api/health\",{cache:\"no-store\"}).then(r=>r.json());document.getElementById(\"health\").textContent=d.ok?\"سرویس سالم\":\"سرویس نیازمند بررسی\";document.getElementById(\"healthDot\").className=d.ok?\"ok\":\"bad\"}catch{document.getElementById(\"health\").textContent=\"عدم اتصال\";document.getElementById(\"healthDot\").className=\"bad\"}}\nasync function loadMetrics(){try{const d=await api(\"/api/metrics\");const m=d.metrics;document.getElementById(\"stats\").innerHTML=[\n[\"فعال‌سازی موفق\",m.activations],[\"تلاش‌های فعال‌سازی\",m.activationAttempts],[\"مجوزهای فعال\",m.activeLicenses],[\"حساب‌های فعال‌شده\",m.activeStudents],[\"لغو مجوز\",m.licenseRevocations]\n].map(x=>\"<div class='stat'><strong>\"+e(x[1])+\"</strong><span>\"+e(x[0])+\"</span></div>\").join(\"\")}catch{}}\nasync function loadAlerts(){try{const d=await api(\"/api/metrics/alerts\"),card=document.getElementById(\"alertsCard\");if(!d.alerts.length){card.hidden=true;return}card.hidden=false;document.getElementById(\"alerts\").innerHTML=d.alerts.map(a=>\"<div class='alert \"+e(a.severity)+\"'><strong>\"+e(a.code)+\"</strong><span>\"+e(a.message)+\"</span></div>\").join(\"\")}catch{}}\nasync function loadStudents(){\n const d=await api(\"/api/admin/students\");\n const active=d.students.filter(x=>x.status===\"active\");\n const select=document.getElementById(\"studentId\");\n const previous=select.value;\n select.innerHTML='<option value=\"\">انتخاب دانش‌آموز ثبت‌شده</option>'+active.map(x=>'<option value=\"'+e(x.studentId)+'\" data-grade=\"'+e(x.gradeId)+'\">'+e(x.fullName)+' — '+e(x.gradeId)+' — '+e(x.studentId)+'</option>').join(\"\");\n if(active.some(x=>x.studentId===previous))select.value=previous;\n select.onchange=()=>{const opt=select.selectedOptions[0];if(opt?.dataset.grade)document.getElementById(\"grade\").value=opt.dataset.grade};\n const guardianSelect=document.getElementById(\"guardianStudentId\");\n const guardianPrevious=guardianSelect.value;\n guardianSelect.innerHTML='<option value=\"\">انتخاب دانش‌آموز با حساب فعال</option>'+active.map(x=>'<option value=\"'+e(x.studentId)+'\">'+e(x.fullName)+' — '+e(x.gradeId)+' — '+e(x.studentId)+'</option>').join(\"\");\n if(active.some(x=>x.studentId===guardianPrevious))guardianSelect.value=guardianPrevious;\n document.getElementById(\"students\").innerHTML=table([\"نام دانش‌آموز\",\"شناسهٔ حساب\",\"پایه\",\"وضعیت\",\"تاریخ ثبت\"],d.students.map(x=>[x.fullName,x.studentId,x.gradeId,x.status!==\"active\"?\"بایگانی‌شده\":(x.activationStatus===\"active\"?\"فعال\":\"غیرفعال\"),x.createdAt]));\n}\n\nasync function loadGuardianInvitations(){\n const d=await api(\"/api/admin/guardians/invitations\");\n const box=document.getElementById(\"guardianInvitations\");\n const invitations=Array.isArray(d.invitations)?d.invitations:[];\n if(!invitations.length){box.innerHTML=\"<p class='muted'>هنوز دعوت‌نامه‌ای ثبت نشده است.</p>\";return}\n const rows=invitations.map(x=>{\n  const expiry=Date.parse(x.expiresAt||\"\");\n  const expired=Number.isFinite(expiry)&&expiry<=Date.now();\n  const status=x.consumedAt?\"مصرف‌شده\":x.revokedAt?\"لغوشده\":expired?\"منقضی\":\"فعال\";\n  const canRevoke=!x.consumedAt&&!x.revokedAt&&!expired&&Number.isFinite(expiry);\n  return \"<tr><td>\"+e(x.studentName)+\"</td><td>\"+e(x.studentId)+\"</td><td>\"+e(x.createdAt)+\"</td><td>\"+e(x.expiresAt)+\"</td><td>\"+status+\"</td><td>\"+(canRevoke?\"<button class='danger' data-action='revokeGuardianInvitation' data-invitation-id='\"+e(x.invitationId)+\"'>لغو دعوت</button>\":\"—\")+\"</td></tr>\";\n }).join(\"\");\n box.innerHTML=\"<div class='table-wrap'><table><thead><tr><th>دانش‌آموز</th><th>شناسه حساب</th><th>زمان صدور</th><th>پایان اعتبار</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody>\"+rows+\"</tbody></table></div>\";\n}\nasync function revokeGuardianInvitation(button){\n const invitationId=button&&button.dataset.invitationId;\n if(!invitationId){alert(\"شناسه دعوت‌نامه پیدا نشد.\");return}\n if(!confirm(\"این دعوت‌نامه لغو شود؟ پس از لغو قابل استفاده نخواهد بود.\"))return;\n try{\n  await api(\"/api/admin/guardians/invitations/revoke\",{method:\"POST\",body:JSON.stringify({invitationId})});\n  await loadGuardianInvitations();\n  alert(\"دعوت‌نامه لغو شد.\");\n }catch(x){alert(x.message)}\n}\n\nasync function importStudentsFile(){\n try{\n  const input=document.getElementById(\"studentProfilesFile\");\n  const file=input.files&&input.files[0];\n  if(!file)throw Error(\"ابتدا فایل خروجی پروفایل‌های بازی را انتخاب کنید.\");\n  const data=JSON.parse(await file.text());\n  if(data.format!==\"tahouri-student-profiles\"||data.version!==1||!Array.isArray(data.profiles))throw Error(\"ساختار فایل پروفایل‌های طهوری معتبر نیست.\");\n  const result=await api(\"/api/admin/students/import\",{method:\"POST\",body:JSON.stringify({profiles:data.profiles})});\n  input.value=\"\";\n  await loadStudents();\n  alert(\"ورود فهرست انجام شد. پروفایل جدید: \"+result.imported+\"، قبلاً ثبت‌شده: \"+result.alreadyRegistered+\"، مجموع: \"+result.total);\n }catch(x){alert(x.message)}\n}\nasync function loadCodes(){const d=await api(\"/api/admin/codes\");document.getElementById(\"codes\").innerHTML=table([\"کد\",\"شناسه دانش‌آموز\",\"پایه\",\"سال\",\"نوع رزرو\",\"وضعیت\",\"ساخته‌شده\",\"استفاده‌شده\",\"مجوز\"],d.codes.map(x=>[x.codePreview,x.studentId||\"—\",x.gradeId,x.academicYear,x.renewalMode===\"repeat\"?\"تکرار پایه\":\"پایه سال بعد\",x.status,x.createdAt,x.usedAt||\"—\",x.licenseId||\"—\"]))}\nasync function loadLicenses(){\n const d=await api(\"/api/admin/licenses\");\n const licenses=d.licenses||[];\n document.getElementById(\"licenses\").innerHTML=table([\"مجوز\",\"دانش‌آموز\",\"شناسه پروفایل\",\"پایه\",\"سال\",\"از\",\"تا\",\"وضعیت\"],licenses.map(x=>[x.licenseId,x.studentName||\"—\",x.studentId,x.gradeId,x.academicYear,x.validFrom,x.validUntil,x.status]));\n const select=document.getElementById(\"deviceReissueLicense\");\n if(select){\n  const previous=select.value,now=Date.now();\n  const eligible=licenses.filter(x=>x.productId===\"tahouri-edu\"&&x.status===\"active\"&&x.studentStatus===\"active\"&&x.activationStatus===\"active\"&&Date.parse(x.validFrom)<=now&&Date.parse(x.validUntil)>now);\n  select.innerHTML='<option value=\"\">انتخاب مجوز فعال دانش‌آموز</option>'+eligible.map(x=>'<option value=\"'+e(x.licenseId)+'\">'+e(x.studentName||x.studentId)+' — '+e(x.gradeId)+' — '+e(x.licenseId)+'</option>').join(\"\");\n  if(eligible.some(x=>x.licenseId===previous))select.value=previous;\n }\n}\nasync function loadDeviceReissues(){\n const d=await api(\"/api/admin/licenses/device-reissues\");\n const labels={pending:\"در انتظار دستگاه جدید\",proved:\"اثبات دستگاه انجام شد\",completed:\"تکمیل‌شده\",cancelled:\"لغوشده\",expired:\"منقضی\"};\n const rows=(d.requests||[]).map(x=>{\n  const action=x.status===\"proved\"\n   ? \"<button class='primary' data-action='finalizeDeviceReissue' data-request-id='\"+e(x.requestId)+\"'>تأیید و صدور مجوز</button>\"\n   : \"—\";\n  return \"<tr><td>\"+e(x.studentName||x.studentId)+\"</td><td>\"+e(x.studentId)+\"</td><td>\"+e(x.oldLicenseId)+\"</td><td>\"+e(labels[x.status]||x.status)+\"</td><td>\"+e(x.createdAt)+\"</td><td>\"+e(x.expiresAt)+\"</td><td>\"+e(x.proofVerifiedAt||\"—\")+\"</td><td>\"+action+\"</td></tr>\";\n }).join(\"\");\n document.getElementById(\"deviceReissueHistory\").innerHTML=rows\n  ? \"<div class='table-wrap'><table><thead><tr><th>دانش‌آموز</th><th>شناسه</th><th>مجوز قبلی</th><th>وضعیت</th><th>ایجاد</th><th>انقضا</th><th>اثبات دستگاه</th><th>عملیات</th></tr></thead><tbody>\"+rows+\"</tbody></table></div>\"\n  : \"<p class='muted'>درخواستی ثبت نشده است.</p>\";\n}\nasync function finalizeDeviceReissue(button){\n const requestId=button&&button.dataset.requestId;\n if(!requestId){alert(\"شناسه درخواست انتقال پیدا نشد.\");return}\n if(!confirm(\"اثبات دستگاه جدید موفق بوده است. مجوز جایگزین با همان دانش‌آموز، پایه و تاریخ پایان صادر و مجوز قبلی لغو شود؟\"))return;\n button.disabled=true;\n try{\n  const result=await api(\"/api/admin/licenses/device-reissues/finalize\",{method:\"POST\",body:JSON.stringify({requestId})});\n  alert(\"مجوز جایگزین با موفقیت صادر شد. شناسه مجوز جدید: \"+result.replacementLicenseId);\n  await Promise.all([loadDeviceReissues(),loadLicenses()]);\n }catch(x){alert(x.message)}\n finally{button.disabled=false}\n}\nasync function createDeviceReissue(){\n const select=document.getElementById(\"deviceReissueLicense\"),licenseId=select.value;\n if(!licenseId){alert(\"ابتدا مجوز فعال دانش‌آموز را انتخاب کنید.\");return}\n const option=select.selectedOptions[0];\n if(!confirm(\"برای \"+option.textContent+\" درخواست انتقال ۱۰ دقیقه‌ای ساخته شود؟ مجوز فعلی لغو نمی‌شود.\"))return;\n const button=document.getElementById(\"deviceReissueButton\");\n button.disabled=true;\n try{\n  const d=await api(\"/api/admin/licenses/device-reissues\",{method:\"POST\",body:JSON.stringify({oldLicenseId:licenseId})});\n  const box=document.getElementById(\"deviceReissueOutput\");\n  document.getElementById(\"deviceReissueStudent\").textContent=d.request.studentName||d.request.studentId;\n  document.getElementById(\"deviceReissueCode\").textContent=d.request.code;\n  document.getElementById(\"deviceReissueExpiry\").textContent=new Date(d.request.expiresAt).toLocaleString(\"fa-IR\");\n  box.hidden=false;\n  await Promise.all([loadDeviceReissues(),loadLicenses()]);\n }catch(x){alert(x.message)}\n finally{button.disabled=false}\n}\nasync function copyDeviceReissueCode(){\n const code=document.getElementById(\"deviceReissueCode\").textContent;\n try{await navigator.clipboard.writeText(code);alert(\"کد انتقال کپی شد.\");}\n catch{alert(\"کپی خودکار در این مرورگر در دسترس نیست؛ کد را انتخاب و کپی کنید.\")}\n}\nasync function loadPayments(){const d=await api(\"/api/admin/payments\");document.getElementById(\"payments\").innerHTML=table([\"شناسه\",\"درگاه\",\"وضعیت\",\"مبلغ\",\"پایه\",\"سال\",\"مجوز\",\"زمان\"],d.payments.map(x=>[x.paymentId,x.provider,x.status,(x.amount??\"\")+\" \"+(x.currency??\"\"),x.gradeId||\"—\",x.academicYear||\"—\",x.licenseId||\"—\",x.createdAt]))}\nasync function loadAudit(){const d=await api(\"/api/admin/audit\");document.getElementById(\"audit\").innerHTML=table([\"رویداد\",\"عامل\",\"مجوز\",\"زمان\",\"جزئیات\"],d.audit.map(x=>[x.eventType,x.actor,x.licenseId||\"—\",x.createdAt,JSON.stringify(x.metadata||{})]))}\nfunction table(headers,rows){if(!rows.length)return \"<p class='muted'>موردی وجود ندارد.</p>\";return \"<div class='table-wrap'><table><thead><tr>\"+headers.map(h=>\"<th>\"+e(h)+\"</th>\").join(\"\")+\"</tr></thead><tbody>\"+rows.map(r=>\"<tr>\"+r.map(v=>\"<td>\"+e(v)+\"</td>\").join(\"\")+\"</tr>\").join(\"\")+\"</tbody></table></div>\"}\nasync function createBulkCodesFromFile(){\n try{\n  const input=document.getElementById(\"bulkProfilesFile\");\n  const file=input.files&&input.files[0];\n  if(!file)throw Error(\"ابتدا فایل خروجی پروفایل‌های طهوری را انتخاب کنید.\");\n  const data=JSON.parse(await file.text());\n  if(data.format!==\"tahouri-student-profiles\"||data.version!==1||!Array.isArray(data.profiles))throw Error(\"ساختار فایل پروفایل‌های طهوری معتبر نیست.\");\n  if(data.profiles.length<1||data.profiles.length>100)throw Error(\"تعداد پروفایل‌ها باید بین ۱ تا ۱۰۰ باشد.\");\n  const studentIds=data.profiles.map(profile=>String(profile?.studentId||\"\").trim());\n  if(studentIds.some(id=>!id)||new Set(studentIds).size!==studentIds.length)throw Error(\"شناسه‌های فایل خالی یا تکراری هستند.\");\n  if(!confirm(\"برای \"+studentIds.length+\" پروفایل، دقیقاً یک کد با پایه فعلی و برای سال تحصیلی جاری صادر شود؟ کدها فقط همین بار نمایش داده می‌شوند.\"))return;\n  const button=document.getElementById(\"bulkIssueButton\");\n  if(button)button.disabled=true;\n  try{\n   const d=await api(\"/api/admin/codes/bulk\",{method:\"POST\",body:JSON.stringify({studentIds})});\n   const box=document.getElementById(\"bulkNewCodes\");\n   box.textContent=\"سال تحصیلی \"+d.academicYear+\" — تعداد کد: \"+d.count+\"\\\\n\"+d.codes.map(x=>[x.fullName,x.studentId,x.gradeId,x.code].join(\" | \")).join(\"\\\\n\");\n   box.hidden=false;\n   input.value=\"\";\n   await loadCodes();\n   alert(\"صدور گروهی کامل شد. \"+d.count+\" کد ساخته شد؛ کدها را اکنون ذخیره کنید.\");\n  }finally{if(button)button.disabled=false;}\n }catch(x){alert(x.message)}\n}\nasync function createCodes(){try{const count=Number(document.getElementById(\"count\").value);if(!Number.isInteger(count)||count<1||count>100)throw Error(\"تعداد باید بین ۱ تا ۱۰۰ باشد.\");const d=await api(\"/api/admin/codes\",{method:\"POST\",body:JSON.stringify({studentId:document.getElementById(\"studentId\").value,gradeId:document.getElementById(\"grade\").value.trim(),academicYear:document.getElementById(\"year\").value.trim(),renewalMode:document.getElementById(\"renewalMode\").value,count})});const box=document.getElementById(\"newCodes\");box.textContent=d.codes.join(\"\\n\");box.hidden=false;await loadCodes();alert(\"کدها ساخته شدند. کد کامل را همین حالا ذخیره کنید.\")}catch(x){alert(x.message)}}\nasync function revokeCode(){try{const code=document.getElementById(\"revokeCode\").value.trim();if(!code)throw Error(\"کد را وارد کنید.\");if(!confirm(\"این کد لغو شود؟\"))return;await api(\"/api/admin/codes/revoke\",{method:\"POST\",body:JSON.stringify({code})});document.getElementById(\"revokeCode\").value=\"\";await loadCodes();alert(\"کد لغو شد.\")}catch(x){alert(x.message)}}\nasync function revokeLicense(){try{const licenseId=document.getElementById(\"licenseIdAction\").value.trim();if(!licenseId)throw Error(\"License ID را وارد کنید.\");if(!confirm(\"این مجوز لغو شود؟\"))return;await api(\"/api/admin/licenses/revoke\",{method:\"POST\",body:JSON.stringify({licenseId})});await loadLicenses();alert(\"مجوز لغو شد.\")}catch(x){alert(x.message)}}\nasync function extendLicense(){try{const licenseId=document.getElementById(\"licenseIdAction\").value.trim(),v=document.getElementById(\"extendUntil\").value;if(!licenseId||!v)throw Error(\"License ID و تاریخ پایان را وارد کنید.\");await api(\"/api/admin/licenses/extend\",{method:\"POST\",body:JSON.stringify({licenseId,validUntil:new Date(v).toISOString()})});await loadLicenses();alert(\"مجوز تمدید شد.\")}catch(x){alert(x.message)}}\nasync function searchAll(){try{const q=document.getElementById(\"searchQ\").value.trim();if(!q)throw Error(\"عبارت جستجو را وارد کنید.\");const d=await api(\"/api/admin/search?q=\"+encodeURIComponent(q));document.getElementById(\"searchResults\").innerHTML=\"<h3>مجوزها</h3>\"+table([\"مجوز\",\"پروفایل\",\"پایه\",\"سال\",\"وضعیت\"],d.licenses.map(v=>[v.licenseId,v.studentId,v.gradeId,v.academicYear,v.status]))+\"<h3>کدها</h3>\"+table([\"کد\",\"پایه\",\"سال\",\"وضعیت\",\"مجوز\"],d.codes.map(v=>[v.codePreview,v.gradeId,v.academicYear,v.status,v.licenseId||\"—\"]))}catch(x){alert(x.message)}}\nasync function loadAll(){await loadHealth();await Promise.all([loadMetrics(),loadAlerts(),loadStudents(),loadGuardianInvitations(),loadCodes(),loadLicenses(),loadDeviceReissues(),loadPayments(),loadAudit()])}\ndocument.addEventListener(\"click\", event => {\n  const target = event.target.closest(\"[data-action]\");\n  if (!target) return;\n  const action = target.dataset.action;\n  const actions = { login, loadAll, logout, revokeAllSessions, searchAll, loadStudents, loadGuardianInvitations, revokeGuardianInvitation, importStudentsFile, createBulkCodesFromFile, loadCodes, createCodes, revokeCode, loadLicenses, loadDeviceReissues, createDeviceReissue, copyDeviceReissueCode, finalizeDeviceReissue, revokeLicense, loadPayments, loadAudit };\n  if (Object.prototype.hasOwnProperty.call(actions, action)) actions[action](target);\n});\ndocument.addEventListener(\"keydown\", event => {\n  if (event.key === \"Enter\" && event.target.dataset.enterAction === \"searchAll\") searchAll();\n});\n\nloadHealth();checkSession();";
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const requestId = crypto.randomUUID();
    const headers = corsHeaders(request, env);

    try {
      if (url.pathname.startsWith("/api/") && request.method === "OPTIONS") {
        if (!allowedOrigin(request, env)) return new Response(null, { status: 403 });
        return new Response(null, { status: 204, headers: { ...headers,
          "access-control-allow-methods": "GET,POST,OPTIONS",
          "access-control-allow-headers": "Content-Type, Authorization",
          "access-control-max-age": "600" } });
      }
      if (url.pathname === "/api/public-key" && request.method === "GET") {
        const publicKeyPem = String(env.LICENSE_PUBLIC_KEY_PEM || "").trim();
        if (!publicKeyPem) return error("کلید عمومی مجوز تعریف نشده است.", 503, headers);
        return json({ publicKeyPem }, 200, headers);
      }
      if (url.pathname === "/api/health" && request.method === "GET")
        return await health(env, headers, requestId);
      if (url.pathname === "/api/students/device-reissues/challenge" && request.method === "POST") return await studentDeviceReissueChallenge(request, env, headers);
      if (url.pathname === "/api/students/device-reissues/proof" && request.method === "POST") return await studentDeviceReissueProof(request, env, headers);
      if (url.pathname === "/api/students/device-reissues/result" && request.method === "GET") return await studentDeviceReissueResult(request, env, url, headers);
      if (url.pathname === "/api/students/device/register" && request.method === "POST") return await studentDeviceRegister(request, env, headers);
      if (url.pathname === "/api/students/sync/challenge" && request.method === "POST") return await studentSyncChallenge(request, env, headers);
      if (url.pathname === "/api/students/progress/sync" && request.method === "POST") return await studentProgressSync(request, env, headers);
      if (url.pathname === "/api/students/guardian-link-requests/challenge" && request.method === "POST") return await createGuardianLinkProofChallenge(request, env, headers);
      if (url.pathname === "/api/students/guardian-link-requests/pending" && request.method === "POST") return await listStudentGuardianLinkRequests(request, env, headers);
      if (url.pathname === "/api/students/guardian-link-requests/resolve" && request.method === "POST") return await resolveStudentGuardianLinkRequest(request, env, headers);
      if (url.pathname.startsWith("/api/guardians/students/") && url.pathname.endsWith("/report") && request.method === "GET") {
        const studentId = decodeURIComponent(url.pathname.slice("/api/guardians/students/".length, -"/report".length));
        if (!/^[A-Za-z0-9._:-]{1,128}$/.test(studentId)) return error("شناسه دانش‌آموز معتبر نیست.", 400, headers);
        return await guardianStudentReport(request, env, studentId, headers);
      }
      if (url.pathname === "/api/guardians/otp/request" && request.method === "POST")
        return await guardianOtpRequest(request, env, headers);
      if (url.pathname === "/api/guardians/otp/verify" && request.method === "POST")
        return await guardianOtpVerify(request, env, headers);
      if (url.pathname === "/api/guardians/students" && request.method === "GET")
        return await guardianStudentLinks(request, env, headers);
      if (url.pathname === "/api/guardians/link-requests" && request.method === "POST")
        return await createGuardianLinkRequest(request, env, headers);
      if (url.pathname === "/api/guardians/invitations/accept" && request.method === "POST")
        return error("اتصال از طریق دعوت‌نامه غیرفعال است؛ تأیید باید در برنامه دانش‌آموز انجام شود.", 410, headers);
      if (url.pathname === "/api/guardians/session" && request.method === "GET")
        return await guardianSession(request, env, headers);
      if (url.pathname === "/api/guardians/logout" && request.method === "POST")
        return await guardianLogout(request, env, headers);
      if (url.pathname === "/api/students/register")
        return json({ ok: false, code: "enrollment_requires_admin",
          message: "ثبت عمومی پروفایل غیرفعال است؛ ورود پروفایل باید از پنل مدیریت انجام شود." }, 410, headers);
      if (url.pathname === "/api/licenses/activate" && request.method === "POST")
        return await activateLicense(request, env, headers);
      if (url.pathname === "/api/licenses/status" && request.method === "GET")
        return await licenseStatus(request, env, url, headers);
      if (url.pathname.startsWith("/api/admin/") || url.pathname === "/api/metrics" || url.pathname === "/api/metrics/alerts")
        return await adminRoute(request, env, url, headers);
      if (url.pathname.startsWith("/api/"))
        return json({ ok: false, error: "not_implemented",
          message: "این مسیر هنوز برای محیط Cloudflare پیاده‌سازی نشده است.", requestId }, 501, headers);
      if (url.pathname === "/admin" || url.pathname === "/admin/") {
        return new Response(ADMIN_HTML, { headers: {
          "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
        } });
      }
      if (url.pathname === "/admin.css") {
        return new Response(ADMIN_CSS, { headers: { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" } });
      }
      if (url.pathname === "/admin.js") {
        return new Response(ADMIN_JS, { headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" } });
      }
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Tahouri License API Worker", { status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" } });
    } catch (e) {
      const status = Number(e?.status) || 500;
      return json({ ok: false, message: status >= 500 ? "خطای داخلی سرویس." : e.message,
        requestId }, status, { ...headers, "x-request-id": requestId });
    }
  }
};
