# Handoff — study schedule PR main synchronization (2026-12-04)

- Work order: `WO-UI-20261125-UIUX-P3-STUDY-SCHEDULE`.
- PR: #3297, remains OPEN/Draft.
- Previous PR head: `7a18b5b439f9abe022339111d84283166d6d5917`.
- `#3291` is merged. Current main at synchronization: `2b6a304b9186d29c53c001510019c7eac4e756ff`.
- Local synchronization merge commit: `16788b86ba2401eb3f3464a2ff8a1d7770586c2f`.
- Manual conflict resolution kept main's newer Alpha Lab and collect-only UI, then forwarded the heartbeat `studySchedule` through both `App.tsx` render sites and `LearningView` to `StudyTimeline`. A regression assertion was widened to tolerate the additional main props while still checking that the schedule is extracted before `monitorProps` is spread.
- The PR delta against current main remains limited to its study-schedule work (11 files); no host, release, study-rule, threshold, or authority changes.

## Validation

- `pnpm install --frozen-lockfile` — PASS (`ws 8.23.0`).
- `pnpm run preflight` — PASS.
- `pnpm run build` — PASS.
- `node --test tests/study-schedule.test.js tests/mobile-learning-*.test.js tests/cloud-runtime-*.test.js tests/cloud-operations-foundation.test.js tests/learning-loop-contract.test.js` — 190/190 PASS.
- AIPOS provenance, drift, cross-AI conformance and repository architecture truth validators — PASS.
- Scoped `git diff --cached --check origin/main` — PASS. A broad check also surfaced one trailing blank line in a file brought in from main, outside the PR delta; it was not changed here.
- Exact-head GitHub CI for the post-sync final PR head is pending until the branch push.

## Limits

No phone rendering, host behavior, deployment, protected research data, or market-data request was tested. The connected GitHub author is also the PR author, so this is not an independent review; keep the PR Draft and do not treat this handoff as approval.
