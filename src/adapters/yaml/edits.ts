/**
 * Replacing, adding and removing in a YAML document -- SPEC.md Article IX. The bytes are written by `@stenographers/yaml`, which lays
 * out and spells a value and proves each edit on the document read again. What is here is what Cascata promises and that package
 * does not do. Each is done by handing it a **copy** of the document in which some bytes are replaced by as many others, so that
 * every offset it answers is the document's own:
 *
 * - **Sharing is the embedder's policy** (`sharedEdits`), and the package refuses any value an alias repeats. When a plan is asked for
 *   the policy has already let the edit pass (`edit.ts`), so in the copy the aliases that share the value are plain words.
 * - **A tag that cannot hold the new value goes** (v1.12 FR-011); the package keeps every tag. In the copy it is blanks.
 * - **A lone carriage return is a line break, and a byte-order mark may stand more than once in the prefix** (v1.9): not to the package.
 *
 * And by handing it a **stand-in** for a value it would spell otherwise, whose place the spelling takes in the answer:
 *
 * - **A number's kind** is Cascata's: `3` is `3.0` where there is no integer to keep, and `3n` over `3.0` is another value.
 * - **A string of several lines is double-quoted**, since a block scalar would be refused at the next edit; and so is one that
 *   replaces a plain scalar and cannot be plain, whatever quotes the document prefers.
 *
 * `edit.ts` then reads every edit back in the document itself, with Cascata's own reader.
 */

import { yamlWriter } from "@stenographers/yaml/writer";
import { isAlias, isMap, isScalar, isSeq } from "yaml";
import type { Node as YamlNode } from "yaml";
import type { Node, ScalarKind } from "../../model/node.js";
import { escapePointerSegment } from "../../model/pointer.js";
import { equalsValue, hasLoneSurrogate, isContainerData, kindOfNew, plainScalarText, type EditData, type EditValue } from "../edit-data.js";
import { kindForValue, type EntryAt, type Found } from "../edit.js";
import { edit, refusal, type Plan } from "../plan.js";
import { documentLineBreak } from "../text.js";
import { asNode, byteAt, parentsIn, siteOf, type Facts } from "./facts.js";
import { documentPrefixMarks } from "./marks.js";

type Answer = ReturnType<Extract<ReturnType<ReturnType<typeof yamlWriter>["open"]>, { ok: true }>["document"]["write"]>;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const fail = (why: string): Error => new Error(`Internal error: the YAML writer: ${why}`);

// --- the copy the package reads ------------------------------------------------------

/** Where an entry stands: the collection that holds it (none for the root) and its place there. `node` is its value, where aliases to that matter. */
interface Place {
  readonly parent: YamlNode | undefined;
  readonly index: number;
  readonly node: YamlNode | null;
}

/** Where `node` itself is written, which is not where the pointer found it when that went through an alias. */
function placeOf(facts: Facts, node: YamlNode): Place {
  const parent = parentsIn(facts).get(node);
  const index = isMap(parent) ? parent.items.findIndex((pair) => pair.value === node) : isSeq(parent) ? parent.items.indexOf(node) : 0;
  return { parent, index, node };
}

/** The package's reading of a document handed to it as it is. */
const asIs = new WeakMap<Facts, ReturnType<ReturnType<typeof yamlWriter>["open"]>>();

/** The package's document and its path to `place`. `blank` is a range to write blanks over. */
function open(facts: Facts, place: Place, blank?: { readonly start: number; readonly kept: number }) {
  const bytes = Uint8Array.from(facts.bytes);
  const steps: string[] = [];
  const word = (node: YamlNode): number => {
    if (node.range == null) throw fail("an alias has no range");
    const [from, to] = [byteAt(facts, node.range[0]), byteAt(facts, node.range[1])];
    bytes.fill(0x5f, from, to);
    return to - from;
  };
  for (const alias of place.node === null ? [] : facts.anchors.aliasesTo(place.node)) word(alias);
  for (let { parent, index } = place; parent !== undefined; { parent, index } = placeOf(facts, parent)) {
    facts.anchors.aliasesTo(parent).forEach(word);
    const key = isMap(parent) ? asNode(parent.items[index]?.key) : null;
    // A key written as an alias has no path in the package, so it is a word there too; a merge key's value is a symbol, and there its text.
    steps.push(!isMap(parent) ? String(index) : isAlias(key) ? "_".repeat(word(key)) : isScalar(key) && typeof key.value === "string" ? escapePointerSegment(key.value) : "<<");
  }
  if (blank !== undefined) bytes.fill(0x20, blank.start, blank.kept);
  const line = documentLineBreak(bytes) === "\r\n" ? " \r\n" : "  \n";
  for (const mark of documentPrefixMarks(decoder.decode(facts.bytes))) if (mark > 0) bytes.set(encoder.encode(line), byteAt(facts, mark));
  for (let i = 0; i < bytes.length; i += 1) if (bytes[i] === 0x0d && bytes[i + 1] !== 0x0a) bytes[i] = 0x0a;
  // Most documents need no copy: those are opened once, however many edits are asked.
  const same = bytes.every((byte, i) => byte === facts.bytes[i]);
  const opened = (same ? asIs.get(facts) : undefined) ?? yamlWriter().open(bytes);
  if (same) asIs.set(facts, opened);
  return opened.ok ? { document: opened.document, path: steps.reverse().map((step) => `/${step}`).join("") } : undefined;
}

const unopened = refusal("edit-read-back", "This document is past what the YAML writer takes: 500 levels, or a million values");

// --- the stand-ins ------------------------------------------------------------------

/** What each stand-in stands for, by its text. It is of the kind it stands for, so that a tag that holds the one holds the other. */
type Spellings = Map<string, string>;

function standIn(spellings: Spellings, spelling: string, kind: "int" | "float" | "string"): EditData {
  const nth = spellings.size;
  const value = kind === "int" ? 2n ** 70n + BigInt(nth) : kind === "float" ? 2 ** 40 + nth + 0.5 : `stand-in-${nth}-for-a-string`;
  spellings.set(String(value), spelling);
  return value;
}

/** How the package spells `value` over the scalar `x` or `"x"`, in a document of that alone: with no neighbours to copy, plain or double-quoted. */
function spelled(value: string, inFlow: boolean): string {
  const scalar = value.includes("\n") ? '"x"' : "x";
  const opened = yamlWriter().open(encoder.encode(inFlow ? `[${scalar}]` : `a: ${scalar}`));
  const answer = opened.ok ? opened.document.write(inFlow ? "/0" : "/a", value) : opened;
  if (!answer.ok) throw fail(`a string was not spelled: ${answer.reason}`);
  return decoder.decode(answer.edit.bytes);
}

/** `data` with a stand-in for each value the package would spell otherwise. What `was` there and does not change is given as it is, so that its bytes stay. */
function withStandIns(facts: Facts, data: EditData, was: Node | undefined, spellings: Spellings, kind: (value: EditValue) => ScalarKind = kindOfNew): EditData {
  if (Array.isArray(data)) return data.map((item, index) => withStandIns(facts, item, was?.type === "sequence" ? was.items[index] : undefined, spellings));
  if (data instanceof Map) return new Map([...data].map(([key, item]) => [key, withStandIns(facts, item, was?.type === "mapping" ? was.entries.get(key) : undefined, spellings)]));
  const value = data as EditValue;
  if (was !== undefined && equalsValue(was, kind(value), value)) return value;
  if (typeof value === "number" || typeof value === "bigint") {
    const held = kind(value) === "int" ? "int" : "float";
    const text = plainScalarText(value, held, (n) => (Number.isNaN(n) ? ".nan" : n > 0 ? ".inf" : "-.inf"));
    if (text === undefined) throw fail("a number has no spelling");
    return standIn(spellings, text, held);
  }
  // Over a block scalar the package writes another, in its style.
  const overBlock = was !== undefined && [0x7c, 0x3e].includes(facts.bytes[was.span.start] ?? 0);
  return typeof value === "string" && value.includes("\n") && !hasLoneSurrogate(value) && !overBlock ? standIn(spellings, spelled(value, false), "string") : value;
}

/**
 * The package's answer as a plan, the spellings in their places and the line breaks the document's. A stand-in found more than once
 * (the caller's own data holds the same text) is refused: never a wrong edit, at worst one not made.
 */
function planOf(facts: Facts, answer: Answer, spellings: Spellings): Plan {
  if (!answer.ok) return refusal(answer.code === "edit-unrepresentable" ? answer.code : "edit-read-back", `This could not be written here: ${answer.reason}`);
  let text = decoder.decode(answer.edit.bytes);
  if (documentLineBreak(facts.bytes) === "\r") text = text.replace(/(?<!\r)\n/g, "\r");
  for (const [stand, spelling] of spellings) {
    const [before, after, more] = text.split(new RegExp(`(["']?)${stand.replace(".", "\\.")}\\1`)).filter((_, i) => i % 2 === 0);
    if (before === undefined || after === undefined || more !== undefined) return refusal("edit-read-back", "This could not be written here");
    text = before + spelling + after;
  }
  return edit(answer.edit.start, answer.edit.end, text);
}

// --- the three plans ----------------------------------------------------------------

/** The plan that makes the value at `found` equal `data` (v1.10, v1.15 FR-008). */
export function planYamlReplace(facts: Facts, found: Found, data: EditData): Plan {
  if (found.bareKey === true && found.inFlow) return refusal("edit-bare-key-in-flow", "A key with no value inside a flow collection is not written; only a key that has a value, or a block mapping's `? key`, can take one");
  const site = siteOf(found);
  const kind = (value: EditValue): ScalarKind => kindForValue(value, found.node);
  const newKind = isContainerData(data) ? (Array.isArray(data) ? "sequence" : "mapping") : kind(data);
  let drop: { readonly start: number; readonly kept: number } | undefined;
  if (found.tag !== undefined && found.tag.holds !== newKind) {
    if (found.node.type !== "scalar") return refusal("edit-read-back", `The ${found.node.type} at this place is tagged, and the tag cannot hold a ${newKind}; it is not rewritten`);
    drop = found.tag.drop();
    if (drop === undefined) throw fail("the value has an explicit tag, and the parser's tokens show none");
  }
  const opened = open(facts, site.node === null ? site : placeOf(facts, site.node), drop);
  if (opened === undefined) return unopened;
  const spellings: Spellings = new Map();
  const plain = typeof data === "string" && found.node.type === "scalar" && found.style === "plain";
  const value = plain ? standIn(spellings, spelled(data, found.inFlow), "string") : withStandIns(facts, data, found.node, spellings, kind);
  const plan = planOf(facts, opened.document.write(opened.path, value), spellings);
  // An empty document's value is where the reader found it, ahead of any comments; the package would put it after them.
  if (plan.ok && site.node === null && site.parent === undefined) {
    // After a comment that ends the file with no line break, its answer writes the comment's last character again, which stays where it is.
    const again = decoder.decode(facts.bytes.subarray(plan.start, plan.end)).length;
    return edit(found.start, found.end, plan.text.slice(again).replace(/^\s+/, ""));
  }
  if (!plan.ok || drop === undefined || plan.start <= drop.start) return plan;
  // The tag goes, and what stood between it and the value (an anchor, a comment, a line break) is written again.
  return edit(drop.start, plan.end, decoder.decode(facts.bytes.subarray(drop.kept, plan.start)) + plan.text);
}

/** The plan that adds `data` at `at` to the container at `container` (v1.15 FR-012). */
export function planYamlAdd(facts: Facts, container: Found, at: EntryAt, data: EditData): Plan {
  const { node } = siteOf(container);
  if (node === null) throw fail("add() was given a container that is not a collection");
  const opened = open(facts, placeOf(facts, node));
  if (opened === undefined) return unopened;
  const spellings: Spellings = new Map();
  const step = "key" in at ? escapePointerSegment(at.key) : String(at.index);
  return planOf(facts, opened.document.add(`${opened.path}/${step}`, withStandIns(facts, data, undefined, spellings)), spellings);
}

/** The plan that removes the entry `target` is, with the comments attached to it (v1.15 FR-016, FR-017). */
export function planYamlRemove(facts: Facts, target: Found): Plan {
  const site = siteOf(target);
  // An entry that holds an alias shares nothing by it: only what holds the entry may be shared.
  const opened = open(facts, target.valueIsAlias === true ? { ...site, node: null } : site);
  if (opened === undefined) return unopened;
  const plan = planOf(facts, opened.document.remove(opened.path), new Map());
  const { parent } = site;
  if (!plan.ok || !(isMap(parent) || isSeq(parent)) || parent.items.length > 1 || parentsIn(facts).get(parent) !== undefined || parent.range == null) return plan;
  // A root that empties keeps the comments before it (v1.15 FR-017); the package takes them, as it does any other entry's.
  const above = decoder.decode(facts.bytes.subarray(plan.start, byteAt(facts, parent.range[0])));
  return /^(?:[ \t]*#[^\r\n]*[\r\n]+)+[ \t]*$/.test(above) ? edit(plan.start, plan.end, above + plan.text) : plan;
}
