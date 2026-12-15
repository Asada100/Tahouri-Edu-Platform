import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../engine/ui/profileScreen.js", import.meta.url), "utf8");
const app = { innerHTML: "" };
const loginContainer = {};
let mountCalls = 0;
const context = {
  console: { log() {}, error() {} },
  window: {
    TahouriStudentIdentity: {
      mount(container) {
        mountCalls++;
        assert.equal(container, loginContainer);
      }
    }
  },
  document: {
    getElementById(id) {
      if (id === "app") return app;
      if (id === "studentIdentityLogin") return loginContainer;
      return null;
    }
  },
  ProfileManager: {
    // ProfileManager.get() returns an empty profile object, not null, on first launch.
    get() { return { studentId: null, name: "", grade: null, createdAt: null }; }
  }
};
vm.runInNewContext(source + "\nglobalThis.__ProfileScreen = ProfileScreen;", context);
context.__ProfileScreen.show();
assert.match(app.innerHTML, /studentIdentityLogin/);
assert.equal(mountCalls, 1, "First launch must mount Google sign-in for an empty profile.");
console.log("Empty student profile Google sign-in UI regression: PASS");

const identitySource = readFileSync(new URL("../../engine/core/tahouriStudentIdentity.js", import.meta.url), "utf8");
let googleCallback;
let linkCalls = 0;
const identityElements = {
  "#studentIdentityMessage": { textContent: "" },
  "#googleIdentityButton": {},
  "#studentIdentityFirstProfile": { hidden: true },
  "#studentIdentityName": { value: "" },
  "#studentIdentityGrade": { value: "" },
  "#studentIdentityContinue": { onclick: null }
};
const identityContainer = {
  innerHTML: "",
  querySelector(selector) { return identityElements[selector] || null; }
};
const identityContext = {
  console: { log() {}, warn() {}, error() {} },
  localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
  fetch: async (url, options = {}) => {
    if (String(url).endsWith("/identity/config")) {
      return { ok: true, status: 200, json: async () => ({ googleClientId: "test-client-id" }) };
    }
    return { ok: false, status: 422, json: async () => ({
      code: "profile_details_required", profile: { fullName: "دانش‌آموز آزمایشی" },
      message: "برای ساخت نخستین پروفایل، پایهٔ دانش‌آموز را مشخص کنید."
    }) };
  },
  window: {
    TahouriServiceConfig: { apiBaseUrl: "https://identity.test/api" },
    ProfileManager: { get() { return { studentId: null, name: "", grade: null }; } },
    ProfileScreen: { show() {} },
    TahouriLicenseClient: { linkGoogleIdentity() { linkCalls++; } },
    google: { accounts: { id: {
      initialize(options) { googleCallback = options.callback; },
      renderButton() {}
    } } }
  },
  document: { readyState: "complete" }
};
vm.runInNewContext(identitySource, identityContext);
await identityContext.window.TahouriStudentIdentity.mount(identityContainer);
await googleCallback({ credential: "synthetic-google-token" });
assert.equal(identityElements["#studentIdentityFirstProfile"].hidden, false,
  "An empty ProfileManager object must show first-profile details after the first Google sign-in.");
assert.match(identityElements["#studentIdentityMessage"].textContent, /نخستین ورود/);
assert.equal(linkCalls, 0, "An empty profile must not enter the licensed-profile linking flow.");
console.log("Empty ProfileManager Google first-login flow: PASS");

