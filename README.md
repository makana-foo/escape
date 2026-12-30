# escape

A [Pulumi ESC](https://www.pulumi.com/docs/esc/) environment evaluator written in
[Blood](https://github.com/anomalyco/blood), checked against the Go evaluator in
`github.com/pulumi/pulumi/sdk/v3` v3.283.0.

[![Time per operation, escape and Pulumi ESC, native](benchmarks/results.svg)](benchmarks/RESULTS.md)

[![Time per operation, escape and Pulumi ESC, WASM](benchmarks/wasm.svg)](benchmarks/RESULTS.md)

[Method](BENCHMARKS.md) · [Numbers](benchmarks/RESULTS.md) · [Benchmark source](programs/esc_harness.blood)
· reproduce with `blood run esc_harness.main -- bench`. These time the evaluator with trivial test providers; see the
[caveats](BENCHMARKS.md#caveats).

## What it does

- Evaluates, checks and rotates environments, producing the whole `esc.Environment`: values, traces,
  expressions, schemas, execution context and diagnostics with source ranges.
- Reads YAML with a port of go-yaml's scanner and parser, so it accepts and refuses the same documents.
- Encrypts and decrypts `fn::secret` values and writes rotation patches. Unlike upstream, which re-marshals the
  whole document, only the changed bytes are edited: your layout and comments stay. As upstream, only the first document is
  kept, and aliases are refused.

## Build and test

```sh
blood check
blood test
blood run esc_harness.main -- setup   # Go and Node, used only to compare with upstream and to run WASM
blood run esc_harness.main -- test    # everything below except fuzzing
```

## Using it

As a library, the `escape` package offers, in `namespace escape`:

| Function | Does |
|---|---|
| `evaluate_environment` | evaluate, check or rotate, with imports from a map; returns the evaluation graph |
| `evaluate_with_loader` | the same, with imports from the host's `Environments` |
| `environment_json` | serialize that result's diagnostics and `esc.Environment` |
| `evaluated_environment_json` | serialize the `esc.Environment` alone |
| `evaluate_with_host` | values, secret and unknown paths, diagnostics and patches only |
| `encrypt_secrets`, `decrypt_secrets` | rewrite `fn::secret` arguments |
| `apply_patches` | write rotated state into a definition |
| `ProviderValue.to_esc_json`, `ProviderValue.from_esc_json` | convert to and from `esc.Value` JSON |

Providers, rotators and the crypter come from the `Providers` service in
[esc_provider.blood](esc_provider.blood). The default, `NoProviders`, has none.

`Environments` authorizes each import, then loads it once and may resolve its name, such as `p/a@2` to `p/a`. The
resolved name appears in ranges and `currentEnvironment` and is the one decryption is asked for.

`EvalMode` also sets:

| Field | Default | Does |
|---|---|---|
| `budget` | 192 MiB | bounds the memory of an evaluation, roughly: 192 bytes a value and 640 a node of a definition, plus strings and keys |
| `max_output` | 512 MiB | bounds the JSON of `environment_json`; more is left out, with a diagnostic |
| `max_depth` | 1,000,000 | bounds chains of references and imports, which wait on the heap and not on the stack |
| `traces` | `true` | `false` exports empty traces, as upstream's `TraceModeNone` does |
| `stop_on_load_errors` | `false` | evaluate nothing if the definition has errors, as upstream does |

The budget estimates memory as measured in WebAssembly. It does not cover serializing the result, whose JSON with
traces can be many times larger than the values, nor parsing a definition before its size is known, about 320 bytes a
node, nor decoding the text given to `fn::fromJSON`. A host that runs definitions it did not write should lower
`budget` and `max_output` and limit the length of a definition. With 32 MiB for each, everything
`blood run esc_harness.main -- wasm` tries stays within the 128 MiB a WebAssembly instance often gets.

The `escape_cli.main` program, in [programs](programs), reads a definition from standard input and prints its values as JSON. It has no
providers, so `fn::open` and `fn::rotate` report an unknown provider:

```sh
printf 'values:\n  a: hello\n  b: ${a} world\n' | blood run escape_cli.main
```

It is configured through `ESC_NAME`, `ESC_ENVIRONMENTS` (a JSON object of name to definition, for imports),
`ESC_CONTEXT`, `ESC_CHECK`, `ESC_SHOW_SECRETS`, `ESC_ROTATE`, `ESC_ROTATE_PATHS`, `ESC_GOLDEN` (full output)
and `ESC_REWRITE=encrypt|decrypt`.

## How conformance is checked

`blood run esc_harness.main -- test` compares with the pinned Go evaluator:

| Check | What is compared |
|---|---|
| Upstream fixtures (55) | the whole of each `expected.json`, and values in open, check and rotate modes |
| [Syntax corpus](tools/esc-reference/syntax-cases.json) | whole environments for malformed and unusual definitions |
| Written documents | encryption, decryption and patches, after go-yaml re-marshals both sides |
| Upstream crypt documents | byte for byte |

The aim is a drop-in replacement, so values, schemas, traces, patches, and which paths have errors or warnings must
agree. How a diagnostic is worded and where it points may differ; `--exact` compares those too.

It ends with `blood run esc_harness.main -- wasm`, which builds the evaluator for WebAssembly and checks that
[definitions](programs/esc_shapes.blood) which nest or grow a lot from little text neither trap nor take more than
128 MiB or half of the 1 MiB stack.

`blood run esc_harness.main -- fuzz [--seed N] [--count N]` does the same for definitions drawn from the whole ESC
grammar by [grammar](testing/grammar.blood), half of them then damaged. A failure is shrunk and printed with a
`--replay` token. It is not part of `test`.

`blood test` needs no Go. It checks [properties](esc_property_tests.blood) of the reader, writer, patches and
encryption on drawn definitions, and proves with `verify` that every graph of three imports or references reports its
cycles and that every document of up to four syntax pieces keeps the scanner consistent. Search a property for longer
with `blood test -k 'a patch' --fuzz 60s`.

## Where it differs or stops

- "Did you mean" suggestions: when two names are equally close, upstream picks one at random from a Go map.
  `--exact` can report these.
- Strings are UTF-8. Bytes from `fn::fromBase64` that are not become replacement characters, where upstream keeps
  them for `fn::toBase64` and writes them as `!!binary` in `fn::toYAML`. Pass binary data through still encoded.
- `.inf` and `.nan` are exported as strings; upstream fails to export an environment that holds one.
- Definitions and values may be 512 levels deep, where the document and `values` are the first two and each
  environment merged below a value adds one. What is deeper is reported. The limit is not configurable, as it keeps
  within the stack of a WebAssembly build. The text given to `fn::fromJSON` may nest 256 levels.
- The text of a list or an object, as interpolated or given to `fn::toString`, may take an eighth of the budget. Every
  level quotes the one below, so 20 levels can take megabytes.
- Providers are tested only with upstream's test doubles. No real provider is implemented.
- Edited documents keep their layout, so their bytes differ from upstream's unless the source was already in
  go-yaml's layout.
