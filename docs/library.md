# Embed the library

Add the Blood package `escape` and use the `escape` namespace. To evaluate, pass the definition as text, a name for it, an execution context as JSON, and an `EvalMode`.

## Evaluate and export

| Function | Use it to |
| --- | --- |
| `evaluate_with_host` | Get plain values, with lists of secret and unknown paths, diagnostics, and patches. Imports come from a JSON map. |
| `evaluate_environment` | Get an `Outcome` with the full graph, diagnostics, and patches. Imports come from a JSON map. |
| `evaluate_with_loader` | Do the same, but load imports with your own `Environments`. |
| `evaluate_overlapping` | Do the same with your own `Deferred`, which can answer several calls at once. |
| `environment_json` | Turn an `Outcome` into JSON with its diagnostics and `esc.Environment`. |
| `evaluated_environment_json` | Get only the `esc.Environment`. Returns `None` if nothing was evaluated or the JSON is larger than `max_output`. |
| `write_evaluated_environment` | Write the same JSON to an `Output` in pieces, which takes less memory. Returns false where the function above returns `None`, but may have written some of it by then. |
| `ProviderValue.to_esc_json`, `ProviderValue.from_esc_json` | Convert provider values to and from `esc.Value` JSON. |
| `ProviderValue.members_to_esc_json` | Turn the inputs of a provider or rotator into a JSON map of `esc.Value`s. |

**Treat every result as sensitive.** Secrets are marked, not hidden.

`EvalMode` also selects what to do:

- `checking` checks the definition without opening providers. Secrets stay encrypted unless you set `show_secrets`. That setting only affects checking, and it doesn't hide anything in the output.
- `unknown_context` lists property paths in the execution context that aren't known yet, such as `pulumi.openDuration` while checking. Everything that uses them is unknown.
- `positions` notes where everything in the definition is, counted as in the Language Server Protocol. `write_positions` writes it as JSON, and `ExactPlaces` finds the place of a `Diag.extent()`. The other positions are those of Pulumi ESC, which are often wrong in strings. This takes memory that the budget doesn't cover.
- `rotate` rotates credentials. `rotate_paths` selects rotators by their path below `values`, and an empty list selects all of them. If a path is malformed or an import can't be evaluated, you get a diagnostic and nothing is rotated.
- `rotate_on_failed_import` rotates even if an import can't be evaluated, as Pulumi ESC does. A rotator can then get the wrong inputs: if the failed import would have overridden a value, it gets the one from an earlier import.

After rotating, `Outcome.rotations` lists the selected rotators and says why any of them has no new state. It leaves out paths that don't have a rotator.

## Load imports

Implement [`Environments`](../esc_provider.blood) to load imports from your own storage or control who may import what. escape asks for permission for every import, even if it has already loaded that environment.

Return the definition and its resolved name, such as `p/a` for `p/a@2`. escape uses the resolved name for decryption, in `currentEnvironment`, and in source locations.

## Supply providers and keys

Implement [`Providers`](../esc_provider.blood) to open providers, rotate credentials, and encrypt and decrypt secrets. The default, `NoProviders`, supports none of these.

Exchange values as `ProviderValue`, which is JSON with lists of secret and unknown paths, such as `a.b[0]`. Set unknown values to `null`. Each call also gets the execution context, including `currentEnvironment` and `rootEnvironment`.

If you have `esc.Value` JSON, use `ProviderValue.from_esc_json` to read it. Don't parse it with `std.json.Value.parse` first, which can't read values as deep as escape allows. Invalid input fails with `std.json.Bad`.

### Rotate credentials

**Store the new state inside `rotate`, before you return it.** The evaluation can still fail afterwards, when the old credential may already be gone. `rotate` gets the rotator's path in `currentEnvironment`, so you know where the state belongs.

The new state must be an object. If you mark the whole object as secret, `apply_patches` makes each member a secret, and the member names stay in plaintext.

### Answer calls concurrently

If your host is slow to answer, for example because it uses the network, also implement [`Deferred`](../esc_later.blood) and call `evaluate_overlapping`. escape then makes independent calls at the same time. The result is the same as with `evaluate_with_loader`, in whatever order you answer. Rotation still makes one call at a time.

If there are diagnostics, escape may evaluate a second time to report them in order. It calls `Deferred.restart` first. Keep your earlier answers and reuse them, so you don't make every call twice.

## Rewrite definitions

| Function | Use it to |
| --- | --- |
| `apply_patches` | Write rotated state into a definition. |
| `encrypt_secrets` | Encrypt the `fn::secret` values in a definition. |
| `decrypt_secrets` | Decrypt the secrets below `values`. |
| `unencryptable_secrets` | Find secrets that `encrypt_secrets` leaves in plaintext. |

**Check `unencryptable_secrets` before you store an encrypted definition.** As in Pulumi ESC, only strings are encrypted, so `fn::secret: 12345` stays as it is.

The rewrites keep your layout and comments. They return only the first YAML document and refuse definitions with aliases. What `apply_patches` and `decrypt_secrets` return can contain plaintext secrets.

To encrypt or decrypt many secrets at once, implement `expect_encrypt` and `expect_decrypt`. escape calls them ahead of time with everything it is going to ask for.

## Set limits for untrusted definitions

Limit the length of definitions you don't control, including imported ones, and lower `budget` and `max_output`:

| `EvalMode` field | Default | What it does |
| --- | --- | --- |
| `budget` | 256 MiB | Limits the memory for evaluation, by estimate. |
| `max_output` | 512 MiB | Limits the size of the exported JSON. `environment_json` leaves out a larger environment and adds a diagnostic. |
| `max_depth` | 1,048,576 | Limits how many references, imports, and nested values can wait on each other. |
| `traces` | `true` | Exports where each value came from. Set it to `false` for much smaller JSON. |
| `stop_on_load_errors` | `false` | Skips evaluation if the definition has load errors. |

Neither size limit caps the memory of your process. `budget` doesn't cover parsing the definition, decoding `fn::fromJSON`, or exporting the result, so leave room for those. There are also fixed [nesting limits](compatibility.md#limits-and-differences).
