/**
 * Edits asked of one opened YAML document, applied together (SPEC.md Article IX, the opened document; law 6, `independent`, of
 * `@stenographers/stenography`): either two of them overlap, which a caller sees and refuses, or the file they leave says what each
 * asked. What is expected is computed here from the document's own tree, never by the writer.
 */
import { describe, expect, it } from "vitest";
import { createOrigin, openDocument, parse, type Edit } from "../../src/index.js";

const ENC = new TextEncoder();
const DEC = new TextDecoder();
const origin = createOrigin("together", "together");

type Plain = string | number | boolean | null | Plain[] | { [key: string]: Plain };
type Ask = { readonly op: "add" | "remove"; readonly path: string };

function open(text: string) {
  const result = openDocument(ENC.encode(text), { format: "yaml", origin });
  if (!result.ok) throw new Error(`did not open: ${text}`);
  return result.document;
}

function plain(text: string): Plain | undefined {
  const read = parse(ENC.encode(text), { origin });
  if (!read.ok) return undefined;
  const walk = (node: typeof read.tree): Plain =>
    node.type === "scalar" ? (typeof node.value === "bigint" ? Number(node.value) : node.value) : node.type === "mapping" ? Object.fromEntries([...node.entries].map(([k, v]) => [k, walk(v)])) : node.items.map(walk);
  return walk(read.tree);
}

/** The contract's overlap: each starts before the other ends. */
const overlap = (edits: readonly Edit[]): boolean => edits.some((a, i) => edits.some((b, j) => i < j && a.start < b.end && b.start < a.end));

/** Applied against the bytes as opened, two insertions at one offset in the order asked. */
function together(text: string, edits: readonly Edit[]): string {
  const bytes = ENC.encode(text);
  let out = "";
  let at = 0;
  for (const edit of edits.map((e, i) => ({ ...e, i })).sort((a, b) => a.start - b.start || a.end - b.end || a.i - b.i)) {
    out += DEC.decode(bytes.subarray(at, edit.start)) + DEC.decode(edit.bytes);
    at = edit.end;
  }
  return out + DEC.decode(bytes.subarray(at));
}

/** `tree` with every operation done: each path names an entry of the tree as it was, and what is added goes last. */
function done(tree: Plain, asks: readonly Ask[], at = ""): Plain {
  if (typeof tree !== "object" || tree === null) return tree;
  const gone = (key: string | number): boolean => asks.some((a) => a.op === "remove" && a.path === `${at}/${key}`);
  const come = asks.filter((a) => a.op === "add" && a.path.slice(0, a.path.lastIndexOf("/")) === at);
  if (Array.isArray(tree)) return [...tree.flatMap((item, i) => (gone(i) ? [] : [done(item, asks, `${at}/${i}`)])), ...come.map(() => 2)];
  const kept = Object.entries(tree).flatMap(([key, value]) => (gone(key) ? [] : [[key, done(value, asks, `${at}/${key}`)] as const]));
  return Object.fromEntries([...kept, ...come.map((a) => [a.path.slice(a.path.lastIndexOf("/") + 1), 2] as const)]);
}

/** One opened document's answer to each ask, asked once: every answer is against the bytes as opened. */
function answers(text: string): (ask: Ask) => Edit | undefined {
  const document = open(text);
  const given = new Map<string, Edit | undefined>();
  return ({ op, path }) => {
    const ask = `${op} ${path}`;
    if (!given.has(ask)) {
      const result = op === "add" ? document.add(path, 2n) : document.remove(path);
      given.set(ask, result.ok ? result.edit : undefined);
    }
    return given.get(ask);
  };
}

/** What is wrong with the file `asks` leave together, or nothing where two of them overlap. */
function wrong(text: string, asks: readonly Ask[], answer = answers(text)): string | undefined {
  const edits = asks.map(answer).filter((edit) => edit !== undefined);
  if (edits.length < asks.length || overlap(edits)) return undefined; // a refusal is no edit, so nothing to join
  const left = together(text, edits);
  const says = plain(left);
  const asked = done(plain(text) as Plain, asks);
  try {
    expect(says).toEqual(asked);
    return undefined;
  } catch {
    return `${asks.map((a) => `${a.op} ${a.path}`).join(" + ")} of ${JSON.stringify(text)} left ${JSON.stringify(left)}`;
  }
}

describe("edits of one opened YAML document, applied together", () => {
  it("the only entry removed while another is added: never `{}` with an entry after it", () => {
    expect(wrong("a: 1\n", [{ op: "add", path: "/b" }, { op: "remove", path: "/a" }])).toBeUndefined();
    expect(wrong("a: 1\n", [{ op: "remove", path: "/a" }, { op: "add", path: "/b" }])).toBeUndefined();
  });

  it("every entry of a mapping removed, one edit each: never a key with nothing under it", () => {
    expect(wrong("walls:\n  W1: 1\n  W2: 2\nnext: 1\n", [{ op: "remove", path: "/walls/W1" }, { op: "remove", path: "/walls/W2" }])).toBeUndefined();
  });

  const documents: [string, string][] = [
    ["a root mapping of one", "a: 1\n"],
    ["a root mapping, no line break at the end", "a: 1\nb: 1"],
    ["mappings in a mapping", "top:\n  a: 1\n  b:\n    c: 1\nz: 1\n"],
    ["mappings that end the file together", "z: 1\ntop:\n  a: 1\n  b:\n    c: 1\n"],
    ["the same with no line break at the end", "z: 1\ntop:\n  a: 1\n  b:\n    c: 1"],
    ["a list of mappings", "walls:\n  - id: 1\n    h: 1\n  - id: 1\nnext: 1\n"],
    ["lists on their key's column", "walls:\n- 1\n- 1\n- 1\nnext: 1\n"],
    ["in brackets", "m: {a: 1, b: 1, c: 1}\ns: [1, 1, 1]\n"],
    ["one in brackets", "m: {a: 1}\ns: [1]\n"],
    ["comments", "# top\na: 1 # one\n# about b\nb: 1\n\n# about c\nc:\n  # inner\n  d: 1\n"],
    ["CRLF", "a: 1\r\nb:\r\n  c: 1\r\n  d: 1\r\n"],
  ];
  const related = (a: string, b: string): boolean => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  for (const [name, text] of documents) {
    it(`${name}: every two and every three adds and removes`, () => {
      const asks: Ask[] = [];
      const walk = (tree: Plain, at: string): void => {
        if (at !== "") asks.push({ op: "remove", path: at });
        if (typeof tree !== "object" || tree === null) return;
        if (Array.isArray(tree)) asks.push({ op: "add", path: `${at}/-` });
        else asks.push({ op: "add", path: `${at}/new` }, { op: "add", path: `${at}/other` });
        for (const [key, value] of Object.entries(tree)) walk(value, `${at}/${key}`);
      };
      walk(plain(text) as Plain, "");
      const apart = (group: readonly Ask[]): boolean => group.every((a, i) => group.every((b, j) => i >= j || !related(a.path, b.path)));
      const failures: string[] = [];
      const answer = answers(text);
      for (const a of asks) {
        for (const b of asks) {
          if (!apart([a, b])) continue;
          failures.push(...[wrong(text, [a, b], answer)].filter((f) => f !== undefined));
          for (const c of asks) if (apart([a, b, c])) failures.push(...[wrong(text, [a, b, c], answer)].filter((f) => f !== undefined));
        }
      }
      expect(failures.slice(0, 5), `${failures.length} in all`).toEqual([]);
    });
  }
});
