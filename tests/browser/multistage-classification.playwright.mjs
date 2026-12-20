import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:4173/tests/browser/multistage-classification.html');
  await page.waitForFunction(() => window.__ready || window.__harnessError);
  const harnessError = await page.evaluate(() => window.__harnessError || null);
  assert.equal(harnessError, null, harnessError || 'browser harness failed to initialize');

  // Verify the real screen's back navigation hook, then restart the activity.
  await page.locator('#classificationBackBtn').click();
  assert.equal(await page.evaluate(() => window.__backCount), 1);
  await page.evaluate(() => window.__startActivity());

  // Stage 1: choice interaction and progression.
  assert.match(await page.locator('.classificationStageTitle').innerText(), /مرحله 1 از 3/);
  await page.locator('[data-item-id="journey-fish"]').click();
  await page.locator('.classificationCategoryBtn[data-category-id="vertebrate"]').click();
  await page.locator('[data-item-id="journey-butterfly"]').click();
  await page.locator('.classificationCategoryBtn[data-category-id="invertebrate"]').click();
  await page.locator('[data-item-id="journey-cat"]').click();
  await page.locator('.classificationCategoryBtn[data-category-id="vertebrate"]').click();
  await page.locator('[data-item-id="journey-worm"]').click();
  await page.locator('.classificationCategoryBtn[data-category-id="invertebrate"]').click();
  assert.match(await page.locator('.classificationStageTitle').innerText(), /مرحله 2 از 3/);

  // Stage 2: second choice set.
  await page.locator('[data-item-id="journey-dolphin"]').click();
  await page.locator('.classificationCategoryBtn[data-category-id="mammal"]').click();
  await page.locator('[data-item-id="journey-eagle"]').click();
  await page.locator('.classificationCategoryBtn[data-category-id="bird"]').click();
  await page.locator('[data-item-id="journey-trout"]').click();
  await page.locator('.classificationCategoryBtn[data-category-id="fish"]').click();
  await page.locator('[data-item-id="journey-turtle"]').click();
  await page.locator('.classificationCategoryBtn[data-category-id="reptile"]').click();

  // Stage 3: verify authored instruction, real pointer drag, wrong-answer retry,
  // correct placement, and completion.
  assert.match(await page.locator('.classificationStageTitle').innerText(), /مرحله 3 از 3/);
  assert.equal(await page.locator('.classificationInstruction').innerText(),
    'جانوران را با ماوس یا انگشت بگیر و در دسته مناسب رها کن.');

  const drag = async (itemId, categoryId) => {
    await page.locator('.classificationDragItem[data-item-id="' + itemId + '"]')
      .dragTo(page.locator('.classificationDropZone[data-category-id="' + categoryId + '"]'));
  };
  await drag('journey-frog', 'final-invertebrate');
  await page.waitForTimeout(250);
  assert.match(await page.locator('#classificationMessage').innerText(), /دوباره تلاش کن/);
  assert.equal(await page.locator('.classificationDragItem[data-item-id="journey-frog"]').count(), 1);
  await drag('journey-frog', 'final-vertebrate');
  await page.waitForTimeout(250);
  await drag('journey-spider', 'final-invertebrate');
  await page.waitForTimeout(250);
  await drag('journey-snake', 'final-vertebrate');
  await page.waitForTimeout(250);
  await drag('journey-snail', 'final-invertebrate');
  await page.waitForTimeout(300);

  assert.equal(await page.locator('.classificationFinished').count(), 1, 'activity should reach results');
  assert.match(await page.locator('.classificationFinished').innerText(), /درصد:\s*100%/);
  assert.equal(await page.evaluate(() => window.__finishedResult && window.__finishedResult.completed), true);
  await page.locator('#classificationFinishedBackBtn').click();
  assert.equal(await page.evaluate(() => window.__backCount), 2);
  assert.deepEqual(errors, [], 'browser console must not contain uncaught page errors');
  console.log('PASS: real multi-stage activity browser flow (choice, drag/drop, retry, scoring, completion, back navigation)');
} finally {
  await browser.close();
}
