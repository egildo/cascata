/**
 * What `seal: closed` counts — SPEC.md §6.3, §9, §18; v0.7 FR-007, FR-009a, FR-009b.
 *
 * The corpus holds the cases a schema author meets (`S001` to `S012`). This file holds the limits
 * beside them, and one comparison with an independent reading: `accumulate()` (the type generator's
 * own walk over the same schemas) answers which keys a chain declares at a closed position, and for
 * every prefix of a chain the validator must refuse exactly what it leaves out.
 */
import { describe, expect, it } from "vitest";
import { merge, resolve, validate, type Diagnostic } from "../../src/index.js";
import { createMemoryHost } from "../../src/host/memory.js";
import { accumulate, intersectionKeyOf, type AccumulatedPosition, type AccumulatedTree } from "../../src/generate/accumulate.js";
import type { Node } from "../../src/model/node.js";
import type { MergedConfiguration } from "../../src/merge/provenance.js";

/** A chain of schemas, root first, and the configuration that names the last of them. */
async function run(schemas: readonly string[], config: string): Promise<{ readonly configuration: MergedConfiguration; readonly ok: boolean; readonly diagnostics: readonly Diagnostic[] }> {
  const files: Record<string, string> = { "/v/config.yaml": `$schema: ./${schemas.length - 1}.yaml\n${config}` };
  schemas.forEach((schema, index) => {
    files[`/v/${index}.yaml`] = index === 0 ? schema : `$adopts: ./${index - 1}.yaml\n${schema}`;
  });
  const resolved = await resolve("/v/config.yaml", { host: createMemoryHost({ files }), sandboxRoot: "/v" });
  if (!resolved.ok) {
    throw new Error(resolved.diagnostics.map((d) => d.message).join("\n"));
  }
  const merged = merge(resolved);
  if (!merged.ok) {
    throw new Error(merged.diagnostics.map((d) => d.message).join("\n"));
  }
  const { ok, diagnostics } = validate(merged.configuration);
  return { configuration: merged.configuration, ok, diagnostics };
}

const found = (result: { readonly diagnostics: readonly Diagnostic[] }): readonly string[] => result.diagnostics.map((d) => `${d.code} ${d.pointer}`);

describe("a seal counts down to the layer that closes, and no further (SPEC.md §2.1, §5.2)", () => {
  it("top level: a key a descendant adds below a closed schema stays refused", async () => {
    const result = await run(["seal: closed\nkeys: { a: { demand: { type: string } } }\n", "keys: { b: { demand: { type: string } } }\n"], "a: x\nb: y\n");
    expect(found(result)).toEqual(["seal-violation /b"]);
  });

  it("nested: the same", async () => {
    const result = await run(["keys: { m: { demand: { type: mapping, seal: closed, keys: { a: { demand: { type: string } } } } } }\n", "keys: { m: { demand: { keys: { b: { demand: { type: string } } } } } }\n"], "m: { a: x, b: y }\n");
    expect(found(result)).toEqual(["seal-violation /m/b"]);
  });

  it("nor can a descendant add it by naming a type there, even one the ancestor wrote", async () => {
    const result = await run(
      ["types: { extra: { demand: { keys: { b: { demand: { type: string } } } } } }\nkeys: { m: { demand: { seal: closed, keys: { a: { demand: { type: string } } } } } }\n", "keys: { m: { demand: { type: extra } } }\n"],
      "m: { a: x, b: y }\n",
    );
    expect(found(result)).toEqual(["seal-violation /m/b"]);
  });

  it("three layers, closed in the middle: the first layer's key is counted and the third's is not", async () => {
    const result = await run(["keys: { a: { demand: { type: string } } }\n", "seal: closed\nkeys: { b: { demand: { type: string } } }\n", "keys: { c: { demand: { type: string } } }\n"], "a: x\nb: y\nc: z\n");
    expect(found(result)).toEqual(["seal-violation /c"]);
  });

  it("restating an ancestor's key before closing changes nothing (SPEC.md §5.1: a restatement is vacuous)", async () => {
    const core = "keys: { m: { demand: { type: mapping, keys: { a: { demand: { type: string } } } } } }\n";
    const config = "m: { a: x, b: y, c: z }\n";
    const silent = await run([core, "keys: { m: { demand: { seal: closed, keys: { b: { demand: { type: string } } } } } }\n"], config);
    const restated = await run([core, "keys: { m: { demand: { seal: closed, keys: { a: { demand: { type: string } }, b: { demand: { type: string } } } } } }\n"], config);
    expect(found(silent)).toEqual(["seal-violation /m/c"]);
    expect(found(restated)).toEqual(found(silent));
  });
});

describe("named types: the layer that counts is the one that used the type", () => {
  const TYPES = "types: { box: { demand: { type: mapping, seal: closed, keys: { a: { demand: { type: string } } } } } }\n";

  it("a closed type and the keys its usage adds beside it are one vocabulary, as §18's generated type already says", async () => {
    const result = await run([`${TYPES}keys: { m: { demand: { type: box, keys: { b: { demand: { type: string } } } } } }\n`], "m: { a: x, b: y, c: z }\n");
    expect(found(result)).toEqual(["seal-violation /m/c"]);
  });

  it("one type used at one position by two layers gives each its own answer: the ancestor's usage still refuses the later key", async () => {
    const result = await run([`${TYPES}keys: { m: { demand: { type: box } } }\n`, "keys: { m: { demand: { type: box, keys: { b: { demand: { type: string } } } } } }\n"], "m: { a: x, b: y }\n");
    expect(found(result)).toEqual(["seal-violation /m/b"]);
  });

  it("the ancestor's answer is the strict one whichever order the two are asked in", async () => {
    const result = await run(["keys: { m: { demand: { type: mapping, keys: { b: { demand: { type: string } } } } } }\n", `${TYPES}keys: { m: { demand: { type: box } } }\n`], "m: { a: x, b: y }\n");
    expect(found(result)).toEqual([]);
  });
});

describe("a union of closed types stays a choice", () => {
  const SHAPES = "types:\n  circle: { demand: { type: mapping, seal: closed, keys: { centre: { demand: { type: mapping, seal: closed, keys: { x: { demand: { type: int } } } } } } } }\n  square: { demand: { type: mapping, seal: closed, keys: { centre: { demand: { type: mapping, keys: { y: { demand: { type: int } } } } } } } }\n";
  const USE = "keys: { s: { demand: { type: circle | square } } }\n";

  it("below the top of an alternative too: circle's closed centre does not count square's", async () => {
    expect(found(await run([`${SHAPES}${USE}`], "s: { centre: { x: 1 } }\n"))).toEqual([]);
    expect(found(await run([`${SHAPES.replace("keys: { y:", "seal: closed, keys: { y:")}${USE}`], "s: { centre: { x: 1, y: 2 } }\n"))).toEqual(["type-mismatch /s"]);
  });

  it("the same through `accept`", async () => {
    const schema = "types:\n  a: { demand: { type: mapping, seal: closed, keys: { p: { demand: { type: int } } } } }\n  b: { demand: { type: mapping, seal: closed, keys: { q: { demand: { type: int } } } } }\n  either: { accept: [a, b] }\nkeys: { s: { demand: { type: either } } }\n";
    expect(found(await run([schema], "s: { q: 1 }\n"))).toEqual([]);
    expect(found(await run([schema], "s: { p: 1, q: 1 }\n"))).toEqual(["type-mismatch /s"]);
  });
});

describe("the ways one position is reached", () => {
  it("an alternative that closes a type it names counts that type's keys as its own", async () => {
    const schema = "types:\n  base: { demand: { type: mapping, keys: { id: { demand: { type: int } } } } }\n  circle: { demand: { type: base, seal: closed, keys: { r: { demand: { type: int } } } } }\nkeys: { s: { demand: { type: circle | string } } }\n";
    expect(found(await run([schema], "s: { id: 1, r: 2 }\n"))).toEqual([]);
    expect(found(await run([schema], "s: { id: 1, r: 2, z: 3 }\n"))).toEqual(["type-mismatch /s"]);
  });

  it("one type reached at one position both as an alternative and outright is asked twice, not remembered once", async () => {
    const schema = "types:\n  circle: { demand: { type: mapping, seal: closed, keys: { r: { demand: { type: int } } } } }\n  square: { demand: { type: mapping, seal: closed, keys: { side: { demand: { type: int } } } } }\nkeys: { m: { demand: { type: mapping, keys: { s: { demand: { type: circle | square } } }, values: { type: circle } } } }\n";
    // `values` asks for a circle, so a square that is also a circle has both keys. As an alternative,
    // circle alone refuses `side`; asked outright it counts it. Remembering the first answer would refuse.
    expect(found(await run([schema], "m: { s: { r: 1, side: 2 } }\n"))).toEqual([]);
    expect(found(await run([schema], "m: { s: { r: 1, side: 2, z: 3 } }\n"))).toEqual(["type-mismatch /m/s", "seal-violation /m/s/z"]);
  });

  it("one type offered as an alternative by two layers is asked for each: the later layer counts the key it adds", async () => {
    const core = "types:\n  box: { demand: { type: mapping, seal: closed, keys: { a: { demand: { type: int } } } } }\n  loose: { demand: { type: mapping } }\nkeys: { m: { demand: { type: box | loose } } }\n";
    const house = "keys: { m: { demand: { type: box | string, keys: { b: { demand: { type: int } } } } } }\n";
    expect(found(await run([core, house], "m: { a: 1, b: 2 }\n"))).toEqual([]);
    expect(found(await run([core, house], "m: { a: 1, b: 2, z: 3 }\n"))).toEqual(["type-mismatch /m"]);
  });

  it("the types an ancestor's `accept` offers are counted by the layer that closes", async () => {
    const core = "types:\n  a: { demand: { type: mapping, keys: { p: { demand: { type: int } } } } }\n  b: { demand: { type: mapping, keys: { q: { demand: { type: int } } } } }\n  either: { accept: [a, b] }\nkeys: { s: { demand: { type: either } } }\n";
    const house = "keys: { s: { demand: { seal: closed, keys: { c: { demand: { type: int } } } } } }\n";
    expect(found(await run([core, house], "s: { q: 1, c: 2, z: 3 }\n"))).toEqual(["seal-violation /s/z"]);
  });

  it("the elements of a sequence, through `items` in both layers", async () => {
    const core = "keys: { list: { demand: { type: sequence, items: { type: mapping, keys: { a: { demand: { type: int } } } } } } }\n";
    const house = "keys: { list: { demand: { items: { seal: closed, keys: { b: { demand: { type: int } } } } } } }\n";
    expect(found(await run([core, house], "list: [{ a: 1, b: 2 }, { a: 1, z: 3 }]\n"))).toEqual(["seal-violation /list/1/z"]);
  });

  it("a type that accepts itself ends", async () => {
    const schema = "types: { loop: { accept: [loop], demand: { type: mapping, seal: closed } } }\nkeys: { m: { demand: { type: loop } } }\n";
    expect(found(await run([schema], "m: { z: 1 }\n"))).toContain("seal-violation /m/z");
  });

  /** `length` types, each naming the next; the last declares `a`. A lower layer closes the position. */
  function closedChain(length: number): Promise<{ readonly diagnostics: readonly Diagnostic[] }> {
    const types = Array.from({ length }, (_, i) => `  t${i}: { demand: { type: ${i + 1 < length ? `t${i + 1}` : "mapping, keys: { a: { demand: { type: string } } }"} } }\n`).join("");
    return run([`types:\n${types}keys: { m: { demand: { type: t0 } } }\n`, "keys: { m: { demand: { seal: closed } } }\n"], "m: { a: x, b: y }\n");
  }

  it("the longest chain of types allowed, 64 links, is counted to its end (SPEC.md §7)", async () => {
    expect(found(await closedChain(65))).toEqual(["seal-violation /m/b"]);
  });

  it("a chain of 3,000 types is refused, and asking what it declares does not throw (SPEC.md §7, §16)", async () => {
    const result = await closedChain(3000);
    expect(result.diagnostics.map((d) => d.code)).toEqual(["depth-limit-exceeded", "seal-violation"]);
    expect(result.diagnostics[1]?.pointer).toBe("/m/b");
  }, 60_000);

  it("a reserved key's demand, under `directives:`, counts the layers above it in the same way", async () => {
    const core = "directives: { $version: { demand: { type: mapping, keys: { major: { demand: { type: int } } } } } }\n";
    const house = "directives: { $version: { demand: { seal: closed, keys: { minor: { demand: { type: int } } } } } }\n";
    const result = await run([core, house], "$version: { major: 1, minor: 2, patch: 3 }\n");
    expect(result.diagnostics.map((d) => d.code)).toEqual(["seal-violation"]);
    expect(result.diagnostics[0]?.message).toContain("'patch'");
  });
});

describe("what does not declare a key", () => {
  it("a nested `delegate` with no demand is a grant, not a key: the generated type leaves it out as well", async () => {
    const result = await run(["keys: { m: { demand: { type: mapping, seal: closed, keys: { a: { delegate: allow } } } } }\n"], "m: { a: { z: 1 } }\n");
    expect(found(result)).toEqual(["seal-violation /m/a"]);
  });
});

// --- the same question, asked of the type generator's walk -------------------

/** A position and the body of each named type it mentions. Every type here is a single reference at depth 0. */
function bodies(position: AccumulatedPosition, tree: AccumulatedTree): readonly AccumulatedPosition[] {
  const { type } = position;
  if (type === undefined || type === "empty" || type.kind !== "ref") {
    return [position];
  }
  const body = type.declarations.length > 1 ? tree.intersections.get(intersectionKeyOf(type.declarations))?.body : tree.declarations.find((entry) => entry.declaration === type.declarations[0])?.body;
  if (body === undefined) {
    throw new Error("a reference with no body");
  }
  return [position, ...bodies(body, tree)];
}

function undeclared(positions: readonly AccumulatedPosition[], value: Node, pointer: string, tree: AccumulatedTree, into: Set<string>): void {
  if (value.type !== "mapping") {
    return;
  }
  const here = positions.flatMap((position) => bodies(position, tree));
  for (const [name, child] of value.entries) {
    if (here.some((position) => position.seal === "closed") && !here.some((position) => position.keys.has(name))) {
      into.add(`${pointer}/${name}`);
    }
    const below = here.flatMap((position) => position.keys.get(name)?.position ?? position.values ?? []);
    undeclared(below, child, `${pointer}/${name}`, tree, into);
  }
}

describe("compared with the type generator's accumulation, over generated chains", () => {
  /** mulberry32: a fixed seed, so a failure names a trial that can be run again. */
  function random(seed: number): () => number {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it("150 chains of three schemas: for every prefix, refused is what the prefix closes and does not declare", async () => {
    const next = random(20270102);
    const chance = (p: number): boolean => next() < p;
    const NAMES = ["a", "b", "c", "d"];

    /** Type `t0` may be named anywhere but inside `t0`, and `t1` nowhere inside either, so nothing recurses. */
    function demand(depth: number, types: readonly string[]): string {
      const parts: string[] = [];
      const type = types[Math.floor(next() * types.length * 2)];
      if (type !== undefined) parts.push(`type: ${type}`);
      if (chance(0.3)) parts.push("seal: closed");
      if (depth > 0) {
        if (chance(0.7)) parts.push(`keys: ${keys(depth - 1, types)}`);
        if (chance(0.25)) parts.push(`values: ${demand(depth - 1, types)}`);
      }
      return `{ ${parts.join(", ")} }`;
    }
    function keys(depth: number, types: readonly string[]): string {
      return `{ ${NAMES.filter(() => chance(0.4)).map((name) => `${name}: { demand: ${demand(depth, types)} }`).join(", ")} }`;
    }
    function schema(index: number): string {
      // The root declares both types, so a name always resolves; a later layer may narrow either.
      const types = ["t0", "t1"].filter(() => index === 0 || chance(0.4)).map((name) => `${name}: { demand: ${demand(1, name === "t1" ? ["t0"] : [])} }`);
      return [`types: { ${types.join(", ")} }`, ...(chance(0.25) ? ["seal: closed"] : []), `keys: ${keys(2, ["t0", "t1"])}`, ""].join("\n");
    }
    function value(depth: number): string {
      return depth === 0 ? "{}" : `{ ${NAMES.filter(() => chance(0.4)).map((name) => `${name}: ${value(depth - 1)}`).join(", ")} }`;
    }

    let refusedTrials = 0;
    let acceptedTrials = 0;
    for (let trial = 0; trial < 150; trial++) {
      const schemas = [schema(0), schema(1), schema(2)];
      const config = `${NAMES.filter(() => chance(0.5)).map((name) => `${name}: ${value(3)}`).join("\n")}\n`;
      const { configuration, diagnostics } = await run(schemas, config);
      const layers = configuration.layers.filter((layer) => layer.role === "schema");
      const expected = new Set<string>();
      for (let length = 1; length <= layers.length; length++) {
        const { tree } = accumulate(layers.slice(0, length));
        undeclared([tree.root], configuration.tree, "", tree, expected);
      }
      const shown = `trial ${trial}\n${schemas.join("---\n")}---\n${config}`;
      expect(diagnostics.filter((d) => d.code !== "seal-violation"), shown).toEqual([]);
      expect([...new Set(diagnostics.map((d) => d.pointer))].sort(), shown).toEqual([...expected].sort());
      if (expected.size > 0) refusedTrials++;
      else acceptedTrials++;
    }
    // Both answers have to be common, or the comparison says little.
    expect(Math.min(refusedTrials, acceptedTrials)).toBeGreaterThan(20);
  }, 60_000);
});
