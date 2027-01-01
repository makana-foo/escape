# Embed the library

Use the Blood package `escape` and the `escape` namespace. Pass a definition as text, a name for the root environment, a JSON execution context, and an `EvalMode`.

## Evaluate and export

| Function | Use it to |
| --- | --- |
| `evaluate_environment` | Evaluate, check, or rotate with imports from a JSON map of names to definitions. Returns an `Outcome` with the graph, diagnostics, and patches. |
| `evaluate_with_loader` | Do the same with a host implementation of `Environments`. |
| `evaluate_overlapping` | Do the same with a host implementation of `Deferred`, which works on several calls at the same time. |
| `environment_json` | Serialize an `Outcome` as diagnostics and, when available, the `esc.Environment`, including values, expressions, schemas, traces, and execution context. |
| `evaluated_environment_json` | Serialize only the `esc.Environment`. Returns `None` if no value was evaluated or the output exceeds `max_output`. |
| `write_evaluated_environment` | Write the same to an `Output` in pieces of about 64 KiB, which takes less memory. Returns false where `evaluated_environment_json` returns `None`, possibly after writing some pieces. |
| `evaluate_with_host` | Use map-based imports and return just values, secret and unknown paths, diagnostic strings, and patches. |
| `ProviderValue.to_esc_json`, `ProviderValue.from_esc_json` | Convert provider values to and from `esc.Value` JSON. |
| `ProviderValue.members_to_esc_json` | Serialize the inputs of a provider or rotator as a JSON map of `esc.Value`s. |

The simplified result from `evaluate_with_host` lists secret paths but does not mask their values. Treat it as sensitive. `EvalMode.checking` selects symbolic checking, and `show_secrets` allows decryption during checking. `show_secrets` does not redact output or prevent normal evaluation from decrypting. `rotate` requests rotation; `rotate_paths` selects rotators by property path relative to `values`, with an empty list selecting all. If one of the paths cannot be read, that is reported and nothing is rotated. `Outcome.rotations` lists the selected rotators in document order, each with its path and, if it has no new state, the reason. A path that no rotator is at is not in the list.

## Supply imports, providers, and secret handling

Implement [`Environments`](../esc_provider.blood) when imports need access control, name resolution, or lookup outside a map. The evaluator authorizes each import, including a lookup for an already loaded import. The loader returns the source and the resolved name, such as `p/a` for `p/a@2`. Source ranges, `currentEnvironment`, and decryption use that resolved name.

Implement [`Providers`](../esc_provider.blood) to supply provider schemas and evaluation, rotator schemas and operations, and encryption and decryption. The default `NoProviders` supplies none of these. Use `ProviderValue` to pass JSON with secret and unknown paths, such as `a.b[0]`; unknown values hold `null`. Providers and rotators also receive the execution context, including `currentEnvironment` and `rootEnvironment`. Rotators return the new state to persist, which must be an object. If it is secret as a whole, `apply_patches` writes each member as a secret, with its name in plaintext.

Implement [`Deferred`](../esc_later.blood) as well when the host's answers take long. An evaluation then goes on with what does not depend on an answer, and makes the calls it gets to. The result and its diagnostics are those of `evaluate_with_loader`, whatever the order of the answers. If there are diagnostics, the evaluation is done once more in order, for which `Deferred.restart` asks the host to use the answers it has again. Rotating makes one call after the other.

Both rotator operations receive the rotator's property path in the definition of `currentEnvironment`. Use it in `rotate` to store the new state durably before returning it. The evaluation can still fail afterwards, when the old credential may be gone.

`ProviderValue.from_esc_json` takes JSON text and fails with `std.json.Bad` when it cannot be read or is not an `esc.Value` at some level, such as `{}` or a `secret` that is not a boolean. It reads values as deep as an evaluation can hold, which `std.json.Value.parse` does not.

Use `apply_patches` to write rotation state into a definition. Use `encrypt_secrets` and `decrypt_secrets` to rewrite `fn::secret` arguments through the host's crypter. Decryption rewrites only secrets under `values`. These operations return the first YAML document with local edits instead of reformatting the whole definition. They reject aliases. They announce what they will ask for with `expect_encrypt` and `expect_decrypt`, so that a host can work on all of it at the same time. As in Pulumi ESC, encryption leaves an `fn::secret` as it is when its argument is not a string, as in `fn::secret: 12345`. `unencryptable_secrets` finds these; check it before storing an encrypted definition. Inspect and store the returned text separately from the original; rewritten YAML may contain plaintext.

## Set limits for untrusted definitions

| `EvalMode` field | Default | What it controls |
| --- | --- | --- |
| `budget` | 256 MiB | Approximate evaluation memory. The estimate includes roughly 192 bytes per value, 256 more for one read from JSON, and 640 bytes per definition node, plus strings and keys. |
| `max_output` | 512 MiB | Output cutoff for the serialized environment. `environment_json` leaves out an oversized environment and reports a diagnostic. |
| `max_depth` | 1,048,576 | Depth of waiting references, imports, and nested work. These wait on the heap, not on the call stack. |
| `traces` | `true` | Whether to export value origins. Set to `false` for empty traces, like Pulumi ESC's `TraceModeNone`. |
| `stop_on_load_errors` | `false` | Set to `true` to skip evaluation when the definition has load errors. |

Set smaller `budget` and `max_output` values for definitions you do not control, and cap the source length, including imported definitions. The budget is an estimate based on WebAssembly, not a process memory cap. It does not cover parsing the definition before its size is known, decoding `fn::fromJSON` input, or serializing the result. `max_output` is not a cap on the memory used during serialization. JSON with traces can be much larger than the values alone. See the [nesting limits](compatibility.md#limits-and-differences) and [benchmark caveats](../BENCHMARKS.md#caveats).
