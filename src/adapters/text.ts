/**
 * Byte-level helpers for the writers (v1.15) -- lines, blanks and line breaks in a document's stored bytes.
 *
 * Both formats are read as bytes, and every offset a writer answers is a byte of the stored document (SPEC.md §4.2), so
 * these never decode. A line break is `\n`, `\r\n` or a lone `\r` (v1.9: a lone carriage return is a line break to
 * Cascata). Nothing here knows a format.
 */

const LF = 0x0a;
const CR = 0x0d;

export const isBreak = (byte: number | undefined): boolean => byte === LF || byte === CR;
export const isBlank = (byte: number | undefined): boolean => byte === 0x20 || byte === 0x09;

const startsWithMark = (bytes: Uint8Array, at: number): boolean => bytes[at] === 0xef && bytes[at + 1] === 0xbb && bytes[at + 2] === 0xbf;

/**
 * The first byte of the line `at` is on (`at` may be the document's length). A byte-order mark that opens the line -- the document's own
 * first bytes, or one that follows a comment in the prefix (v1.9) -- is no part of the line's indentation: the line begins after it.
 */
export function lineStartOf(bytes: Uint8Array, at: number): number {
  let i = at;
  while (i > 0 && !isBreak(bytes[i - 1])) i -= 1;
  while (i + 3 <= at && startsWithMark(bytes, i)) i += 3;
  return i;
}

export function skipBlanksForward(bytes: Uint8Array, at: number): number {
  let i = at;
  while (isBlank(bytes[i])) i += 1;
  return i;
}

/** The blanks that begin the line `at` is on, as text. */
export function indentationOf(bytes: Uint8Array, at: number): string {
  const start = lineStartOf(bytes, at);
  return new TextDecoder().decode(bytes.subarray(start, skipBlanksForward(bytes, start)));
}

/** The document's own line ending: its first line break, whichever it is; `\n` if it has none (v1.15 FR-009). */
export function documentLineBreak(bytes: Uint8Array): string {
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === LF) return "\n";
    if (bytes[i] === CR) return bytes[i + 1] === LF ? "\r\n" : "\r";
  }
  return "\n";
}

/** Whether the line holding `at` has only blanks before `at`. */
export function startsItsLine(bytes: Uint8Array, at: number): boolean {
  return skipBlanksForward(bytes, lineStartOf(bytes, at)) >= at;
}
