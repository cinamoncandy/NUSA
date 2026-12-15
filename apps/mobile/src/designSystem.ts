export type ThemeMode = "light" | "dark";
/** The Intelligence Field language is the only design preset; legacy presets were removed. */
export type DesignPresetName = "field";
export type ButtonTone = "primary" | "danger" | "neutral";

export interface ShadowToken {
  readonly color: string;
  readonly offset: Readonly<{ width: number; height: number }>;
  readonly opacity: number;
  readonly radius: number;
  readonly elevation: number;
}

export interface DesignPreset {
  readonly name: DesignPresetName;
  readonly dark: Readonly<{
    background: string; surface: string; surfaceRaised: string; surfaceSunken: string;
    text: string; textMuted: string; primary: string; primarySoft: string; onPrimary: string;
    navSurface: string; border: string; borderStrong: string; info: string; focus: string;
    neonGlow: string;
  }>;
  readonly light: Readonly<{
    background: string; surface: string; surfaceRaised: string; surfaceSunken: string;
    text: string; textMuted: string; primary: string; primarySoft: string; onPrimary: string;
    navSurface: string; border: string; borderStrong: string; info: string; focus: string;
    neonGlow: string;
  }>;
  readonly typography: Readonly<{
    micro: number; caption: number; body: number; title: number; heading: number; display: number; hero: number;
  }>;
  readonly layout: Readonly<{
    screenPadding: number; sectionGap: number; cardPadding: number; heroRadius: number;
  }>;
  readonly radii: Readonly<{ sm: number; md: number; lg: number; xl: number; full: 9999 }>;
}

export interface Theme {
  readonly mode: ThemeMode;
  readonly preset: DesignPresetName;
  readonly colors: Readonly<{
    background: string; surface: string; surfaceRaised: string; surfaceSunken: string;
    text: string; textMuted: string; primary: string; primarySoft: string; onPrimary: string;
    aiSignalStart: string; aiSignalMid: string; aiSignalEnd: string; aiSignalSoft: string;
    terrain: string; chartUp: string; chartDown: string; navSurface: string;
    border: string; borderStrong: string; success: string; warning: string; danger: string;
    info: string; onDanger: string; focus: string;
    neonPurple: string; neonBlue: string; neonTeal: string; neonGlow: string;
  }>;
  readonly typography: Readonly<{
    fontFamily: string; monoFamily: string; micro: number; caption: number; body: number;
    title: number; heading: number; display: number; hero: number; lineHeight: number;
    weights: Readonly<{ regular: "400"; medium: "500"; semibold: "600"; bold: "700"; }>;
  }>;
  readonly spacing: Readonly<{ zero: 0; xs: 4; sm: 8; md: 12; lg: 16; xl: 24; xxl: 32; huge: 48; }>;
  readonly radii: Readonly<{ sm: number; md: number; lg: number; xl: number; full: 9999 }>;
  readonly shadows: Readonly<{ sm: ShadowToken; md: ShadowToken; focus: ShadowToken; glow: ShadowToken; }>;
  readonly icons: Readonly<{ sm: 16; md: 20; lg: 24; xl: 32 }>;
  readonly interaction: Readonly<{
    touchTarget: 48; controlHeight: 48; borderWidth: 1; focusBorderWidth: 2;
    pressedOpacity: 0.88; disabledOpacity: 0.42;
  }>;
  readonly layout: Readonly<{
    screenPadding: number; sectionGap: number; cardPadding: number; heroRadius: number;
  }>;
}

/** Intelligence Field palette, retuned for calm-v1: subsystems read as quiet greys, healthy is white, amber is attention and red is halt. */
export const fieldPalette = Object.freeze({
  void: "#05080D",
  paper: "#E8F0F2",
  market: "#B8C4CC",
  dim: "#566676",
  governance: "#B8C4CC",
  muted: "#A2ADB8",
  axiom: "#B8C4CC",
  label: "#C9D2D8",
  text: "#E8F1FA",
  heart: "#F4F8FA",
  halt: "#FF5C5C",
  risk: "#FFA94D",
  focus: "#FFC266",
  /** Selection/focus highlight for field visuals (focused subsystem, selected tab). Amber `focus` is kept for warning tones only. */
  accent: "#E8F0F2",
});

const interaction = Object.freeze({
  touchTarget: 48 as const,
  controlHeight: 48 as const,
  borderWidth: 1 as const,
  focusBorderWidth: 2 as const,
  pressedOpacity: 0.88 as const,
  disabledOpacity: 0.42 as const,
});

/** Calm redesign (calm-v1) palette, wave accents since 2026-10-26. Colour carries meaning only: text = normal, order = my PAPER order (pink, as in the Now wave), attention = amber, loss = red/halt. */
export const calmPalette = Object.freeze({
  ground: "#05080D",
  line: "#18212B",
  text: "#E8F0F2",
  muted: "#A2ADB8",
  order: "#FF7AC8",
  attention: "#FFC266",
  loss: "#FF5C5C",
} as const);

/** Wave palette (Now tab wave and the app accent, owner-chosen 2026-10-26): since UI v8 the lattice ice family (keys keep their old names), pink only for my PAPER orders. */
/** Colours of the lattice sphere on 지금 (design E): the lit-white, ice and edge tints. */
export const latticePalette = Object.freeze({
  white: "#F4F8FB",
  edge: "#E8EEF4",
  back: "#C9D4DE",
  ice: "#BFE9FF",
  flash: "#FFFFFF",
  markerFill: "#0B0D10",
  /** Mint: a real fill and healthy status only (colour-meaning rule, owner 2026-12-08: ice = decision, pink = order, mint = fill/healthy, red = loss/halt, amber = attention). */
  fill: "#7CE3B0",
});

/** Dot sphere (구체B, owner 2026-12-12): lime is the market-tick colour, aqua the leading edge of its wave, white the rim and tail. Ice stays the decision colour, pink the order colour and mint (latticePalette.fill) the fill colour. */
export const spherePalette = Object.freeze({
  lime: "#C4F54A",
  aqua: "#78EBEB",
  white: "#F4F4F2",
  dotFront: "#CFE6F5",
  /** Dark glyph and label on the white selected pill of the bottom menu (구체B, doc §8). */
  ink: "#0A0E13",
  /** Faint blue light gathered toward the rim of the sphere body (reference image); an illustration, not a value. */
  bodyGlow: "rgba(143,211,242,0.30)",
  /** Bottom menu bar (구체B mock): a nearly opaque dark bar with one hairline, no blur and no glass edge. */
  navBar: "rgba(14,14,14,0.96)",
  navLine: "#2A2A2A",
} as const);

export const wavePalette = Object.freeze({
  // UI v8 lattice language (owner 2026-11-27: "구체에 따라 모든 디자인을 리뉴얼"): the former blue/cyan/violet light is retuned to the
  // sphere's ice tones; pink stays only for my PAPER orders.
  blue: "#8FD3F2",
  cyan: "#BFE9FF",
  violet: "#D7E6F0",
  pink: calmPalette.order,
  deepBlue: "#6FA9C8",
  lilac: "#C9D4DE",
  glow: "#BFE9FF",
  idle: "#6E7A86",
} as const);

/** Island palette (owner-approved island design 2026-10-28; NUSA means "island"): since UI v8 white to ice blue on near-black (key names kept), soft white/pink/blue summit glow. */
export const islandPalette = Object.freeze({
  // UI v8: retuned to the lattice ice tones (the stopped islands on 선물 read as the same family as the sphere).
  ground: "#05080D",
  violet: "#FFFFFF",
  blue: "#8FD3F2",
  cyan: "#BFE9FF",
  star: "#D7E6F0",
  horizon: "#BFE9FF",
  reflection: "#D7E6F0",
  summitCore: "#FFFFFFE6",
  summitPink: "#F4F8FB55",
  summitBlue: "#BFE9FF66",
} as const);

/**
 * AI island look (owner-chosen 2026-10-29, "AI스럽고 미래지향적이고 세련되게"): a deep navy ground with a faint coordinate grid, frosted
 * glass panels, one ice light (UI v8; was violet-blue-cyan) and a monospaced instrument face for numbers. One motion rule for every transition.
 */
export const aiIslandPalette = Object.freeze({
  // UI v8 lattice language: the same deep ground and faint grid, but the light is the sphere's ice white and pale blue (no violet).
  ground: "#05071A",
  groundGlow: "#0B1520",
  /** UI v10: a soft ice aurora behind the corner sphere and a cool wash from the lower left, so the dark ground has depth. */
  aurora: "rgba(143,211,242,0.16)",
  auroraLow: "rgba(162,173,184,0.07)",
  grid: "rgba(191,233,255,0.16)",
  /** Ambient top glow that follows the system state (mint healthy, amber attention, red halted, grey unknown). */
  glowMint: "rgba(124,227,176,0.16)",
  glowAmber: "rgba(255,194,102,0.16)",
  glowRed: "rgba(255,92,92,0.18)",
  glowNeutral: "rgba(162,173,184,0.08)",
  /** Horizon glow (owner 2026-12-15: the whole UI follows the new sphere reference, so the ground is a deep indigo-black and the glow a faint ice arc); it takes the state colour (grey unknown, mint healthy, amber attention, red halted). */
  horizonNeutral: "rgba(143,211,242,0.12)",
  horizonMint: "rgba(124,227,176,0.10)",
  horizonAmber: "rgba(255,194,102,0.14)",
  /** Scattered cyan specks on the ground (reference image): sparse, tiny, no meaning. */
  speck: "rgba(143,211,242,0.35)",
  horizonRed: "rgba(255,92,92,0.14)",
  glass: "rgba(244,248,251,0.035)",
  glassEdge: "rgba(191,233,255,0.10)",
  /** Glass cards (owner 2026-12-08): the lit top edge and a faint sheen over the upper part of a card. */
  glassTopEdge: "rgba(255,255,255,0.26)",
  glassSheen: "rgba(255,255,255,0.04)",
  /** AI glass (owner 2026-12-08): a gradient edge that is bright where light hits (top left), fades through the middle and picks up a cool ice glow at the far corner. White and ice only. */
  glassEdgeLit: "rgba(255,255,255,0.58)",
  glassEdgeMid: "rgba(191,233,255,0.08)",
  glassEdgeFar: "rgba(191,233,255,0.30)",
  /** The glass body: a diagonal sheen from a light top left to a faint ice tint at the bottom right. */
  /**
   * Liquid glass (owner 2026-12-12): a specular catch at the top RIGHT corner, a soft diagonal light streak and a faint lower rim, all white.
   * Readability fix (2026-12-12): the catch sat at the top left, right behind each panel's label, and pushed small labels to about 2:1.
   * It now lives in the corner that holds no text and is weaker; NUSA_UIUX_RULES R-C3 and tests/mobile-glass-readability.test.js keep it there.
   */
  glassSpecular: "rgba(255,255,255,0.18)",
  glassStreak: "rgba(255,255,255,0.04)",
  glassRimLow: "rgba(255,255,255,0.07)",
  glassBodyLit: "rgba(255,255,255,0.10)",
  glassBodyMid: "rgba(255,255,255,0.015)",
  glassBodyFar: "rgba(143,211,242,0.06)",
  /** Two large soft ice lights behind the cards, so translucent glass has something luminous to pick up. */
  orbMid: "rgba(143,211,242,0.075)",
  orbLow: "rgba(191,233,255,0.06)",
  glassStrong: "rgba(244,248,251,0.06)",
  navGlass: "rgba(5,8,13,0.92)",
  /** Frosted menu bar (owner 2026-12-08): translucent, so the screen content shows through where it scrolls under the bar. */
  navFrost: "rgba(14,22,32,0.62)",
  /** Tint laid over the blurred content inside the glass bar (lighter than navFrost, which sits on top). */
  navBlurTint: "rgba(14,22,32,0.28)",
  navActive: "rgba(191,233,255,0.16)",
  /** The lit edge of the selected tab cell and the top edge of the bar (owner 2026-12-08: menu design upgrade). */
  navEdge: "rgba(191,233,255,0.34)",
  accentStart: "#BFE9FF",
  accentMid: "#8FD3F2",
  accentEnd: "#8FD3F2",
  chipFill: "rgba(191,233,255,0.06)",
  chipEdge: "rgba(191,233,255,0.26)",
  idleFill: "rgba(162,173,184,0.08)",
  idleEdge: "rgba(162,173,184,0.26)",
  label: "#95A2AE",
  traceIdle: "rgba(162,173,184,0.22)",
} as const);

/** The one motion rule: every transition takes the same time on the same curve; panels rise in a short stagger; the status dot breathes. */
export const aiIslandMotion = Object.freeze({
  transitionMs: 420,
  /** cubic-bezier(0.45, 0, 0.2, 1): a soft start and a long, calm settle. */
  curve: [0.45, 0, 0.2, 1] as const,
  riseDistance: 14,
  staggerMs: 80,
  breathMs: 2600,
} as const);

/** Aura palette (Learning tab): near-black ground with the lattice ice light and grain (UI v8) (was green until 2026-10-26). Presentation only. */
export const auraPalette = Object.freeze({
  // UI v8 lattice language: Lab ground and light follow the sphere (ice, not violet).
  ground: "#05080D",
  card: "#0A1017",
  text: "#E8F0F2",
  muted: "#A2ADB8",
  deep: "#0B1520",
  mid: "#27455A",
  bright: "#8FD3F2",
  neon: "#BFE9FF",
  unlit: "#1E2A35",
  loss: "#FF6A5C",
  attention: "#FFC266",
  scrim: "rgba(5,8,13,0.62)",
} as const);

/** calm-v1: the whole app shares the calm palette. Cards blend into the ground (no boxes), white is the normal and primary tone, amber is attention only and red is loss/halt only. Identical in light and dark. */
const fieldSurface = Object.freeze({
  background: calmPalette.ground, surface: calmPalette.ground, surfaceRaised: "#0A1017", surfaceSunken: calmPalette.ground,
  text: calmPalette.text, textMuted: calmPalette.muted, primary: calmPalette.text, primarySoft: "#0A1017", onPrimary: calmPalette.ground,
  navSurface: calmPalette.ground, border: calmPalette.line, borderStrong: "#2A3440", info: calmPalette.muted, focus: calmPalette.text,
  neonGlow: "rgba(232, 240, 242, 0.06)",
});

export const designPresets: Readonly<Record<DesignPresetName, DesignPreset>> = Object.freeze({
  field: Object.freeze({
    name: "field" as const,
    dark: fieldSurface,
    light: fieldSurface,
    typography: Object.freeze({ micro: 10, caption: 12, body: 14, title: 20, heading: 28, display: 36, hero: 44 }),
    layout: Object.freeze({ screenPadding: 20, sectionGap: 18, cardPadding: 16, heroRadius: 6 }),
    radii: Object.freeze({ sm: 6, md: 12, lg: 18, xl: 24, full: 9999 as const }),
  }),
});

const freezeTheme = (theme: Theme): Theme => Object.freeze({
  ...theme,
  colors: Object.freeze({ ...theme.colors }),
  typography: Object.freeze({ ...theme.typography, weights: Object.freeze({ ...theme.typography.weights }) }),
  spacing: Object.freeze({ ...theme.spacing }),
  radii: Object.freeze({ ...theme.radii }),
  shadows: Object.freeze(Object.fromEntries(Object.entries(theme.shadows).map(([key, value]) => [key, Object.freeze({ ...value, offset: Object.freeze({ ...value.offset }) })])) as Theme["shadows"]),
  icons: Object.freeze({ ...theme.icons }),
  interaction: Object.freeze({ ...theme.interaction }),
  layout: Object.freeze({ ...theme.layout }),
});

/** `mode` is accepted for API stability; the field language renders the same in both. */
export function createTheme(_mode: ThemeMode = "dark", presetName: DesignPresetName = "field"): Theme {
  const preset = designPresets[presetName];
  const palette = preset.dark;
  const flat = { color: "#000000", offset: { width: 0, height: 0 }, opacity: 0, radius: 0, elevation: 0 };
  return freezeTheme({
    mode: "dark",
    preset: preset.name,
    colors: {
      background: palette.background,
      surface: palette.surface,
      surfaceRaised: palette.surfaceRaised,
      surfaceSunken: palette.surfaceSunken,
      text: palette.text,
      textMuted: palette.textMuted,
      primary: palette.primary,
      primarySoft: palette.primarySoft,
      onPrimary: palette.onPrimary,
      aiSignalStart: fieldPalette.axiom,
      aiSignalMid: fieldPalette.market,
      // Informational AI tone stays distinct from success green.
      aiSignalEnd: fieldPalette.label,
      aiSignalSoft: "#0B0A14",
      terrain: fieldPalette.label,
      chartUp: calmPalette.text,
      chartDown: calmPalette.loss,
      navSurface: palette.navSurface,
      border: palette.border,
      borderStrong: palette.borderStrong,
      success: calmPalette.text,
      warning: calmPalette.attention,
      danger: calmPalette.loss,
      info: palette.info,
      onDanger: fieldPalette.void,
      focus: palette.focus,
      neonPurple: fieldPalette.axiom,
      neonBlue: fieldPalette.market,
      neonTeal: fieldPalette.paper,
      neonGlow: palette.neonGlow,
    },
    typography: {
      fontFamily: "Noto Sans KR", monoFamily: "Menlo",
      ...preset.typography,
      lineHeight: 1.5,
      weights: { regular: "400", medium: "500", semibold: "600", bold: "700" },
    },
    spacing: { zero: 0, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, huge: 48 },
    radii: preset.radii,
    shadows: {
      sm: flat,
      md: flat,
      focus: { color: palette.focus, offset: { width: 0, height: 0 }, opacity: 0.24, radius: 4, elevation: 0 },
      glow: { color: palette.focus, offset: { width: 0, height: 0 }, opacity: 0.2, radius: 24, elevation: 0 },
    },
    icons: { sm: 16, md: 20, lg: 24, xl: 32 },
    interaction,
    layout: preset.layout,
  });
}

export const themes = Object.freeze({
  light: createTheme("light"),
  dark: createTheme("dark"),
});

export function buttonTokens(theme: Theme, tone: ButtonTone = "primary") {
  return Object.freeze({
    background: tone === "danger" ? theme.colors.danger : tone === "neutral" ? theme.colors.surfaceRaised : theme.colors.primary,
    foreground: tone === "danger" ? theme.colors.onDanger : tone === "neutral" ? theme.colors.text : theme.colors.onPrimary,
    border: tone === "neutral" ? theme.colors.border : "transparent",
    disabledOpacity: theme.interaction.disabledOpacity,
    pressedOpacity: theme.interaction.pressedOpacity,
    borderWidth: theme.interaction.borderWidth,
    radius: theme.radii.md,
    minHeight: theme.interaction.controlHeight,
    horizontalPadding: theme.spacing.lg,
  });
}

export function fieldTokens(theme: Theme) {
  return Object.freeze({
    background: theme.colors.surfaceSunken,
    foreground: theme.colors.text,
    placeholder: theme.colors.textMuted,
    border: theme.colors.border,
    focus: theme.colors.focus,
    borderWidth: theme.interaction.borderWidth,
    focusBorderWidth: theme.interaction.focusBorderWidth,
    radius: theme.radii.md,
    minHeight: theme.interaction.controlHeight,
  });
}

export function cardTokens(theme: Theme) {
  return Object.freeze({ background: theme.colors.surface, border: theme.colors.border, radius: theme.radii.lg, padding: theme.layout.cardPadding, shadow: theme.shadows.sm });
}

export function designSystemSnapshot(theme: Theme): string {
  return JSON.stringify({ preset: theme.preset, mode: theme.mode, colors: theme.colors, typography: theme.typography, layout: theme.layout, spacing: theme.spacing, radii: theme.radii, icons: theme.icons, interaction: theme.interaction });
}

/**
 * Field motion tokens. Every field animation reads its timing from here so a redesign can retune
 * or replace motion in one place. Motion always runs only on a semantic state change.
 */
/**
 * The HOME hero's own accent family. The names say "lime" for history; since 2026-10-26 the colour is the order pink (same as calmPalette.order). Used only for the elements that sit directly with the
 * hero (order count, market chip, the learning tile); the rest of the app keeps the theme colours. Status colours are never this pink.
 * Known exception: a healthy learning tile also takes this accent (homeVitalsModel.vitalUsesHeroAccent); a warning or missing state keeps its status colour.
 */
export const fieldHero = Object.freeze({
  lime: "#FF7AC8",
  limeBorder: "rgba(255, 122, 200, 0.28)",
  limeChipBorder: "rgba(255, 122, 200, 0.5)",
  chipGround: "#08070D",
} as const);


/** Card / control corner radii for presenters that style in a static StyleSheet. Same values as the active theme's radii. */
export const fieldRadii = Object.freeze({ md: 12, lg: 18, xl: 24 } as const);
/**
 * Glass surface (UI v9): the one look of a card or tile on the dark ground: a faint lit fill, a thin ice border and a brighter top edge.
 * Shared so the tiles of every tab, the 기록 tiles and the Lab status card read as one family. No gradient library is needed.
 */
export const glassSurface = Object.freeze({
  fill: "rgba(255,255,255,0.035)",
  border: "rgba(191,233,255,0.16)",
  topEdge: "rgba(255,255,255,0.26)",
  radius: 22,
} as const);

export const fieldMotion = Object.freeze({
  settleMs: 500,
  holoFlowMs: 9000,
  settleStaggerMs: 50,
  coreTurnMs: 400,
  signalMs: 550,
  signalStaggerMs: 60,
  pulseInMs: 150,
  pulseOutMs: 500,
  flareDelayMs: 400,
  flareMs: 500,
  headerGlowMs: 450,
  headerSignalMs: 500,
  tabTransitionMs: 180,
  poseMs: 600,
  orbitStepDeg: 18,
  revealMs: 180,
  revealStaggerMs: 30,
  revealMaxIndex: 6,
});

/**
 * Readability floors shared by every screen (owner rule: UI changes apply to the whole app). Body, value and detail
 * text is never smaller than 12 px; tracked uppercase labels and eyebrows are never smaller than 11 px. Presenters
 * wrap their font sizes in these instead of hard-coding a smaller number.
 */
export const MIN_BODY_FONT = 13;
export const MIN_LABEL_FONT = 12;
export const readableFont = (size: number): number => Math.max(size, MIN_BODY_FONT);
export const labelFont = (size: number): number => Math.max(size, MIN_LABEL_FONT);
export const readableLineHeight = (size: number, lineHeight: number): number => Math.max(lineHeight, Math.round(size * 1.4));
