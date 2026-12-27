/** A statement that changed settles letter by letter (owner 2026-12-27, "디지털 느낌"). Pure and fixed: the same text and time give the same letters. */
export const DECODE_MS = 650;
const LETTERS = "가나다라마바사아자차0123456789";

export function decodeText(text: string, elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs >= DECODE_MS) return text;
  const letters = [...text], step = Math.floor(Math.max(0, elapsedMs) / 50);
  return letters.map((letter, i) => {
    if (letter === " " || elapsedMs / DECODE_MS >= 0.25 + 0.75 * ((i + 1) / letters.length)) return letter;
    return LETTERS[(step * 5 + i * 7) % LETTERS.length]!;
  }).join("");
}
