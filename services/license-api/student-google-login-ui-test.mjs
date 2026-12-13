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
