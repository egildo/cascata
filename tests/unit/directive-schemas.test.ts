/**
 * A schema's own `directives:` is read as its `keys:` are -- SPEC.md §5.2, §9; v0.7 FR-011, FR-012; v1.1 FR-030.
 *
 * Two gaps, both older than v1.18.2. An `accept` under `directives:` could widen, and a name only a schema below declares
 * went unnoticed, because the pass that asks about both walked `keys:` alone. And every fault in a directive's demand was
 * found while checking a value, so `generateTypes()`, which has none, generated types from a schema `load()` refuses.
 */
import { describe, it } from "vitest";
import { refused, sound } from "./three-answers.js";

const version = (demand: string): string => `directives: { $version: { demand: ${demand} } }\n`;

describe("a fault in a directive's demand is refused as the same one under `keys:` is (v0.7 FR-012)", () => {
  const types = "types: { R: { accept: [int] }, N: { demand: { type: int } } }\n";
  const faults: readonly (readonly [fault: string, demand: string, code: string, where: string])[] = [
    ["an `accept` that selects what the type does not accept", "{ type: R, accept: [string] }", "type-accept-widened", "/accept"],
    ["an `accept` on a type that declares none", "{ type: N, accept: [int] }", "type-accept-widened", "/accept"],
    ["a widened `accept` a level down", "{ type: mapping, keys: { c: { demand: { type: R, accept: [string] } } } }", "type-accept-widened", "/keys/c/demand/accept"],
    ["a type name declared nowhere", "{ type: nowhere }", "unknown-type-name", "/type"],
    ["a qualifier no document carries", "{ type: other/N }", "unknown-type-name", "/type"],
    ["a misspelled rule", "{ type: int, mim: 3 }", "unknown-demand-keyword", "/mim"],
    ["a misspelled rule a level down", "{ type: sequence, items: { type: int, mim: 3 } }", "unknown-demand-keyword", "/items/mim"],
    ["a value of the wrong kind", "{ type: int, min: ten }", "malformed-demand-value", "/min"],
    ["a type expression that does not parse", "{ type: 'int |' }", "malformed-type-expression", "/type"],
  ];

  // The configuration has neither `$version` nor `k`: the fault is the schema's, and no value is needed to find it.
  it.each(faults)("%s", async (_, demand, code, where) => {
    await refused([`${types}${version(demand)}`], "other: 1\n", `${code} /directives/$version/demand${where} @0`);
    await refused([`${types}keys: { k: { demand: ${demand} } }\n`], "other: 1\n", `${code} /keys/k/demand${where} @0`);
  });

  it("whatever the configuration's own directive is", async () => {
    await refused([`${types}${version("{ type: R, accept: [string] }")}`], "$version: x\n", "type-accept-widened /directives/$version/demand/accept @0");
    await refused([`${types}${version("{ type: nowhere }")}`], "$version: x\n", "unknown-type-name /directives/$version/demand/type @0");
  });

  it("a type only a schema below declares", async () => {
    await refused([version("{ type: low }"), "types: { low: { demand: { type: int } } }\n"], "$version: x\n", "unknown-type-name /directives/$version/demand/type @0");
  });

  it("at the schema that wrote it, and every one of them once, in the order of the names", async () => {
    await refused(
      [types, "directives: { $version: { demand: { type: R, accept: [string], mim: 3 } }, $id: { demand: { type: nowhere } } }\n"],
      "other: 1\n",
      "unknown-type-name /directives/$id/demand/type @1",
      "unknown-demand-keyword /directives/$version/demand/mim @1",
      "type-accept-widened /directives/$version/demand/accept @1",
    );
  });

  it("a directive that is none of the six (v0.7 FR-011)", async () => {
    await refused(["directives: { $nope: { demand: { type: int } } }\n"], "k: 1\n", "unknown-directive-key /directives/$nope @0");
  });
});

describe("what a directive's schema may say, it still may", () => {
  const schema = `types: { R: { accept: [int, string] } }\n${version("{ type: R, accept: [int], min: 3 }")}`;

  it("an `accept` that narrows is sound, and holds", async () => {
    await sound([schema], "$version: 5\n", "ok");
    await sound([schema], "$version: x\n", "refused", "type-mismatch /types/R/accept @0");
  });

  it("a configuration's directive that breaks a sound rule is the configuration's fault, and no reason to refuse types", async () => {
    await sound([schema], "$version: 1\n", "refused", "range-violated /directives/$version/demand/min @0");
  });

  it("`provide`, `cascade`, `final` and `delegate` beside the demand are accepted and do nothing (v0.7 FR-012)", async () => {
    await sound(["directives: { $version: { demand: { type: int }, provide: 9, cascade: replace, final: true, delegate: allow } }\n"], "$version: 2\n", "ok");
  });

  it("a configuration's own `directives:` is data, and is not read (v0.7 FR-014)", async () => {
    await sound(["keys: { k: { demand: { type: int } } }\n"], "k: 1\ndirectives: { $nope: { demand: { mim: 3 } } }\n", "ok");
  });
});
