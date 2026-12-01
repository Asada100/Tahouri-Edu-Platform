import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ headless: true });
const pageErrors = [];

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.setContent('<main id="app"></main>');
  await page.addScriptTag({ path: "../../engine/ui/guardianScreen.js" });

  await page.evaluate(() => {
    let students = [{
      studentId: "synthetic-guardian-student-01",
      fullName: '<img src=x onerror="window.__guardianXss=true">',
      gradeId: "grade6"
    }];
    window.__guardianXss = false;
    window.TahouriGuardianClient = {
      requestOtp: async (fullName, mobile) => {
        if (fullName !== "والد آزمایشی" || mobile !== "09120000000") {
          throw new Error("اطلاعات ورودی آزمایش نادرست است.");
        }
        return { ok: true, challengeId: "synthetic-challenge-01", expiresInSeconds: 120 };
      },
      verifyOtp: async (challengeId, code) => {
        if (challengeId !== "synthetic-challenge-01" || code !== "123456") {
          throw new Error("کد آزمایشی نادرست است.");
        }
        return { ok: true, authenticated: true };
      },
      getSession: async () => ({ ok: true, authenticated: true, guardian: { fullName: "والد آزمایشی" } }),
      getStudents: async () => students,
      acceptInvitation: async token => {
        if (token !== "a".repeat(64)) throw new Error("کد دعوت آزمایشی نادرست است.");
        students = [...students, {
          studentId: "synthetic-guardian-student-02",
          fullName: "دانش‌آموز آزمایشی دوم",
          gradeId: "grade4"
        }];
        return { ok: true };
      },
      logout: async () => { throw new Error("شبکه قطع شد"); }
    };
    window.GuardianScreen.show();
  });

  await page.locator("#guardianName").fill("والد آزمایشی");
  await page.locator("#guardianMobile").fill("09120000000");
  await page.locator("#guardianRequestOtp").click();
  await page.locator("#guardianVerifyArea:not([hidden])").waitFor();
  await page.locator("#guardianOtp").fill("123456");
  await page.locator("#guardianVerifyOtp").click();
  await page.locator("#guardianAccount:not([hidden])").waitFor();

  assert.equal(await page.locator("#guardianWelcome").innerText(), "خوش آمدید، والد آزمایشی");
  assert.equal(await page.locator("#guardianStudents").locator("img").count(), 0,
    "Untrusted student names must be rendered as text, not executable HTML.");
  assert.match(await page.locator("#guardianStudents").innerText(), /<img src=x/);
  assert.equal(await page.evaluate(() => window.__guardianXss), false);

  await page.locator("#guardianInvitation").fill("a".repeat(64));
  await page.locator("#guardianAcceptInvitation").click();
  await page.getByText("دانش‌آموز آزمایشی دوم").waitFor();
  assert.equal(await page.locator("#guardianStudents li").count(), 2);

  await page.locator("#guardianLogout").click();
  await page.locator("#guardianLogin:not([hidden])").waitFor();
  assert.equal(await page.locator("#guardianAccount").isVisible(), false);
  assert.match(await page.locator("#guardianStatus").innerText(), /لغو نشست در سرور تأیید نشد/);
  assert.deepEqual(pageErrors, [], "Guardian portal must not raise browser runtime errors.");

  console.log("PASS: guardian portal browser flow, invitation refresh, logout, and text-only rendering.");
} finally {
  await browser.close();
}
