import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.setContent('<section id="guardianLinkApproval" hidden></section>');
  await page.addScriptTag({ path: "../../engine/ui/guardianLinkApproval.js" });
  await page.evaluate(() => {
    window.TahouriServiceConfig = { enabled: true };
    window.ProfileManager = { get: () => ({ studentId: "student-01" }) };
    window.__decision = null;
    window.TahouriStudentProgressSync = {
      getGuardianLinkRequests: async () => ({ requests: [
        { requestId: "request-01", guardianName: '<img src=x onerror="window.__xss=true">', createdAt: "2026-12-05T10:30:00.000Z" }
      ] }),
      resolveGuardianLinkRequest: async (id, decision) => {
        if (id !== "request-01") throw new Error("شناسه درخواست نامعتبر است.");
        window.__decision = decision;
        return { ok: true };
      }
    };
    window.__xss = false;
  });
  await page.evaluate(() => window.TahouriGuardianLinkApproval.renderHome());
  assert.equal(await page.locator("#guardianLinkApproval").isVisible(), true);
  assert.equal(await page.locator("#guardianLinkApproval img").count(), 0);
  assert.match(await page.locator("#guardianLinkApproval").innerText(), /<img src=x/);
  assert.match(await page.locator("#guardianLinkApproval").innerText(), /زمان درخواست:/,
    "Student must see when the guardian request was created.");
  await page.getByRole("button", { name: "تأیید اتصال" }).click();
  assert.equal(await page.evaluate(() => window.__decision), "approve");
  assert.equal(await page.locator("#guardianLinkApproval").isVisible(), false);
  console.log("PASS: in-app student approval UI, signed decision bridge, and text-only rendering.");
} finally {
  await browser.close();
}
