# External skills review: wshobson/agents (Claude side)

Status: review only. Nothing was installed, copied or executed. Reviewed commit `ec7a90c` (2026-12-14), MIT license, shallow clone read only.

## Result

Install nothing from this catalog for Claude now. Two skills are worth a bounded trial only if the Chief approves; both are plain Markdown.

## What was checked

- Catalog: 94 plugins (92 local, 2 external), 199 agents, 186 skills, 103 commands.
- Stack facts from this repository: React Native 0.86 with Skia and no Expo, Reanimated, NativeWind, Tailwind, Next.js or Remotion; SQLite through `node:sqlite` (not Postgres); a pnpm workspace (not Nx, Turborepo or Bazel); server in TypeScript; development checks already by `scripts/validate-*.js`, `/code-review`, `/simplify` and `/security-review`.
- Security and cost per candidate plugin: hooks, MCP configuration, scripts, declared tool access, network or install commands, and model alias.

## Findings by need

| Need | Candidate | Verdict | Reason |
|---|---|---|---|
| UI/UX design system | `ui-design/design-system-patterns` | Trial candidate | Platform neutral tokens and theming; Markdown only (4 KB body, 64 KB folder with references). `apps/mobile/src/ThemeProvider.tsx` already exists, so overlap must be checked first. |
| UI/UX states and feedback | `ui-design/interaction-design` | Trial candidate | Loading, error, empty and feedback patterns (7.5 KB body, 56 KB folder). Partly web and Framer oriented; use only the state and feedback sections. |
| Mobile UI | `ui-design/react-native-design`, `frontend-mobile-development/react-native-architecture` | Reject | Written for Reanimated and Expo, which this app does not use. |
| Web accessibility | `accessibility-compliance/wcag-audit-patterns` | Reject | Website oriented; no mobile screen reader coverage that applies to this app. |
| Motion graphics | `motion-design/shot-sheet-qc` | Reject | Render QC for Remotion or MP4 pipelines; our motion work is in-app Skia, not video. |
| Architecture | `c4-architecture` (4 agents) | Reject | Duplicates AIPOS ADRs, work orders and `validate-architecture`. |
| Database | `database-design`, `developer-essentials/sql-optimization-patterns` | Reject | Postgres oriented; the real SQLite defects this month were found by measurement (profiler, diagnose), not by missing guidance. |
| Observability | `observability-monitoring` | Reject | Prometheus, Grafana and OpenTelemetry; the runtime has its own `/health` and event loop monitor. |
| Security | `security-scanning`, `backend-api-security`, `comprehensive-review/security-auditor` | Reject | Scanner installs and network use, or duplicates the built-in `/security-review` and repository validators. |
| Code review and tests | `developer-essentials/code-review-excellence`, `comprehensive-review`, `unit-testing`, `tdd-workflows`, `e2e-testing-patterns` | Reject | Duplicates `/code-review`, `/simplify` and the repository test rules; e2e patterns target Playwright web apps. |
| Monorepo tools | `nx-workspace-patterns`, `turborepo-caching`, `bazel-build-optimization`, `monorepo-management` | Reject | Not our build system. They sit in `developer-essentials`, which Codex already installed, so Codex loads their descriptions every session. |

## Security, permission, dependency, cost

- The candidate skills contain no hooks, MCP configuration or scripts. Plugins that do ship scripts or hooks: `backend-development`, `dgx-spark-ops`, `kubernetes-operations`, `llm-application-dev`, `plugin-eval` (35 files), `pptx-deck-creation`, `protect-mcp`, `review-agent-governance`. None should be installed.
- Most agents declare no tool list, so they inherit every tool of the session. 54 declare `model: opus` and 70 `sonnet`. Do not install agents; use skills only.
- Two catalog entries point to other repositories (`pensyve`, `deja-vu`). Do not install them.
- The README advertises a paid separate product. Not relevant to selection.
- Cost of a skill is the description loaded into each session plus the body when invoked. A broad install multiplies that cost for no measured gain.

## If a trial is approved

1. Copy only the two skill folders (not the plugin) at pinned commit `ec7a90c`, through a reviewed pull request with a work order.
2. Check overlap with the existing mobile theme first and stop if it duplicates it.
3. Success is measured on real backlog items (for example the loading, error and no-data states on the mobile screens): defects found or fixed and time to finish, compared with similar earlier items. The number of installed skills is not a result.
4. Remove them if no defect or time saving is shown after the trial items.

## What is actually missing

Not skills. The gaps seen this month were device rendering verification of mobile screens (needs a phone and owner time), independent verification (needs a non-author), and host measurement after owner releases. No external skill covers those.
