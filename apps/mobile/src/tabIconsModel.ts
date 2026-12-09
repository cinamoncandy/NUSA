import type { PrimaryDestination } from "./navigationContract";
import { islandPalette } from "./designSystem";

/**
 * Tab icons in the lattice language (UI v8, owner 2026-11-27 "아이콘과 메뉴 디자인도 바꿔"): 1.6 px round line icons on a 24 grid,
 * each drawn on the outline of the sphere. The selected tab draws in the ice gradient; the others in the muted colour. Presentation only.
 */
export const TAB_ICON_PATHS: Readonly<Record<PrimaryDestination, readonly (readonly [string, number])[]>> = Object.freeze({
  // Owner 2026-12-08 ("아이콘을 새로 만들어 세련되게"): a new set. No sphere outline behind the glyphs; each icon is its own shape, drawn with a bright
  // main stroke and fainter secondary strokes, and the first path is the closed shape that takes the soft fill when selected.
  // 지금: the lattice sphere (outline, equator, meridian) with one lit decision node.
  Home: [["M4 12A8 8 0 1 0 20 12A8 8 0 1 0 4 12", 1], ["M4.4 10.2C6 11.6 8.8 12.4 12 12.4s6-.8 7.6-2.2", 0.5], ["M12 4C10 6 9 8.8 9 12s1 6 3 8", 0.5], ["M16.2 6.2a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3", 1]],
  // Lab: a flask with a liquid line and two bubbles (research).
  Paper: [["M9.5 4h5M10.5 4v5.4L5.7 17.4A2 2 0 0 0 7.4 20.4h9.2a2 2 0 0 0 1.7-3L13.5 9.4V4", 1], ["M7.6 15.2h8.8", 0.5], ["M10.6 12.6a.9.9 0 1 0 0 1.8a.9.9 0 1 0 0-1.8", 1], ["M13.8 17.1a.7.7 0 1 0 0 1.4a.7.7 0 1 0 0-1.4", 0.6]],
  // 실거래: a padlock with a keyhole (LIVE stays locked).
  Live: [["M6.5 10.5h11a1.5 1.5 0 0 1 1.5 1.5v6.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5V12a1.5 1.5 0 0 1 1.5-1.5z", 1], ["M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5", 1], ["M12 14a1.1 1.1 0 1 0 0 2.2a1.1 1.1 0 1 0 0-2.2", 1], ["M12 16.2v1.6", 0.6]],
  // 선물: two-way arrows (a long one and a fainter return).
  Futures: [["M5 8.5h14", 1], ["M16 5.5l3 3-3 3", 1], ["M19 15.5H5", 0.65], ["M8 12.5l-3 3 3 3", 0.65]],
  // 기록: lines of a log, each led by a node.
  More: [["M10 6.5h10", 1], ["M10 12h10", 0.7], ["M10 17.5h6.5", 0.45], ["M5.2 5.6a.9.9 0 1 0 0 1.8a.9.9 0 1 0 0-1.8", 1], ["M5.2 11.1a.9.9 0 1 0 0 1.8a.9.9 0 1 0 0-1.8", 0.7], ["M5.2 16.6a.9.9 0 1 0 0 1.8a.9.9 0 1 0 0-1.8", 0.45]],
});

export const TAB_ICON_ACTIVE = [islandPalette.violet, islandPalette.cyan] as const;

