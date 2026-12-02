import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { COMMISSIONING_LABEL } from "./orderHistory";
import { useTheme } from "./ThemeProvider";
import { readableFont } from "./designSystem";

/** The label every commissioning order, fill or P&L carries on the phone: a machinery check, not evidence about any strategy. */
export function CommissioningLabel() {
  const { theme } = useTheme();
  return <View accessibilityLabel={COMMISSIONING_LABEL} style={[styles.chip, { borderColor: theme.colors.warning }]} testID="commissioning-label"><Text style={[styles.text, { color: theme.colors.warning }]}>{COMMISSIONING_LABEL}</Text></View>;
}

const styles = StyleSheet.create({ chip: { alignSelf: "flex-start", borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 }, text: { fontSize: readableFont(11), lineHeight: 16, fontWeight: "700" } });
