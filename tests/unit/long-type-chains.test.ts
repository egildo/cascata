/**
 * A long chain of named types -- SPEC.md §7, §16; the owner's ruling of 2027-01-02.
 *
 * `T0: { demand: { type: T1 } }`, `T1: { demand: { type: T2 } }` and so on is no cycle, and §7 never refused it. Two
 * things went wrong with a long one. Past 64 links the value walk stopped and said nothing, so a wrong value was
 * accepted; and past a few thousand the cycle check, which recursed, threw `RangeError`, where §16 lets nothing about
 * the state of the world throw. A chain of more than 64 links is now refused at the schema, `depth-limit-exceeded`.
 *
 * A **link** is one named type naming another, through `type` or `accept`. So 65 types in a row are 64 links, the most
 * there may be. The numbers below are written out, never imported from the code they judge.
 */
import { describe, expect, it } from "vitest";
import { generateTypes, load, merge, resolve, validate, type Diagnostic } from "../../src/index.js";
import { createMemoryHost } from "../../src/host/memory.js";

interface Answer {
  readonly ok: boolean;
  readonly diagnostics: readonly Diagnostic[];
}

/** What each of the three calls says of one chain of schemas, root first, and a configuration that names the last of them. */
async function answers(schemas: readonly string[], config: string): Promise<{ readonly load: Answer; readonly validate: Answer; readonly generateTypes: Answer }> {
  const files: Record<string, string> = { "/v/config.yaml": `$schema: ./${schemas.length - 1}.yaml\n${config}` };
  schemas.forEach((schema, index) => {
    files[`/v/${index}.yaml`] = index === 0 ? schema : `$adopts: ./${index - 1}.yaml\n${schema}`;
  });
  const options = { host: createMemoryHost({ files }), sandboxRoot: "/v" };
  const resolved = await resolve("/v/config.yaml", options);
  if (!resolved.ok) {
    throw new Error(resolved.diagnostics.map((d) => d.message).join("\n"));
  }
  const merged = merge(resolved);
  if (!merged.ok) {
    throw new Error(merged.diagnostics.map((d) => d.message).join("\n"));
  }
  return { load: await load("/v/config.yaml", options), validate: validate(merged.configuration), generateTypes: await generateTypes(`/v/${schemas.length - 1}.yaml`, options) };
}

/** `count` entries of a `types:` section, `<prefix>0` naming `<prefix>1` and so on; the last demands `last`. */
function chain(prefix: string, count: number, last: string): readonly string[] {
  return Array.from({ length: count }, (_, i) => `  ${prefix}${i}: { demand: { type: ${i + 1 < count ? `${prefix}${i + 1}` : last} } }\n`);
}

const schema = (entries: readonly string[], type: string): string => `types:\n${entries.join("")}keys: { k: { demand: { type: ${type} } } }\n`;

const codes = (answer: Answer): readonly string[] => answer.diagnostics.map((d) => d.code);
const places = (answer: Answer): readonly string[] => answer.diagnostics.map((d) => `${d.code} ${d.demand?.pointer}`);

describe("a chain of 20,000 named types is answered, not thrown (SPEC.md §16)", () => {
  const entries = chain("t", 20_000, "int");
  it.each([
    ["first to last", entries],
    ["last to first", [...entries].reverse()],
  ])("declared %s, by load(), validate() and generateTypes() alike", async (_, declared) => {
    const result = await answers([schema(declared, "t0")], "k: 1\n");
    for (const answer of [result.load, result.validate, result.generateTypes]) {
      expect(answer.ok).toBe(false);
      // One chain, one diagnostic: at the type whose chain is the first to be one link too long, counted from the end.
      expect(places(answer)).toEqual(["depth-limit-exceeded /types/t19934"]);
    }
  }, 60_000);

  it("a cycle of 20,000 types is still a cycle, reported once and as nothing else", async () => {
    const result = await answers([schema(chain("t", 20_000, "t0"), "t0")], "k: 1\n");
    for (const answer of [result.load, result.validate, result.generateTypes]) {
      expect(codes(answer)).toEqual(["unresolvable-type-cycle"]);
    }
  }, 60_000);
});

describe("the limit is 64 links between named types", () => {
  it("65 types, 64 links: followed to the end, so a right value passes and a wrong one is refused", async () => {
    const declared = schema(chain("t", 65, "int"), "t0");
    const right = await answers([declared], "k: 1\n");
    expect([right.load.ok, right.validate.ok, right.generateTypes.ok]).toEqual([true, true, true]);
    const wrong = await answers([declared], "k: hello\n");
    expect(places(wrong.load)).toEqual(["type-mismatch /types/t64/demand/type"]);
  });

  it.each(["k: 1\n", "k: hello\n"])("66 types, 65 links: refused whatever the value (%j)", async (config) => {
    const result = await answers([schema(chain("t", 66, "int"), "t0")], config);
    for (const answer of [result.load, result.validate, result.generateTypes]) {
      expect(places(answer)).toEqual(["depth-limit-exceeded /types/t0"]);
    }
  });

  it("the message names both ends of the chain, and the second is pointed at", async () => {
    const result = await answers([schema(chain("t", 70, "int"), "t0")], "k: 1\n");
    const [diagnostic] = result.load.diagnostics;
    expect(diagnostic?.message).toContain("'t4'");
    expect(diagnostic?.message).toContain("'t69'");
    expect(diagnostic?.message).toContain("64");
    // `types:` is line 1, so `t<n>` is on line n + 2.
    expect(diagnostic?.primary.line).toBe(6);
    expect(diagnostic?.related.map((r) => r.span.line)).toEqual([71]);
  });

  it("the schema is refused even where no key uses the chain, as it is for a cycle", async () => {
    const result = await answers([schema(chain("t", 66, "int"), "int")], "k: 1\n");
    expect(places(result.load)).toEqual(["depth-limit-exceeded /types/t0"]);
  });

  it("two chains, two diagnostics", async () => {
    const result = await answers([schema([...chain("a", 66, "int"), ...chain("b", 66, "int")], "a0")], "k: 1\n");
    expect(places(result.load)).toEqual(["depth-limit-exceeded /types/a0", "depth-limit-exceeded /types/b0"]);
  });
});

describe("what counts as a link", () => {
  const split = (link: string): string => schema([...chain("a", 33, link), ...chain("b", 33, "int")], "a0");

  it("one alternative of a union does, and so does an array of a named type", async () => {
    expect(places((await answers([split("bool | b0")], "k: 1\n")).load)).toEqual(["depth-limit-exceeded /types/a0"]);
    expect(codes((await answers([split("'b0[]'")], "k: [1]\n")).load)).toEqual(["depth-limit-exceeded"]);
  });

  it("a name in a type's own `accept` does", async () => {
    const entries = [...chain("a", 32, "a32"), "  a32: { accept: [b0] }\n", ...chain("b", 33, "int")];
    expect(places((await answers([schema(entries, "a0")], "k: 1\n")).load)).toEqual(["depth-limit-exceeded /types/a0"]);
  });

  it.each(["a", "z"])("the longest way through counts, where a type names two others (the short one is '%s')", async (short) => {
    const entries = [`  s: { demand: { type: ${short} | t0 } }\n`, `  ${short}: { demand: { type: bool } }\n`, ...chain("t", 65, "int")];
    expect(places((await answers([schema(entries, "s")], "k: 1\n")).load)).toEqual(["depth-limit-exceeded /types/s"]);
  });

  it("a name reached through `keys`, `items` or `values` does not: the count starts again a level down", async () => {
    const through = (structure: string): string => schema([...chain("a", 40, "a40"), `  a40: { demand: { ${structure} } }\n`, ...chain("b", 40, "int")], "a0");
    const inKeys = through("type: mapping, keys: { c: { demand: { type: b0 } } }");
    const inItems = through("type: sequence, items: { type: b0 }");
    const inValues = through("type: mapping, values: { type: b0 }");
    expect((await answers([inKeys], "k: { c: 1 }\n")).load.ok).toBe(true);
    expect((await answers([inItems], "k: [1]\n")).load.ok).toBe(true);
    expect((await answers([inValues], "k: { c: 1 }\n")).load.ok).toBe(true);
    // And each is followed to its end.
    expect(codes((await answers([inKeys], "k: { c: x }\n")).load)).toEqual(["type-mismatch"]);
    expect(codes((await answers([inItems], "k: [x]\n")).load)).toEqual(["type-mismatch"]);
    expect(codes((await answers([inValues], "k: { c: x }\n")).load)).toEqual(["type-mismatch"]);
  });
});

describe("a chain over several schemas", () => {
  const root = `types:\n${chain("a", 33, "int").join("")}`;

  it("is counted across them", async () => {
    const result = await answers([root, schema(chain("b", 33, "a0"), "b0")], "k: 1\n");
    expect(places(result.load)).toEqual(["depth-limit-exceeded /types/b0"]);
    expect(places(result.generateTypes)).toEqual(["depth-limit-exceeded /types/b0"]);
  });

  it("through a qualified name too", async () => {
    const result = await answers([`$id: x/core\n${root}`, schema(chain("b", 33, "core/a0"), "b0")], "k: 1\n");
    expect(places(result.load)).toEqual(["depth-limit-exceeded /types/b0"]);
  });

  it("follows the declaration nearest the layer that names it (SPEC.md §7): a redeclared type can cut a chain short", async () => {
    const result = await answers([root, schema([...chain("b", 33, "a0"), "  a0: { demand: { type: int, min: 1 } }\n"], "b0")], "k: 1\n");
    expect(result.load.ok).toBe(true);
    expect(result.generateTypes.ok).toBe(true);
  });

  it("and never lengthens a chain of the schema above, whose names it cannot reach", async () => {
    // Below, `a0` is 64 links from the end. Above, `top` still names the `a0` beside it, one link from the end.
    const result = await answers(["types: { a0: { demand: { type: int } }, top: { demand: { type: a0 } } }\n", schema(["  a0: { demand: { type: t0 } }\n", ...chain("t", 64, "int")], "a0")], "k: 1\n");
    expect(result.load.ok).toBe(true);
    expect(result.generateTypes.ok).toBe(true);
  });

  it("or make one too long, for the lower schema alone", async () => {
    const result = await answers(["types: { a0: { demand: { type: int } }, top: { demand: { type: a0 } } }\n", schema(["  a0: { demand: { type: t0 } }\n", ...chain("t", 65, "int")], "a0")], "k: 1\n");
    expect(result.load.diagnostics.map((d) => `${d.code} ${d.demand?.pointer} ${d.pedigreePosition}`)).toEqual(["depth-limit-exceeded /types/a0 1"]);
  });
});

describe("cycles are refused as they were", () => {
  it("a cycle longer than the limit is a cycle, not a chain", async () => {
    const result = await answers([schema(chain("t", 100, "t0"), "t0")], "k: 1\n");
    expect(codes(result.load)).toEqual(["unresolvable-type-cycle"]);
  });

  it("a chain that ends in a cycle has no length of its own", async () => {
    const result = await answers([schema([...chain("t", 100, "loop"), "  loop: { demand: { type: loop } }\n"], "t0")], "k: 1\n");
    expect(new Set(codes(result.load))).toEqual(new Set(["unresolvable-type-cycle"]));
  });

  it("a type close to a cycle still reports it, by its own way there; one inside it does not report it again", async () => {
    const result = await answers([schema(["  a: { demand: { type: b } }\n", "  b: { demand: { type: c } }\n", "  c: { demand: { type: c } }\n"], "a")], "k: 1\n");
    expect(result.load.diagnostics.map((d) => d.message.replace(/^.*through: | \(.*$/g, ""))).toEqual(["a -> b -> c -> c", "b -> c -> c"]);
  });

  it.each([
    ["first to last", false],
    ["last to first", true],
  ])("20,000 types that lead to a cycle, declared %s: the cycle is not reported again from each of them", async (_, reverse) => {
    const entries = chain("t", 20_000, "t19999");
    const result = await answers([schema(reverse ? [...entries].reverse() : entries, "t0")], "k: 1\n");
    for (const answer of [result.load, result.validate, result.generateTypes]) {
      expect(new Set(codes(answer))).toEqual(new Set(["unresolvable-type-cycle"]));
      expect(answer.diagnostics.length).toBeLessThan(200);
    }
  }, 60_000);

  it("a cycle and a long chain beside it are two refusals", async () => {
    const result = await answers([schema([...chain("t", 66, "int"), "  loop: { demand: { type: loop } }\n"], "t0")], "k: 1\n");
    expect([...codes(result.load)].sort()).toEqual(["depth-limit-exceeded", "unresolvable-type-cycle"]);
  });
});
