# Use the CLI

Run `escape < environment.yaml` with the native release executable, or run `blood run escape_cli.main < environment.yaml` from a checkout. The CLI reads UTF-8 YAML from standard input, with a 16 MiB input limit. It does not take a filename argument.

## Run the WASI release

Extract `escape-wasm32-wasi.tar.gz` and pass a self-contained definition (no imports) on standard input:

```sh
wasmtime run escape.wasm < environment.yaml
```

The WASI executable evaluates with default options and writes JSON to standard output. It does not read `ESC_` environment variables or accept import configuration. All `ESC_` controls below are native-only.

## Supply imports and context

Pass imports in `ESC_ENVIRONMENTS`. Keys are the exact names used in `imports`, and values are YAML strings or inline JSON definitions. The CLI does not load imports from disk or look them up remotely.

```sh
ESC_NAME=app/dev \
ESC_ENVIRONMENTS='{"app/base":{"values":{"region":"us-west-2"}}}' \
blood run escape_cli.main <<'YAML'
imports:
  - app/base
values:
  deploymentRegion: ${region}
YAML
```

`ESC_NAME` names the root definition; it does not open a file or fetch an environment. `ESC_CONTEXT` supplies execution context as a JSON object. Imports and context default to `{}`.

## Check a definition and read the result

Set `ESC_CHECK=1` for symbolic checking. The normal result contains:

| Field | Meaning |
| --- | --- |
| `values` | Evaluated values. Unknown values appear as `null`. |
| `secrets` | Property paths marked secret. |
| `unknowns` | Property paths that are unknown, distinct from known `null` values. |
| `diagnostics` | Diagnostic messages, with property paths when available. |
| `patches` | Rotation replacements, when present, as `path` and `value` pairs. |

Read `diagnostics` even when the command exits successfully. Definition errors can be reported in JSON without a failing exit status, and results can contain partial values. Invalid environment-variable JSON or a failed rewrite can fail the command instead.

**Treat the entire result as sensitive.** `secrets` labels paths; it does not redact their contents. This includes plaintext `fn::secret` arguments and values derived from them. `ESC_SHOW_SECRETS=1` allows an attempt to decrypt encrypted secrets in check mode; it is not an output-redaction switch. Normal evaluation already attempts decryption. The CLI has no decrypter, so encrypted secrets cannot be opened. `ESC_GOLDEN=1` is a fixture format, not a safer output format: it runs its own check and evaluation and can include revealed values even when `ESC_SHOW_SECRETS` is unset.

## Rotate or rewrite a definition

The CLI has no providers, rotators, or crypter. Use the [library](library.md) with host services to open provider-backed values, rotate credentials, or encrypt and decrypt secret arguments. The CLI exposes the following controls for inspecting results or working with existing patches:

- `ESC_ROTATE=1` requests rotation. `ESC_ROTATE_PATHS` is a JSON array of property paths relative to `values`, such as `["credentials.database"]`. An empty array selects all rotators. Neither setting supplies a rotator.
- `ESC_APPLY=1` writes YAML to standard output instead of returning JSON. Set `ESC_PATCHES` to an array of replacement objects, for example `[{"path":"values.example","value":"new"}]`. Each object can have a `secret` array of paths relative to the replacement value; `""` marks the entire replacement secret. This marks a value but does not encrypt it. If you omit `ESC_PATCHES`, the CLI attempts to generate the patches by evaluating in rotation mode.
- `ESC_REWRITE=encrypt` or `ESC_REWRITE=decrypt` selects a secret rewrite and writes YAML instead of JSON. It takes precedence over normal evaluation and patch application. The executable fails when a secret needs a crypter; the switch does not add one. Use the exact spelling: any value other than `encrypt` selects decryption.

Set boolean switches to `1`. Rewrites and patch application return only the first YAML document. Write the result to a different file; redirecting output to the input file truncates it before escape reads it.
