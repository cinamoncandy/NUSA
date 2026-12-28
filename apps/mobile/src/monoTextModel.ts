/** The mono face has no Hangul: Korean falls back to the system font but keeps the wide mono spaces, so a Korean label looks torn apart. */
export const hasHangul = (text: string): boolean => /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/.test(text);

/** Put last in a style list whose base style names the mono face: Korean text goes back to the normal font and spacing, any other text is unchanged. */
export const koreanFace = (text: string): { readonly fontFamily: undefined; readonly letterSpacing: 0 } | null => (hasHangul(text) ? KOREAN_FACE : null);
const KOREAN_FACE = Object.freeze({ fontFamily: undefined, letterSpacing: 0 } as const);

/** The words of a text child: strings and numbers joined, nested lists included; anything else is no text. */
export function plainText(children: unknown): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  return Array.isArray(children) ? children.map(plainText).join("") : "";
}
