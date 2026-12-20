# Tahouri Educational Core Workstream

## Purpose
Continue the existing educational platform core on the real application codebase. This workstream is independent of the PR141 licensing/Guardian/OAuth work. It must not add unrelated product features or redesign the architecture.

## Repository baseline
- Repository: `Asada100/Tahouri-Edu-Platform`
- Target integration branch: `master`
- Work branch: `work/educational-core-workstream-20261219`
- Starting master commit: `57076c38c66e011827eff87962333aa340257cd7`
- Baseline is the real platform source, not the PR141 isolated preview branch.
- This checkpoint is documentation only; no application runtime files have been changed.

## User's working rules
1. Keep the existing architecture; do not reorganize folders or replace working systems without evidence.
2. Do not invent new engines when an existing engine/type/mode can do the job.
3. One change = one measurable goal, focused regression test, then one commit.
4. Inspect Git state and current code before every edit. Never overwrite unknown local changes.
5. Prefer complete file replacements over instructions to paste large patches.
6. Do not roll back or restore prior work unless explicitly requested.
7. Do not change `master`, Production Pages, Production Worker, Production D1, real student data, or secrets.
8. Work on this branch, create new commits, and propose changes against `master` through a Draft PR. Do not merge without explicit user permission.
9. Maximum five PowerShell commands in any one user-requested sequence. Avoid asking the user to repeat checks already available in Git.
10. Keep responses concise in Persian: current goal, exact action, test, pass/fail, next step.
11. Do not make progress dependent on Google OAuth, Guardian, phone/PC pairing, or physical acceptance unless the educational task genuinely requires it.

## Confirmed repository observations at baseline
- `data/grades.json` contains grades 1–6.
- `data/subjects.json` contains Math, Science, and Persian for grades 1–6.
- `data/chapters.json` currently contains:
  - Grade 6 Persian: 6 chapters.
  - Grade 6 Math: 7 chapters.
  - Grade 6 Science: 14 chapters.
  - Grades 1–5 have 7 Math chapters, 7 Persian chapters, and 14 Science chapters each.
- `data/activities.json` currently has 38 indexed activities.
- Activity inventory by type: 10 quiz, 4 classification, 1 matching, 15 puzzle, 6 dictation, 1 wordPuzzle, 1 composite.
- The active application uses the existing runtime chain:
  `App.startActivity() → ActivityManager.load() → EngineManager → engine → activityReady`.
- Existing engine roadmap: `Tahouri_Engine_Roadmap.txt` (version 1.2). Its core rule is to check content, then existing Type/Mode, then extend an existing engine; create a new engine only if a real limitation is demonstrated.
- That roadmap explicitly marks `multiStageClassification` as very high priority and says it must be completed and tested.
- The master branch already contains:
  - `engine/activity/classificationEngine.js`
  - `engine/activity/classificationTypes/multiStageClassification.js`
  - `engine/question/classificationProvider.js`
  - `engine/ui/classificationScreen.js`
  - `tests/multistage-classification-engine.test.js`
  - A real content sample at `content/grades/grade6/science/chapter1/multiStageAnimalJourney/activity.json`.
- The multi-stage engine test currently covers stage transitions, choice/dragDrop stage modes, retry/no-retry, session restore, scoring, final result emission, and invalid category references. This is evidence that the underlying engine path is partly implemented; do not rewrite it merely because the roadmap still lists it as a priority.
- The real activity sample contains three stages (two choice stages and one dragDrop stage), but its complete user-facing runtime acceptance on the real platform has not yet been established in this review.

## First educational-core work item
**Audit and verify the existing Grade 6 Science activity “سفر در دنیای جانوران” end-to-end, then fix only a proven defect.**

Scope:
1. Trace the indexed activity entry and its `activity.json` through the real activity loader and Classification UI.
2. Verify all three stages render with the correct stage-specific title, instruction, categories, and interaction mode.
3. Verify choice interactions, drag/drop on mouse and touch, retry behavior, stage transition, progress/score calculation, final result, and back navigation.
4. Verify the activity is registered in the correct grade/subject/chapter and appears only where intended.
5. Run the existing multi-stage classification regression test and any directly relevant activity/runtime tests.
6. If all checks pass, record the result and select the next unfinished educational-core item from the roadmap. Do not manufacture a code change just to create a commit.
7. If a defect is found, make the smallest compatible correction, add a focused regression test, run the tests, and commit it separately.

Explicitly out of scope:
- New engines or unrelated activity types.
- New Guardian, OAuth, licensing, activation, payment, or sync features.
- Changes to Jigsaw (stable; do not touch without direct request).
- Curriculum changes based on guesses. Validate against authoritative curriculum data before changing chapter counts or lesson content.
- Any Production or real-student data changes.

## Work protocol and continuity
At the beginning of each new conversation:
1. Read this document first.
2. Read the current branch and latest commit; compare against current `master` without discarding work.
3. Read the current engine roadmap and inspect relevant implementation/tests before deciding the next task.
4. Update this document with the completed goal, commit SHA, tests and results, remaining risks, and the next single task.
5. Keep this file as the persistent handoff; do not rely on chat memory alone.

## Current status
- Workstream branch created from master.
- Persistent plan checkpoint is being committed as the first change.
- No educational runtime code has been modified yet.
- First task: end-to-end acceptance of the existing multi-stage classification activity.


## Progress update — 2026-12-20

### First activity audit: focused UI defect identified and corrected
- Activity registry entry verified: `multiStageAnimalJourney` is indexed under Grade 6 / Science / Chapter 1 with the Classification engine.
- Real activity content verified: three stages, each with its own title, instruction, categories, and mode (choice, choice, dragDrop).
- UI defect: `classificationScreen.js` replaced the authored instruction for every drag/drop stage with generic text. The screen now prefers the stage-provided `state.instruction` and uses generic wording only as a fallback.
- Added a UI regression to `tests/multistage-classification-engine.test.js` that loads the real activity JSON and checks each stage's title, instruction, categories, and drag/drop mode.
- Added the multi-stage regression script to the required PR workflow so the check runs on PR updates.
- Existing engine regression coverage remains in place for stage transitions, retry/no-retry, session restore, scoring, final result emission, and invalid category references.
- Automated execution result: PASS on commit `0b4fa24568369556164d92145ed15f5232954280`; both `Required PR Gate` and `Multi-stage Classification Engine Checks` completed successfully, including the new UI regression.
- Manual mouse/touch interaction and back-navigation acceptance: pending browser verification in the isolated Cloudflare Pages preview; no local server is required.
- Browser-level regression harness added under `tests/browser/` using Playwright against the real activity JSON and existing Classification engine/screen. It covers both choice stages, final drag/drop stage, wrong-answer retry, authored instruction, result rendering, and return navigation. CI execution pending.
- No changes to the engine architecture, Jigsaw, Production, Worker, D1, or student data.

- Created a dedicated Cloudflare Pages project `tahouri-educational-core-preview` for this workstream branch only. Preview deployment is enabled only for `work/educational-core-workstream-20261219`; production deployments are disabled. No Production Pages, Worker, D1, or student data were changed.
- First online preview deployment completed successfully: `https://work-educational-core-workst.tahouri-educational-core-preview.pages.dev` (Cloudflare deployment `93b2cba8`, commit `2364a53f001336066c803f2c9f98c4e49e977644`; initialize, clone, build, and deploy stages all succeeded).
- PR160 remains open and Draft; it has not been merged.

### Next task
Verify the first Cloudflare Pages preview deployment reaches success, then perform browser-level acceptance of the activity's choice/drag-drop pointer interactions, retry behavior, result rendering, and return navigation in that online preview.
