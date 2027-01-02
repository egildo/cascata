/**
 * One question put to `load()`, `validate()` and `generateTypes()` at once: what do they say of this chain of schemas, and
 * of a configuration under it? A schema one of them refuses, all of them refuse, for the same reasons.
 */
import { expect } from "vitest";
import { generateTypes, load, merge, resolve, validate, type Diagnostic } from "../../src/index.js";
import { createMemoryHost } from "../../src/host/memory.js";

const place = (d: Diagnostic): string => `${d.code} ${d.demand?.pointer} @${d.pedigreePosition}`;

/** What the three calls say of a chain of schemas, root first, and of a configuration that names the last of them. */
export async function ask(schemas: readonly string[], config: string): Promise<{ readonly load: readonly string[]; readonly validate: readonly string[]; readonly generateTypes: readonly string[] }> {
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
export async function refused(schemas: readonly string[], config: string, ...reasons: readonly string[]): Promise<void> {
  const expected = ["refused", ...reasons];
  expect(await ask(schemas, config)).toEqual({ load: expected, validate: expected, generateTypes: expected });
}

/** The schema is sound, and the configuration is answered as given. */
export async function sound(schemas: readonly string[], config: string, ...answer: readonly string[]): Promise<void> {
  expect(await ask(schemas, config)).toEqual({ load: answer, validate: answer, generateTypes: ["ok"] });
}
