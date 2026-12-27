import React from "react";
import { Text, View } from "react-native";
import { ScreenFrame, ScreenTitle, Surface } from "./screenFrame";
import { useTheme } from "./ThemeProvider";
import { visualSystem } from "./visualSystem";
import { readableFont } from "./designSystem";

export interface StrategyPresentation {
  readonly champion: string | null;
  readonly challenger: string | null;
  readonly evidenceStatus: "AVAILABLE" | "UNAVAILABLE";
}

export function StrategiesView({ presentation }: Readonly<{ presentation: StrategyPresentation }>) {
  const { theme } = useTheme();
  const ui = visualSystem(theme);
  return <ScreenFrame testID="strategies-view">
    <ScreenTitle title="전략" detail="검증 절차가 확인한 전략 상태만 표시합니다." />
    <Surface testID="strategy-champion">
      <Text style={{ color: ui.color.textMuted, fontSize: readableFont(11) }}>현재 전략</Text>
      <Text style={{ color: ui.color.text, fontSize: 20, fontWeight: "700", marginTop: 6 }}>{presentation.champion ?? "알 수 없음"}</Text>
    </Surface>
    <Surface testID="strategy-challenger">
      <Text style={{ color: ui.color.textMuted, fontSize: readableFont(11) }}>도전 전략</Text>
      <Text style={{ color: ui.color.text, fontSize: 20, fontWeight: "700", marginTop: 6 }}>{presentation.challenger ?? "알 수 없음"}</Text>
    </Surface>
    <View>
      <Text style={{ color: ui.color.textMuted, fontSize: 12 }}>
        {presentation.evidenceStatus === "AVAILABLE" ? "검증 가능한 성과 증거가 연결되어 있습니다." : "성과 증거를 사용할 수 없습니다. 값을 추정하지 않습니다."}
      </Text>
    </View>
  </ScreenFrame>;
}
