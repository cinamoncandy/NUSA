# 궤도B (Orbit B) — NUSA design mock-up

Owner-named successor to 구체A (`claude/design-sphere-a`). This is a **mock-up only**: a standalone HTML
page that shows the target look. It is not wired into the app. Presentation only; it grants no LIVE,
credential, production-mutation or AI authority.

- Open `nusa-orbit-b.html` in a browser. Bottom menu = the real app tabs: 지금 · Lab · 실거래 · 선물 · 기록.
- Buttons above the phone switch the four states (실제 상태, 불러오는 중, 오래된 값, 연결 끊김).
- Values are real server values (dated in the page) or "알 수 없음"; example rows are marked "예시".

## Signature

- A dust-particle sphere with four orbit rings, one per stage (시세 · 판단 · 주문 · 체결):
  passed = neon green, blocked = bold white, waiting = dashed.
- Black and white base, one neon-green accent for "passed", an indigo glow at the bottom.
- Bold Korean stage headline "시세. 판단. 주문. 체결.", thin large numbers, mono technical labels.

## References mixed (owner-supplied, 2026-12-12)

Npay Next Media Day (base: black/white, bold type, dot glyphs, inverted pills), Armadin (dust sphere,
vertical step line), Spherism (orbit rings, data labels), Sekke (technical header strip), Airofit (dot
numerals, /// labels, indigo), Sentos (crosshair corners, Manrope + JetBrains Mono), TOP Game and ME3D
(three-word stage headline, contour lines), Lunda (neon accent), PRISM (thin large numbers).

## Rules it follows

`docs/NUSA_UIUX_RULES.md`: no fake values, reason first, contrast >= 4.5:1, no bento grids,
reduced-motion respected.

## Restore / continue

The mock-up evolves on this branch. Each round is recorded in the page's notes ("개선 N회차").
To bring it into the app, open one Draft PR per screen family from main; this branch stays as the
reference.
