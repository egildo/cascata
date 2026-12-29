/**
 * What Cascata promises of a YAML edit and `@stenographers/yaml`, which writes it, does not do by itself (SPEC.md Article IX;
 * `src/adapters/yaml/edits.ts`). Each row is a document, one edit, and the file that must come of it, written out by hand from the
 * article's words -- or the refusal.
 */
import { describe, expect, it } from "vitest";
import { createOrigin, openDocument, type EditData, type EditOptions } from "../../src/index.js";

const ENC = new TextEncoder();
const DEC = new TextDecoder("utf-8", { ignoreBOM: true });

type Verb = "setValue" | "add" | "remove";

function after(text: string, verb: Verb, pointer: string, value?: EditData, options: Partial<EditOptions> = {}): string {
  const opened = openDocument(ENC.encode(text), { format: "yaml", origin: createOrigin("kept", "kept"), ...options });
  if (!opened.ok) return `not opened: ${opened.diagnostics[0]?.code}`;
  const { document } = opened;
  const result = verb === "remove" ? document.remove(pointer) : document[verb](pointer, value as EditData);
  if (!result.ok) return `refused: ${result.diagnostics[0]?.code}`;
  const bytes = ENC.encode(text);
  return DEC.decode(bytes.subarray(0, result.edit.start)) + DEC.decode(result.edit.bytes) + DEC.decode(bytes.subarray(result.edit.end));
}

const allow = { sharedEdits: "allow" } as const;
const MARK = "\uFEFF";

const rows: [string, string, Verb, string, EditData | undefined, Partial<EditOptions>, string][] = [
  // A plain scalar that can no longer be plain is double-quoted, whatever quotes the document prefers.
  ["plain to quoted, among single quotes", "a: 'q'\nb: x\n", "setValue", "/b", "on", {}, "a: 'q'\nb: \"on\"\n"],
  ["a quoted scalar keeps its style", "a: 'q'\nb: \"x\"\n", "setValue", "/a", "on", {}, "a: 'on'\nb: \"x\"\n"],
  ["a string of two lines is double-quoted in a container", "a: 1\n", "setValue", "/a", ["x\ny"], {}, 'a:\n  - "x\\ny"\n'],
  // Kinds.
  ["a whole number over a decimal", "a: 3.2\n", "setValue", "/a", 3, {}, "a: 3.0\n"],
  ["a whole number over an integer", "a: 2\n", "setValue", "/a", 3, {}, "a: 3\n"],
  ["a whole number in a new entry", "a: 2\n", "add", "/b", 3, {}, "a: 2\nb: 3.0\n"],
  ["the same number, of another kind", "a: 3.0\n", "setValue", "/a", 3n, {}, "a: 3\n"],
  // Tags.
  ["a tag that holds the value stays", "a: !!float 1.5\n", "setValue", "/a", 2, {}, "a: !!float 2.0\n"],
  ["a tag that cannot hold it goes", "a: !!int 1\n", "setValue", "/a", "x", {}, "a: x\n"],
  ["and the anchor after it stays", "a: !!int &n 1\n", "setValue", "/a", "x", {}, "a: &n x\n"],
  // Sharing is the embedder's.
  ["through an alias", "a: &n 1\nb: *n\n", "setValue", "/b", 2n, allow, "a: &n 2\nb: *n\n"],
  ["through a merge key", "base: &b\n  x: 1\nd:\n  <<: *b\n", "setValue", "/d/x", 2n, allow, "base: &b\n  x: 2\nd:\n  <<: *b\n"],
  ["into a container an alias shares", "base: &b\n  x: 1\nd: *b\n", "add", "/d/z", 2n, allow, "base: &b\n  x: 1\n  z: 2\nd: *b\n"],
  ["an entry whose value is an alias goes", "a: &n 1\nb: *n\nc: 3\n", "remove", "/b", undefined, {}, "a: &n 1\nc: 3\n"],
  ["the same is refused by default", "a: &n 1\nb: *n\n", "setValue", "/b", 2n, {}, "refused: edit-target-shared"],
  ["under a key written as an alias", "k: &k name\nm:\n  *k : 1\n", "setValue", "/m/name", 2n, {}, "k: &k name\nm:\n  *k : 2\n"],
  // What the package does not read as Cascata does.
  ["two byte-order marks in the prefix", `${MARK}# one\n${MARK}a: 1\n`, "setValue", "/a", 2n, {}, `${MARK}# one\n${MARK}a: 2\n`],
  ["an entry added under two marks", `${MARK}# one\n${MARK}a: 1\n`, "add", "/b", 2n, {}, `${MARK}# one\n${MARK}a: 1\nb: 2\n`],
  ["lone carriage returns", "a: 1\rb:\r  c: 1\r", "setValue", "/b", [1n, 2n], {}, "a: 1\rb:\r  - 1\r  - 2\r"],
  // The root's comments (v1.15 FR-017).
  ["a root that empties keeps the comments before it", "# top\n# more\na: 1 # one\n", "remove", "/a", undefined, {}, "# top\n# more\n{}\n"],
  ["a list too", "# top\r\n- 1\r\n", "remove", "/0", undefined, {}, "# top\r\n[]\r\n"],
  ["an entry with siblings takes its own", "# about a\na: 1\nb: 2\n", "remove", "/a", undefined, {}, "b: 2\n"],
];

describe("what Cascata keeps of its own around @stenographers/yaml", () => {
  for (const [name, text, verb, pointer, value, options, file] of rows) {
    it(name, () => expect(after(text, verb, pointer, value, options)).toBe(file));
  }

  it("past the package's own limits, an edit is refused, never thrown", () => {
    // 600 lists inside each other: the embedder's limit lets the document in, the package stops at 500.
    const deep = `${"[".repeat(600)}1${"]".repeat(600)}\n`;
    const limits = { maxDepth: 1000 };
    expect(after(deep, "setValue", "/0".repeat(600), 2n, { limits })).toBe("refused: edit-read-back");
  });

  it("a value that looks like a stand-in is written as it is", () => {
    const [int, text] = [2n ** 70n, "stand-in-0-for-a-string"];
    expect(after("a: 1\n", "setValue", "/a", [int, text, 5n, "x\ny"])).toBe(`a:\n  - ${int}\n  - ${text}\n  - 5\n  - "x\\ny"\n`);
  });
});
