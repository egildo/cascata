/**
 * What is refused inside `types:` -- SPEC.md §5.2, §7; v0.5 FR-008, FR-009, FR-013, FR-019.
 *
 * Two faults, both older than v1.18.2, and both let any value through without a word. The cycle check looked each name
 * up once for the whole pedigree, at its first declaration, and knew no qualified name, where a name means the
 * **nearest declaration at or above the layer that writes it**: so a cycle a lower schema closed was not seen. And the
 * names and the `accept` a type's own definition writes were never checked at all, only those under `keys:`.
 *
 * A third, found while mending those: the *words* of a type's own demand were not checked either, so a misspelled rule was
 * dropped without a word, where SPEC.md §9's list is closed (v0.4 FR-005, FR-007, FR-009) and the same line under `keys:`, and
 * the meta-schema, refuse it.
 *
 * Each refusal is asked of `load()`, `validate()` and `generateTypes()`: one schema, one answer.
 */
import { describe, expect, it } from "vitest";
import { generateTypes, load, merge, resolve, validate, type Diagnostic } from "../../src/index.js";
import { createMemoryHost } from "../../src/host/memory.js";

const place = (d: Diagnostic): string => `${d.code} ${d.demand?.pointer} @${d.pedigreePosition}`;

/** What the three calls say of a chain of schemas, root first, and of a configuration that names the last of them. */
async function ask(schemas: readonly string[], config: string): Promise<{ readonly load: readonly string[]; readonly validate: readonly string[]; readonly generateTypes: readonly string[] }> {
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
  const told = (answer: { readonly ok: boolean; readonly diagnostics: readonly Diagnostic[] }): readonly string[] => [answer.ok ? "ok" : "refused", ...answer.diagnostics.map(place)];
  return { load: told(await load("/v/config.yaml", options)), validate: told(validate(merged.configuration)), generateTypes: told(await generateTypes(`/v/${schemas.length - 1}.yaml`, options)) };
}

/** All three refuse the schema, for exactly these reasons. */
async function refused(schemas: readonly string[], config: string, ...reasons: readonly string[]): Promise<void> {
  const expected = ["refused", ...reasons];
  expect(await ask(schemas, config)).toEqual({ load: expected, validate: expected, generateTypes: expected });
}

/** The schema is sound, and the configuration is answered as given. */
async function sound(schemas: readonly string[], config: string, ...answer: readonly string[]): Promise<void> {
  expect(await ask(schemas, config)).toEqual({ load: answer, validate: answer, generateTypes: ["ok"] });
}

const key = (type: string): string => `keys: { k: { demand: { type: ${type} } } }\n`;

describe("a cycle is found where names really lead: the nearest declaration at or above (SPEC.md §7)", () => {
  const ints = "types: { A: { demand: { type: int } }, B: { demand: { type: int } } }\n";

  it.each(["k: hello\n", "k: 5\n"])("a lower schema redeclares a type by its own name (%j)", async (config) => {
    await refused([ints, `types: { A: { demand: { type: A, min: 3 } } }\n${key("A")}`], config, "unresolvable-type-cycle /types/A @1");
  });

  it("through the type's own `accept` too", async () => {
    await refused([ints, `types: { A: { accept: [A] } }\n${key("A")}`], "k: hello\n", "unresolvable-type-cycle /types/A @1");
  });

  it("a lower schema redeclares two types to name each other: one cycle, one diagnostic", async () => {
    await refused([ints, `types: { A: { demand: { type: B } }, B: { demand: { type: A } } }\n${key("A")}`], "k: hello\n", "unresolvable-type-cycle /types/A @1");
  });

  it("in a schema in the middle, whatever the one below it says", async () => {
    await refused([ints, `types: { A: { demand: { type: A } } }\n${key("A")}`, "types: { A: { demand: { type: int } } }\n"], "k: hello\n", "unresolvable-type-cycle /types/A @1");
  });

  it("a qualified name that leads back to its own document", async () => {
    await refused([`$id: x/core\ntypes: { A: { demand: { type: core/A } } }\n${key("A")}`], "k: hello\n", "unresolvable-type-cycle /types/A @0");
    await refused([`$id: x/core\ntypes: { A: { demand: { type: core/B } }, B: { demand: { type: A } } }\n${key("A")}`], "k: hello\n", "unresolvable-type-cycle /types/A @0");
  });

  it("the message names the way round", async () => {
    const files = { "/v/c.yaml": "$schema: ./1.yaml\nk: 1\n", "/v/0.yaml": ints, "/v/1.yaml": "$adopts: ./0.yaml\ntypes: { A: { demand: { type: B } }, B: { demand: { type: A } } }\n" };
    const result = await load("/v/c.yaml", { host: createMemoryHost({ files }), sandboxRoot: "/v" });
    expect(result.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining("A -> B -> A")]);
  });
});

describe("what looks like a cycle by name and is none", () => {
  it("a qualified name reaches the declaration above, and narrows it", async () => {
    const schemas = ["$id: x/core\ntypes: { A: { demand: { type: int } } }\n", `$id: x/house\ntypes: { A: { demand: { type: core/A, min: 3 } } }\n${key("A")}`];
    await sound(schemas, "k: 5\n", "ok");
    await sound(schemas, "k: 1\n", "refused", "range-violated /types/A/demand/min @1");
    await sound(schemas, "k: hello\n", "refused", "type-mismatch /types/A/demand/type @0");
  });

  it("a lower type names one above, which names the lower one's namesake beside itself", async () => {
    const schemas = ["types: { A: { demand: { type: B } }, B: { demand: { type: int } } }\n", `types: { B: { demand: { type: A } } }\n${key("B")}`];
    await sound(schemas, "k: 5\n", "ok");
    await sound(schemas, "k: hello\n", "refused", "type-mismatch /types/B/demand/type @0");
  });

  it("a redeclared type that reaches itself through a level of the value (SPEC.md §7: guarded)", async () => {
    await sound(["types: { A: { demand: { type: int } } }\n", `types: { A: { demand: { type: mapping, values: { type: A } } } }\n${key("A")}`], "k: { a: { b: {} } }\n", "ok");
  });
});

describe("a type name written inside a type is checked as one under `keys:` is (v0.5 FR-008)", () => {
  it.each([
    ["in its `type`", "{ demand: { type: nowhere } }", "/types/T/demand/type", "hello"],
    ["as one alternative of a union", "{ demand: { type: int | nowhere } }", "/types/T/demand/type", "1"],
    ["under `keys`", "{ demand: { type: mapping, keys: { c: { demand: { type: nowhere } } } } }", "/types/T/demand/keys/c/demand/type", "{ c: hello }"],
    ["under `items`", "{ demand: { type: sequence, items: { type: nowhere } } }", "/types/T/demand/items/type", "[hello]"],
    ["under `values`", "{ demand: { type: mapping, values: { type: nowhere } } }", "/types/T/demand/values/type", "{ c: hello }"],
    ["in its own `accept`", "{ accept: [int, nowhere] }", "/types/T/accept", "1"],
    ["in its own `accept`, which takes names and not expressions", "{ accept: [int, 'int[]'] }", "/types/T/accept", "1"],
  ])("declared nowhere, %s", async (_, type, pointer, value) => {
    await refused([`types: { T: ${type} }\n${key("T")}`], `k: ${value}\n`, `unknown-type-name ${pointer} @0`);
  });

  it("declared only by a schema below, which the one above cannot reach", async () => {
    const below = "types: { low: { demand: { type: int } } }\n";
    await refused([`types: { T: { demand: { type: low } } }\n${key("T")}`, below], "k: hello\n", "unknown-type-name /types/T/demand/type @0");
    await refused([`types: { T: { accept: [low, string] } }\n${key("T")}`, below], "k: hello\n", "unknown-type-name /types/T/accept @0");
    // This was called a cycle, because by name alone it is one. It is refused still, for what is wrong with it.
    await refused([`types: { T: { demand: { type: low } } }\n${key("T")}`, "types: { low: { demand: { type: T } } }\n"], "k: hello\n", "unknown-type-name /types/T/demand/type @0");
  });

  it("under a qualifier no document above carries", async () => {
    await refused([`$id: x/core\ntypes: { A: { demand: { type: int } }, T: { demand: { type: other/A } } }\n${key("T")}`], "k: hello\n", "unknown-type-name /types/T/demand/type @0");
  });

  it("though no key uses the type", async () => {
    await refused(["types: { T: { demand: { type: nowhere } } }\n"], "k: hello\n", "unknown-type-name /types/T/demand/type @0");
  });

  it("once for each place that writes it, and under `keys:` once still", async () => {
    await refused(["types: { T: { demand: { type: nowhere } }, U: { demand: { type: nowhere } } }\nkeys: { k: { demand: { type: nowhere } } }\n"], "k: hello\n", "unknown-type-name /keys/k/demand/type @0", "unknown-type-name /types/T/demand/type @0", "unknown-type-name /types/U/demand/type @0");
  });
});

describe("an `accept` written inside a type may only select (SPEC.md §5.2; v0.5 FR-013)", () => {
  it("something the named type does not accept is refused", async () => {
    await refused([`types: { R: { accept: [int] }, T: { demand: { type: R, accept: [string] } } }\n${key("T")}`], "k: hello\n", "type-accept-widened /types/T/demand/accept @0");
  });

  it("a level down as well", async () => {
    await refused([`types: { R: { accept: [int] }, T: { demand: { type: mapping, keys: { c: { demand: { type: R, accept: [string] } } } } } }\n${key("T")}`], "k: { c: hello }\n", "type-accept-widened /types/T/demand/keys/c/demand/accept @0");
  });

  it("anything at all is, where the named type declares no `accept`", async () => {
    await refused([`types: { R: { demand: { type: int } }, T: { demand: { type: R, accept: [string] } } }\n${key("T")}`], "k: 1\n", "type-accept-widened /types/T/demand/accept @0");
  });

  it("the set is the nearest declaration's: what the schema above accepted may be gone below", async () => {
    const root = "types: { R: { accept: [int, string] }, T: { demand: { type: R, accept: [string] } } }\n";
    await sound([`${root}${key("T")}`], "k: hello\n", "ok");
    await sound([`${root}${key("T")}`], "k: 1\n", "refused", "type-mismatch /types/R/accept @0");
    await refused([root, `types: { R: { accept: [int] }, T: { demand: { type: R, accept: [string] } } }\n${key("T")}`], "k: hello\n", "type-accept-widened /types/T/demand/accept @1");
  });
});

describe("the rules inside a type are checked as those under `keys:` are (SPEC.md §9: the list is closed)", () => {
  const faults: readonly (readonly [fault: string, demand: string, value: string, code: string, where: string])[] = [
    ["a misspelled rule", "{ type: int, mim: 3 }", "1", "unknown-demand-keyword", "/mim"],
    ["a rule that belongs to a key", "{ type: int, provide: 3 }", "1", "unknown-demand-keyword", "/provide"],
    ["a value of the wrong kind", "{ type: int, min: ten }", "1", "malformed-demand-value", "/min"],
    ["a pattern that does not compile", "{ type: string, pattern: '(' }", "hello", "malformed-demand-value", "/pattern"],
    ["a type expression that does not parse", "{ type: 'int |' }", "1", "malformed-type-expression", "/type"],
    ["a misspelled rule under `keys`", "{ type: mapping, keys: { c: { demand: { type: int, mim: 3 } } } }", "{ c: 1 }", "unknown-demand-keyword", "/keys/c/demand/mim"],
    ["a misspelled `demand` under `keys`", "{ type: mapping, keys: { c: { demnd: { type: int } } } }", "{ c: 1 }", "unknown-key-vocabulary-keyword", "/keys/c/demnd"],
    ["a misspelled rule under `items`", "{ type: sequence, items: { type: int, mim: 3 } }", "[1]", "unknown-demand-keyword", "/items/mim"],
    ["a misspelled rule under `values`", "{ type: mapping, values: { type: int, mim: 3 } }", "{ c: 1 }", "unknown-demand-keyword", "/values/mim"],
  ];

  it.each(faults)("%s", async (_, demand, value, code, where) => {
    await refused([`types: { T: { demand: ${demand} } }\n${key("T")}`], `k: ${value}\n`, `${code} /types/T/demand${where} @0`);
    // The same line where it has always been refused: one rule, one answer.
    await refused([`keys: { k: { demand: ${demand} } }\n`], `k: ${value}\n`, `${code} /keys/k/demand${where} @0`);
  });

  it("though no key uses the type, and though a schema below declares it again", async () => {
    const wrong = "types: { T: { demand: { type: int, mim: 3 } } }\n";
    await refused([wrong], "k: 1\n", "unknown-demand-keyword /types/T/demand/mim @0");
    await refused([wrong, `types: { T: { demand: { type: int } } }\n${key("T")}`], "k: 1\n", "unknown-demand-keyword /types/T/demand/mim @0");
  });

  it("at the schema that wrote it", async () => {
    await refused(["types: { T: { demand: { type: int } } }\n", `types: { T: { demand: { type: int, mim: 3 } } }\n${key("T")}`], "k: 1\n", "unknown-demand-keyword /types/T/demand/mim @1");
  });

  it("every one of them, once each", async () => {
    await refused([`types: { T: { demand: { type: int, mim: 3, max: ten } }, U: { demand: { type: int, mim: 3 } } }\n${key("T")}`], "k: 1\n", "unknown-demand-keyword /types/T/demand/mim @0", "malformed-demand-value /types/T/demand/max @0", "unknown-demand-keyword /types/U/demand/mim @0");
  });

  it("a type that uses every rule as it is meant is sound, and its rules hold", async () => {
    const schema = "types: { T: { demand: { type: mapping, required: true, seal: closed, keys: { n: { demand: { type: int, min: 1, max: 9, enum: [1, 5] } }, s: { demand: { type: string, minLength: 2, maxLength: 4, pattern: '^a' } }, l: { demand: { type: sequence, items: { type: int } } }, m: { demand: { type: mapping, values: { type: int } } } } } } }\n";
    await sound([`${schema}${key("T")}`], "k: { n: 5, s: abc, l: [1], m: { x: 1 } }\n", "ok");
    await sound([`${schema}${key("T")}`], "k: { n: 5, s: xbc }\n", "refused", "pattern-mismatch /types/T/demand/keys/s/demand/pattern @0");
  });

  it("a configuration's own `types:` is data, and is not read (v0.5 FR-004)", async () => {
    await sound(["keys: { k: { demand: { type: int } } }\n"], "k: 1\ntypes: { T: { demand: { type: int, mim: 3 } } }\n", "ok");
  });
});
