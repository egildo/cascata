/**
 * Which keys a schema chain has declared at one position — what `seal:
 * closed` counts. SPEC.md §6.3, §9, §18; v0.7 FR-007, FR-009a, FR-009b.
 *
 * §6.3 has a closed mapping refuse a child the **accumulated** `keys`
 * vocabulary does not declare, and §18 says what accumulated means: `keys`
 * unites the names every demand placed at a position declares, each named
 * type resolved in the scope of the layer that used it. Two limits:
 *
 * - **Down to the layer that closes, and no further.** A name a descendant
 *   adds below a closed mapping stays refused. Admitting it would reopen
 *   what an ancestor closed (§5.2), and a configuration valid against the
 *   child would no longer be valid against the ancestor (§2.1).
 * - **The layer that counts is the one that placed the demand here**, which
 *   for a type's body is the layer that *used* the type, not the one that
 *   declared it.
 *
 * Nothing here runs until a closed mapping holds a key its own `keys` does
 * not name, so a schema without `seal` pays nothing. An answer depends only
 * on the position and the layer, never on the path the walk took there:
 * that is what keeps `check.ts`'s named-type memo correct, and bounded.
 */

import { extend } from "../extend.js";
import type { Node } from "../model/node.js";
import { unescapePointerSegment } from "../model/pointer.js";
import { parseTypeExpression, type Alternative } from "./typeexpr.js";
import { resolveTypeName, type TypeDeclaration } from "./types.js";
import { readKeyDeclarationDemand, type RawDemand } from "./vocabulary.js";

/** Where a demand stands: who placed it, and where its type names resolve. */
interface Placement {
  /** The layer whose scope its type names resolve in — the document that wrote it (§7). */
  readonly scope: number;
  /** The layer that placed it at this position. */
  readonly rank: number;
  /** Reached through one alternative of several, so a value may satisfy another instead. */
  readonly optional: boolean;
}

/** One demand in force at one position. */
export interface PlacedDemand extends Placement {
  readonly raw: RawDemand;
}

/** One type named at a position. As an array (`T[]`) it is a demand on the position's elements, not on the position. */
interface PlacedAlternative extends Placement {
  readonly alternative: Alternative;
  readonly accept: readonly string[] | undefined;
}

interface Position {
  readonly value: Node | undefined;
  readonly demands: PlacedDemand[];
  readonly elements: PlacedAlternative[];
  /** What has been placed already. One type can be reached by many routes, and a refused type cycle reaches itself. */
  readonly seen: Map<object, Set<string>>;
}

function emptyPosition(value: Node | undefined): Position {
  return { value, demands: [], elements: [], seen: new Map() };
}

function firstVisit(position: Position, subject: object, key: string): boolean {
  const keys = position.seen.get(subject);
  if (keys === undefined) {
    position.seen.set(subject, new Set([key]));
    return true;
  }
  if (keys.has(key)) {
    return false;
  }
  keys.add(key);
  return true;
}

function acceptOf(raw: RawDemand): readonly string[] | undefined {
  const node = raw.get("accept");
  return node !== undefined && node.type === "sequence" ? node.items.flatMap((item) => (item.type === "scalar" && item.kind === "string" ? [item.value] : [])) : undefined;
}

/** A nested key is declared where it carries a demand — the rule §18's accumulated tree already applies. */
function declaresKey(raw: RawDemand, name: string): boolean {
  return childDemand(raw, name) !== undefined;
}

function childDemand(raw: RawDemand, name: string): RawDemand | undefined {
  const keysNode = raw.get("keys");
  const declaration = keysNode !== undefined && keysNode.type === "mapping" ? keysNode.entries.get(name) : undefined;
  return declaration === undefined ? undefined : readKeyDeclarationDemand(declaration);
}

/** The demands a chain places on one value and everything below it, worked out per position and only when asked. */
export class DeclaredKeys {
  private readonly positions = new Map<string, Position>();

  constructor(
    value: Node | undefined,
    roots: readonly { readonly raw: RawDemand; readonly rank: number }[],
    private readonly declarations: readonly TypeDeclaration[],
  ) {
    const root = emptyPosition(value);
    for (const { raw, rank } of roots) {
      this.place(root, { raw, scope: rank, rank, optional: false });
    }
    this.positions.set("", root);
  }

  /**
   * Whether a key is declared at `pointer`, as `sealing` — the demand that
   * closes it — may count it.
   *
   * A demand inside one alternative of a union counts what it says itself
   * and what holds whichever alternative is chosen, never another
   * alternative's keys: a union of closed types must stay a choice.
   *
   * ponytail: two parts of *one* alternative that both describe the same
   * deeper mapping do not see each other's keys there. Telling them from
   * two alternatives needs the route in the named-type memo's key.
   */
  at(pointer: string, sealing: PlacedDemand): (name: string) => boolean {
    const counted = this.position(pointer).demands.filter((demand) => demand.rank <= sealing.rank && !(sealing.optional && demand.optional));
    if (sealing.optional) {
      const own = emptyPosition(undefined);
      this.place(own, sealing);
      extend(counted, own.demands);
    }
    return (name) => counted.some((demand) => declaresKey(demand.raw, name));
  }

  private position(pointer: string): Position {
    const known = this.positions.get(pointer);
    if (known !== undefined) {
      return known;
    }
    const cut = pointer.lastIndexOf("/");
    const position = this.child(this.position(pointer.slice(0, cut)), unescapePointerSegment(pointer.slice(cut + 1)));
    this.positions.set(pointer, position);
    return position;
  }

  /** The demands that reach one child, by the same routes `check.ts` descends: `keys` and `values` into a mapping, `items` and `T[]` into a sequence. */
  private child(parent: Position, segment: string): Position {
    const { value } = parent;
    if (value?.type === "mapping") {
      const child = emptyPosition(value.entries.get(segment));
      for (const demand of parent.demands) {
        const named = childDemand(demand.raw, segment);
        if (named !== undefined) {
          this.place(child, { ...demand, raw: named });
        }
        this.placeNode(child, demand.raw.get("values"), demand);
      }
      return child;
    }
    if (value?.type === "sequence") {
      const child = emptyPosition(value.items[Number(segment)]);
      for (const demand of parent.demands) {
        this.placeNode(child, demand.raw.get("items"), demand);
      }
      for (const element of parent.elements) {
        const { name, depth } = element.alternative;
        this.place(child, { ...element, alternative: { name, depth: depth - 1 } });
      }
      return child;
    }
    return emptyPosition(undefined);
  }

  private placeNode(position: Position, node: Node | undefined, placement: Placement): void {
    if (node !== undefined && node.type === "mapping") {
      this.place(position, { raw: node.entries, scope: placement.scope, rank: placement.rank, optional: placement.optional });
    }
  }

  /** Puts a demand, and everything it reaches through named types, at a position. A worklist and not recursion: a chain of types is as long as its document allows, and §16 lets no document throw. */
  private place(position: Position, first: PlacedDemand | PlacedAlternative): void {
    const pending = [first];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      extend(pending, "raw" in next ? this.namedBy(position, next) : this.behind(position, next));
    }
  }

  /** Records one demand, and answers the types it names. */
  private namedBy(position: Position, demand: PlacedDemand): readonly PlacedAlternative[] {
    if (!firstVisit(position, demand.raw, `${demand.rank} ${demand.optional}`)) {
      return [];
    }
    position.demands.push(demand);
    const typeNode = demand.raw.get("type");
    const parsed = typeNode !== undefined && typeNode.type === "scalar" && typeNode.kind === "string" ? parseTypeExpression(typeNode.value) : undefined;
    if (parsed === undefined || !parsed.ok) {
      return [];
    }
    const { scope, rank } = demand;
    const { alternatives } = parsed.value;
    const many = alternatives.length > 1;
    // A usage's `accept` narrows a single alternative only, as in `check.ts`.
    const accept = many ? undefined : acceptOf(demand.raw);
    return alternatives.map((alternative) => ({ alternative, accept, scope, rank, optional: demand.optional || many }));
  }

  /** What one named type puts at the position: its body, and the alternatives it accepts. */
  private behind(position: Position, named: PlacedAlternative): readonly (PlacedDemand | PlacedAlternative)[] {
    const { alternative, rank, optional } = named;
    if (alternative.depth > 0) {
      position.elements.push(named);
      return [];
    }
    const declaration = resolveTypeName(alternative.name, named.scope, this.declarations);
    if (declaration === undefined || typeof declaration === "string") {
      return [];
    }
    const accept = named.accept ?? declaration.accept ?? [];
    if (!firstVisit(position, declaration, `${rank} ${optional} ${accept.join(" ")}`)) {
      return [];
    }
    const scope = declaration.layerRank;
    const accepted = accept.map((name) => ({ alternative: { name, depth: 0 }, accept: undefined, scope, rank, optional: optional || accept.length > 1 }));
    return [{ raw: declaration.demand, scope, rank, optional }, ...accepted];
  }
}
