# NUSA UI/UX rules

> 현재 디자인 시스템: [구체B (v12)](NUSA_MOBILE_UIUX_V12_SPHERE_B.md) — 색, 글자, 간격, 구체 반응, 화면 구성의 기준.


The one rulebook for every NUSA screen (mobile, desktop, web). It sits above the visual style of the day: a
new look may change colours or shapes, but it must still pass these rules. Presentation only; it grants no
LIVE, credential, production-mutation or AI authority.

Each rule has an ID. **[T]** means a test enforces it; **[R]** means reviewers check it on every UI PR.
Motion ideas come from the owner (2026-12-12); this book only sets the limits motion must respect.

## 1. Truth first (data honesty)

| ID | Rule | Check |
| --- | --- | --- |
| R-D1 | A value is shown only if the server sent it and it validated. Unknown reads **"알 수 없음"**, never `0`, `—` alone or a guess. | [T] screen-model tests |
| R-D2 | Profit, loss, risk, fees and research numbers come from the official contracts. The app never recomputes them. | [R] |
| R-D3 | Example or synthetic data is labelled **"예시"** on the value itself, not only in a caption. | [R] |
| R-D4 | Every live number carries its freshness: a server stamp ("N초 전"), and stale data dims and loses its values. | [T] `dataStampModel`, stale tests |
| R-D5 | Decoration (glows, particles, shapes) never looks like a value. If a visual encodes data, the screen says what it encodes and the scale (e.g. "로그 눈금"). | [R] |

## 2. Information hierarchy

| ID | Rule | Check |
| --- | --- | --- |
| R-H1 | Each screen answers one question first, in the largest type: 지금 = "is it working, where is it stuck"; 성과 = net result; 기록 = what happened. | [R] |
| R-H2 | When something is blocked or broken, the reason comes before everything else and names the stage (시세 → 판단 → 주문 → 체결). | [T] first-broken-stage tests |
| R-H3 | One idea per line, plain Korean, no internal codes on the face of a screen (codes may sit in a detail view). | [R] |
| R-H4 | Layout is a single column of sections divided by space and hairlines. No bento/mosaic grids (owner 2026-12-12). | [R] |

## 3. Colour and contrast

| ID | Rule | Check |
| --- | --- | --- |
| R-C1 | Text contrast ≥ 4.5:1 against the lightest background it can land on (including glass highlights); primary text ≥ 12:1, secondary ≥ 6:1 on the ground. | [T] `mobile-cold-future-palette`, `mobile-glass-readability` |
| R-C2 | Colours live only in `designSystem.ts` tokens. No raw colours in components. | [T] `lint:mobile` |
| R-C3 | Glass light (specular, streak) never sits behind text. The specular catch stays in the top-right corner, soft (alpha ≤ 0.2). | [T] `mobile-glass-readability` |
| R-C4 | Gain/loss is never colour-only: always a sign (+/−) or a word. Zero is neutral text colour. | [T] `mobile-pnl-zero-neutral` |
| R-C5 | One accent at a time: amber means "blocked/attention", red means "loss/halt". Neither is used for decoration. | [R] |

## 4. Type

| ID | Rule | Check |
| --- | --- | --- |
| R-T1 | Numbers use the mono face with tabular figures; words use the system face. | [R] |
| R-T2 | Minimum body size 13 (`readableFont`). Text scales with the OS setting; containers grow instead of clipping. | [T] `readableFont` usage; [R] large-font screenshots |
| R-T3 | Big headline numbers shrink to fit (`adjustsFontSizeToFit`) rather than wrap or truncate. | [R] |

## 5. Motion limits (ideas: owner)

| ID | Rule | Check |
| --- | --- | --- |
| R-M1 | Motion reacts to a real change (a new heartbeat, market event, decision, order, fill). No always-on motion that implies activity when there is none. | [R] |
| R-M2 | Under reduce-motion (or before the OS answers) nothing moves; the end state is shown at once. | [T] per-component `reducedMotion !== false` tests |
| R-M3 | No looping animations on data surfaces (`Animated.loop`), state changes settle within ~300 ms. | [T] heartbeat/stage tests |
| R-M4 | The sphere: colour change only — no glow, size change, ripple or slide (owner 2026-12-03); fills have no sphere effect (owner 2026-12-08). | [T] sphere tests |

## 6. Accessibility and touch

| ID | Rule | Check |
| --- | --- | --- |
| R-A1 | Every pressable has a role and a **Korean** accessibility name; expanded/selected state is exposed. | [T] `mobile-a11y-korean-labels`; [R] |
| R-A2 | Touch targets ≥ 44 × 44 pt (hitSlop counts). | [R] |
| R-A3 | Decorative canvases are hidden from screen readers; the same information exists as text. | [R] |

## 7. States

| ID | Rule | Check |
| --- | --- | --- |
| R-S1 | Every screen designs four states: loading, empty, error, stale. Empty says why ("아직 체결이 없어요"), not just blank. | [R] |
| R-S2 | A connection or auth problem replaces numbers with one notice, not four "알 수 없음" tiles. | [T] portfolio notice tests |

## 8. Process

1. Mock-up first (scratchpad artifact), owner picks. Then one PR per screen family; the whole app follows
   (see `UI_ARCHITECTURE.md`, owner rule 2026-10-01).
2. A UI PR states which rules it touches and attaches before/after evidence. A rule exception needs the
   owner's word and a note in this file.
3. Restore point: the released design is kept as branch `claude/design-sphere-a` ("구체A").
