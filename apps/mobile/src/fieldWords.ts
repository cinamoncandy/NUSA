/** Display words for the short state codes of the read-only headers. The codes in the models stay as they are; an unlisted one is shown as given. */
const WORDS: Readonly<Record<string, string>> = Object.freeze({
  PAPER: "모의투자", LIVE: "실거래",
  OFFLINE: "연결 안 됨", HALTED: "정지됨", ERROR: "오류", PAUSED: "쉬는 중", UNVERIFIED: "확인 안 됨", RUNNING: "실행 중", SEALED: "잠김",
  SERVER_STREAM: "서버", LOCAL_FALLBACK: "이 휴대폰",
});
export const fieldWord = (code: string): string => (Object.prototype.hasOwnProperty.call(WORDS, code) ? WORDS[code]! : code);
