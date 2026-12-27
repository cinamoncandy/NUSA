import React, { useLayoutEffect, useRef, useState } from "react";
import { Text, type TextProps } from "react-native";
import { DECODE_MS, decodeText } from "./decodeTextModel";

/** One line that settles letter by letter when its text really changes. The first text, and every text under reduce-motion, is simply there. */
export function DecodedText({ text, reducedMotion, ...props }: Omit<TextProps, "children"> & { readonly text: string; readonly reducedMotion: boolean | null }) {
  const previous = useRef(text);
  const [shown, setShown] = useState<{ readonly text: string; readonly elapsed: number } | null>(null);
  useLayoutEffect(() => {
    if (previous.current === text) return undefined;
    previous.current = text;
    if (reducedMotion !== false) { setShown(null); return undefined; }
    const started = Date.now();
    setShown({ text, elapsed: 0 });
    const timer = setInterval(() => {
      const elapsed = Date.now() - started;
      if (elapsed >= DECODE_MS || elapsed < 0) { clearInterval(timer); setShown(null); return; }
      setShown({ text, elapsed });
    }, 50);
    return () => { clearInterval(timer); setShown(null); };
  }, [text, reducedMotion]);
  // A text that is not the one being settled is always drawn as it is.
  return <Text {...props}>{shown != null && shown.text === text ? decodeText(text, shown.elapsed) : text}</Text>;
}
