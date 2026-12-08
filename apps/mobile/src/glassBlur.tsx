import React from "react";
import { Platform, StyleSheet } from "react-native";
import { BlurView } from "@react-native-community/blur";
import { aiIslandPalette } from "./designSystem";

/** Blur strength in px (Android allows at most 25). Frosted but the content behind stays recognisable. */
export const GLASS_BLUR_RADIUS = 16;

/**
 * Real glass (owner 2026-12-08, option B): blurs whatever is drawn behind it. It only sits behind the menu bar's own translucent tint
 * (aiIslandPalette.navFrost), so if the native blur is unavailable the bar still reads as frosted glass. Presentation only.
 */
export function GlassBlur() {
  const props = Platform.OS === "android"
    ? { blurType: "dark" as const, blurRadius: GLASS_BLUR_RADIUS, overlayColor: aiIslandPalette.navBlurTint }
    : { blurType: "dark" as const, blurAmount: GLASS_BLUR_RADIUS };
  return <BlurView style={StyleSheet.absoluteFill} pointerEvents="none" {...props} />;
}
