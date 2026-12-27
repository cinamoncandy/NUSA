import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { NusaButton } from "./components";
import { InlineNotice } from "./uxPrimitives";

interface ConfirmActionProps {
  readonly label: string;
  readonly question: string;
  readonly detail: string;
  readonly confirmLabel: string;
  readonly disabled?: boolean;
  readonly onConfirm: () => void;
  readonly testID: string;
}

/** A destructive button that acts only on a second, separate press. The first press only asks; 취소 closes the question and does nothing. */
export function ConfirmAction({ label, question, detail, confirmLabel, disabled = false, onConfirm, testID }: ConfirmActionProps) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <NusaButton label={label} disabled={disabled} onPress={() => setAsking(true)} tone="danger" testID={testID} />;
  return <View style={styles.ask} testID={`${testID}-question`} accessibilityLiveRegion="polite">
    <InlineNotice title={question} detail={detail} tone="warning" />
    <View style={styles.row}>
      <NusaButton label="취소" onPress={() => setAsking(false)} tone="neutral" testID={`${testID}-cancel`} />
      <NusaButton label={confirmLabel} disabled={disabled} onPress={() => { setAsking(false); onConfirm(); }} tone="danger" testID={`${testID}-confirm`} />
    </View>
  </View>;
}

const styles = StyleSheet.create({
  ask: { gap: 10, width: "100%" },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
});
