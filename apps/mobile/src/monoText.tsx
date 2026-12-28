import React from "react";
import { Text, type TextProps } from "react-native";
import { fieldFonts } from "./fieldFonts";
import { hasHangul, plainText } from "./monoTextModel";

/** Mono for codes, times and numbers; a text with Korean in it uses the normal font without extra letter spacing. */
export function MonoText({ medium = false, style, ...props }: TextProps & { readonly medium?: boolean }) {
  const korean = hasHangul(plainText(props.children));
  return <Text {...props} style={[korean ? null : medium ? fieldFonts.monoMedium : fieldFonts.mono, style, korean ? NO_SPACING : null]} />;
}
const NO_SPACING = { letterSpacing: 0 } as const;
