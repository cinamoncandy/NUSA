/**
 * Observation only: the host's cumulative "some" I/O pressure from /proc/pressure/io (Linux PSI), in whole milliseconds, so a stall can be compared with the
 * time tasks spent waiting for the disk during exactly that stall. Returns null where the file does not exist or cannot be parsed (other systems, no PSI).
 * Reads nothing but that one kernel file; the value is a whole number and carries no path or data.
 */
import { readFileSync } from "node:fs";

export const PSI_IO_PATH = "/proc/pressure/io";

/** "some avg10=0.14 avg60=0.03 avg300=0.14 total=135663224361" -> milliseconds, or null. The kernel reports microseconds. */
export function parsePsiSomeTotalMs(text: string): number | null {
  const line = text.split("\n").find((l) => l.startsWith("some "));
  const match = line === undefined ? null : /\btotal=(\d{1,18})\b/.exec(line);
  if (match === null) return null;
  const micros = Number(match[1]);
  return Number.isSafeInteger(micros) ? Math.floor(micros / 1000) : null;
}

export function createHostIoPressureReader(read: (path: string) => string = (path) => readFileSync(path, "utf8")): () => number | null {
  return () => { try { return parsePsiSomeTotalMs(read(PSI_IO_PATH)); } catch { return null; } };
}
