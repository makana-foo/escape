# escape

A [Pulumi ESC](https://www.pulumi.com/docs/esc/) environment evaluator written in
[Blood](https://github.com/anomalyco/blood), checked against the Go evaluator in
`github.com/pulumi/pulumi/sdk/v3` v3.283.0.

[![Median time per operation, Go and Blood](benchmarks/results.svg)](BENCHMARKS.md)

[Method](BENCHMARKS.md) · [Numbers](benchmarks/RESULTS.md) · [Benchmark source](tools/esc-reference/esc-harness.py)
· reproduce with `scripts/esc-bench`. These time the evaluator with trivial test providers; see the
[caveats](BENCHMARKS.md#caveats).

## What it does

- Evaluates, checks and rotates environments, producing the whole `esc.Environment`: values, traces,
  expressions, schemas, execution context and diagnostics with source ranges.
- Reads YAML with a port of go-yaml's scanner and parser, so syntax errors read as upstream's do.
- Encrypts and decrypts `fn::secret` values and writes rotation patches. Unlike upstream, which re-marshals the
  whole document, only the changed bytes are edited: your layout and comments stay.

## Build and test

```sh
scripts/setup-esc   # Go and python3, used only by the tests and benchmarks
blood check
blood test
scripts/esc-test    # everything below except fuzzing
```

## Using it

As a library, `namespace esc` offers:

| Function | Does |
|---|---|
| `evaluate_environment` | evaluate, check or rotate; returns the evaluation graph |
| `environment_json` | serialize that result as an `esc.Environment` |
| `evaluate_with_host` | values, secret and unknown paths, diagnostics and patches only |
| `encrypt_secrets`, `decrypt_secrets` | rewrite `fn::secret` arguments |
| `apply_patches` | write rotated state into a definition |

Providers, rotators and the crypter come from the `Providers` service in
[esc_provider.blood](esc_provider.blood). The default, `NoProviders`, has none.

The `escape.main` program reads a definition from standard input and prints its values as JSON. It has no
providers, so `fn::open` and `fn::rotate` report an unknown provider:

```sh
printf 'values:\n  a: hello\n  b: ${a} world\n' | blood run escape.main
```

It is configured through `ESC_NAME`, `ESC_ENVIRONMENTS` (a JSON object of name to definition, for imports),
`ESC_CONTEXT`, `ESC_CHECK`, `ESC_SHOW_SECRETS`, `ESC_ROTATE`, `ESC_ROTATE_PATHS`, `ESC_GOLDEN` (full output)
and `ESC_REWRITE=encrypt|decrypt`.

## How conformance is checked

`scripts/esc-test` compares with the pinned Go evaluator:

| Check | What is compared |
|---|---|
| Upstream fixtures (55) | the whole of each `expected.json`, and values in open, check and rotate modes |
| [Syntax corpus](tools/esc-reference/syntax-cases.json) | full output for malformed and unusual definitions |
| Written documents | encryption, decryption and patches, after go-yaml re-marshals both sides |
| Upstream crypt documents | byte for byte |

`scripts/esc-fuzz [--seed N] [--count N]` mutates those definitions at random and compares full output. It is
seeded, so a failure can be replayed. It is not part of `esc-test`.

## Where it differs or stops

- "Did you mean" suggestions: when two names are equally close, upstream picks one at random from a Go map.
  The fuzzer counts these separately.
- Imports are given as a map. There is no environment loader service, so no import authorization, name
  resolution or per-environment decrypter.
- Providers are tested only with upstream's test doubles. No real provider is implemented.
- Edited documents keep their layout, so their bytes differ from upstream's unless the source was already in
  go-yaml's layout.
