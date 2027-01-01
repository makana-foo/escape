# Use the CLI

The CLI reads YAML from standard input, up to 16 MiB. It doesn't take a filename:

```sh
escape < environment.yaml
```

From a checkout, use `blood run escape_cli.main` instead of `escape`.

## Run the WASI release

Extract `escape-wasm32-wasi.tar.gz` and run it with a WASI runtime:

```sh
wasmtime run escape.wasm < environment.yaml
```

The WASI module can't load imports and ignores the `ESC_` variables below. Use the native CLI if you need either.

## Supply imports and context

Pass imported environments as JSON in `ESC_ENVIRONMENTS`. Use the same names as in `imports`, and give each definition as JSON or as a string of YAML. The CLI doesn't look for imports on disk or in Pulumi Cloud.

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

`ESC_NAME` sets the name of the environment you pass on standard input. `ESC_CONTEXT` sets the execution context as a JSON object.

## Read the result

| Field | Meaning |
| --- | --- |
| `values` | The evaluated values. Unknown values are `null`. |
| `secrets` | Paths of the values that are secret. |
| `unknowns` | Paths of the values that are unknown, so you can tell them from a real `null`. |
| `diagnostics` | Errors and warnings, with a path where there is one. |
| `patches` | New values from rotation, as `path` and `value` pairs. |

Always read `diagnostics`. A definition with errors can still exit successfully and return some of its values. The command itself fails for problems such as invalid JSON in an `ESC_` variable.

**Treat the whole result as sensitive.** `secrets` tells you which values are secret, but `values` still has them in plaintext.

## Check a definition

Set `ESC_CHECK=1` to check a definition without opening providers. Checking doesn't decrypt secrets unless you also set `ESC_SHOW_SECRETS=1`. Leaving that variable unset does not hide plaintext secrets in the output.

The CLI has no decryption key, so it can't open encrypted secrets in any mode.

`ESC_GOLDEN=1` prints the format used by the test fixtures. It can reveal secrets even without `ESC_SHOW_SECRETS`.

## Rotate or rewrite a definition

The CLI can't open providers, rotate credentials, or encrypt and decrypt secrets, because it has no providers, rotators, or keys. Use the [library](library.md) for that. These variables are for inspecting results and applying patches you already have:

- `ESC_ROTATE=1` evaluates in rotation mode. To select rotators, set `ESC_ROTATE_PATHS` to a JSON array of paths below `values`, such as `["credentials.database"]`. An empty array selects all of them.
- `ESC_APPLY=1` applies the patches in `ESC_PATCHES` and prints the new YAML. Patches look like `[{"path":"values.example","value":"new"}]`. To mark parts of the value as secret, add `"secret"` to the patch with an array of paths within the value, or `[""]` for all of it. This marks them but doesn't encrypt them. Without `ESC_PATCHES`, the CLI tries to get patches by rotating.
- `ESC_REWRITE=encrypt` or `ESC_REWRITE=decrypt` rewrites the secrets and prints the new YAML. It fails if a secret needs a key. Check your spelling: anything other than `encrypt` decrypts. This overrides the other modes.

Only `1` turns a switch on.

Applying patches and rewriting secrets keep only the first YAML document. Write the output to a new file. If you redirect it to the input file, your shell empties that file before escape can read it.
