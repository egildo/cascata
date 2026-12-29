/** `@stenographers/yaml` ships no types of its own: its writer is the contract's, with every feature. */
declare module "@stenographers/yaml/writer" {
  import type { Refusal, WriterDocument } from "@stenographers/stenography";
  export function yamlWriter(): { open(bytes: Uint8Array): Refusal | { readonly ok: true; readonly document: Required<WriterDocument> } };
}
