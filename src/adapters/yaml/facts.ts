/**
 * What one parse of a YAML document leaves for its writer -- v1.15 FR-004, specs/025-open-insert-delete.
 *
 * `Facts` is the reader's tree, the `yaml` AST it was built from and the functions that measured it. The
 * things a writer needs that cost a walk over the whole document -- every node's parent, and `yaml`'s CST tokens,
 * which alone show where a tag sits -- are built the first time something asks and kept: at most once per
 * document, however many pointers are asked about. `parse-count.ts` counts the walks for the tests.
 */

import { isMap, isNode, isSeq, Parser } from "yaml";
import type { Document, Node as YamlNode, Pair } from "yaml";
import type { Node } from "../../model/node.js";
import type { Found } from "../edit.js";
import { countParentWalk, countTokenize } from "../parse-count.js";
import type { YamlSpans } from "./parse.js";
import type { AnchorTable } from "./anchors.js";

export interface RawToken {
  readonly type: string;
  readonly offset: number;
  readonly end: number;
}

export interface Facts {
  readonly bytes: Uint8Array;
  readonly doc: Document;
  readonly spans: YamlSpans;
  readonly anchors: AnchorTable;
  readonly tree: Node;
  parents: Map<YamlNode, YamlNode> | undefined;
  tokens: RawToken[] | undefined;
}

export function newFacts(bytes: Uint8Array, doc: Document, spans: YamlSpans, anchors: AnchorTable, tree: Node): Facts {
  return { bytes, doc, spans, anchors, tree, parents: undefined, tokens: undefined };
}

/** `yaml` types a pair's key and value `unknown`; this narrows them with the library's own guard instead of a cast. */
export function asNode(value: unknown): YamlNode | null {
  return isNode(value) ? value : null;
}

/** The stored byte offset of the stored UTF-16 index `index` that `yaml`'s ranges (rewritten by the reader) hold. */
export function byteAt(facts: Facts, index: number): number {
  return facts.spans.spanOf([index, index, index]).start;
}

// --- every node's parent -------------------------------------------------------

function parentsOf(doc: Document): Map<YamlNode, YamlNode> {
  countParentWalk();
  const parents = new Map<YamlNode, YamlNode>();
  const stack: YamlNode[] = doc.contents !== null && isNode(doc.contents) ? [doc.contents] : [];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    const children: YamlNode[] = [];
    if (isMap(node)) {
      for (const pair of node.items) {
        const key = asNode(pair.key);
        const value = asNode(pair.value);
        if (key !== null) children.push(key);
        if (value !== null) children.push(value);
      }
    } else if (isSeq(node)) {
      for (const item of node.items) {
        const child = asNode(item);
        if (child !== null) children.push(child);
      }
    }
    for (const child of children) {
      parents.set(child, node);
      stack.push(child);
    }
  }
  return parents;
}

/** Each node's parent in the AST (a pair is skipped: a key's and a value's parent is the mapping). Built once per document. */
export function parentsIn(facts: Facts): Map<YamlNode, YamlNode> {
  facts.parents ??= parentsOf(facts.doc);
  return facts.parents;
}

// --- yaml's CST tokens -----------------------------------------------------------

/** Every token `yaml`'s CST holds, in the parser's text, in document order. Iterative: a document may nest deeply. */
function sourceTokens(text: string): RawToken[] {
  countTokenize();
  const found: { type: string; offset: number; end: number }[] = [];
  const work: unknown[] = [];
  for (const token of new Parser().parse(text)) work.push(token);
  while (work.length > 0) {
    const at = work.pop();
    if (Array.isArray(at)) {
      for (const item of at) work.push(item);
    } else if (typeof at === "object" && at !== null) {
      const fields: Record<string, unknown> = { ...at };
      const { type, offset, source } = fields;
      if (typeof type === "string" && typeof offset === "number" && typeof source === "string") found.push({ type, offset, end: offset + source.length });
      for (const value of Object.values(fields)) if (typeof value === "object" && value !== null) work.push(value);
    }
  }
  return found.sort((a, b) => a.offset - b.offset);
}

/** The CST tokens, built once per document. */
export function tokensIn(facts: Facts): RawToken[] {
  facts.tokens ??= sourceTokens(facts.spans.parserText);
  return facts.tokens;
}

// --- where a found value sits -----------------------------------------------------

/**
 * Where a value found by the writer sits in the AST: the collection that holds it and the pair or index it is. `node` is the value's AST node -- the anchored
 * one, where the walk went through an alias the policy lets it pass -- or `null` for a pair that has no value node.
 */
export interface Site {
  readonly node: YamlNode | null;
  /** The map or sequence holding the value; `undefined` for the document's root. */
  readonly parent: YamlNode | undefined;
  readonly pair: Pair | undefined;
  readonly index: number;
}

const sites = new WeakMap<Found, Site>();

/** Remember where a `Found` value sits, for the operations that edit around it (`edits.ts`). */
export function recordSite(found: Found, site: Site): void {
  sites.set(found, site);
}

export function siteOf(found: Found): Site {
  const site = sites.get(found);
  if (site === undefined) throw new Error("Internal error: a Found value the YAML writer did not make");
  return site;
}
