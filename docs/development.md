# Develop and release escape

Run these commands from the repository root. The workspace pins Blood 0.0.29.

## Run the local checks

```sh
blood check
blood test
```

These checks do not need Go or Node. The Blood tests cover the evaluator, YAML reader and writer, patching, and secret rewrites. Bounded `verify` tests check cycle reporting for graphs of three imports or references and scanner consistency for documents of up to four syntax pieces. To spend more time on a matching property:

```sh
blood test -k 'a patch' --fuzz 60s
```

To build and test the [evaluator for JavaScript](../evaluator/README.md), you need Node 26, Clang, and `wasm-ld`:

```sh
cd evaluator
npm run build
npm test
```

## Compare against Pulumi ESC

```sh
blood run esc_harness.main -- setup
blood run esc_harness.main -- test
```

On Linux x86-64 and ARM64, `setup` installs the pinned Go and Node versions under `~/.local`; it updates `~/.local/bin/go`. To use tools already installed, set `GO` and `NODE` to their executable paths instead. The WebAssembly check needs a linker and `gzip`.

`test` runs `blood check`, `blood test`, the [conformance comparisons](compatibility.md), and the WebAssembly resource check. The last step exercises [definitions](../programs/esc_shapes.blood) that nest deeply or expand from small input. It checks for traps and enforces 128 MiB of memory and 512 KiB of stack use on those cases. Run the resource check by itself with `blood run esc_harness.main -- wasm`.

The default `test` command stays pinned. To run the same checks against a different version of `github.com/pulumi/pulumi/sdk/v3`, select the latest release, a Go module version, or `master`:

```sh
blood run esc_harness.main -- test --sdk latest
blood run esc_harness.main -- test --sdk v3.283.0
blood run esc_harness.main -- test --sdk master
```

The [CI workflow](../.github/workflows/ci.yml) checks pull requests and pushes to `main` against the pinned SDK. Every Monday at 05:23 UTC, it also compares escape with the latest release and Pulumi’s `master` branch. Run CI manually to check all three. If a rolling check fails, use the replay command in the log to test the same SDK version locally. Check whether the Go test harness still builds before investigating differences in results.

## Generate more comparison cases

Fuzzing is separate from `test`. It generates definitions from the ESC grammar and damages half of them before comparing the results. A failure is reduced to a smaller case and printed with a `--replay` token.

```sh
blood run esc_harness.main -- fuzz --seed 1 --count 1000
```

Pass the reported token to `blood run esc_harness.main -- fuzz --replay TOKEN` to run that case again. For timing and memory measurements, follow the [benchmark guide](../BENCHMARKS.md) instead.

## Publish a release

The [release workflow](../.github/workflows/release.yml) builds and tests the archives on pull requests, pushes to `main`, and manual runs. To publish, set the package version in [`package.blood`](../package.blood), then push the matching `v` tag, such as `v0.1.0` for version `0.1.0`. You can also run the workflow manually on an existing matching tag:

```sh
gh workflow run release.yml --ref v0.1.0
```

Both routes require the tag to match the package version and pinned CI to pass. The rolling SDK comparisons are not a release gate. The workflow publishes the archives that passed their smoke tests, even if another platform failed. A failed platform still fails the workflow, and if no archive passes, the workflow does not create a release.

Run the workflow again on the same tag to fill in missing archives. Existing release archives are left unchanged, and `SHA256SUMS` is regenerated for all archives on the release, including those from previous runs. A complete release contains:

| Archive | File it contains |
| --- | --- |
| `escape-linux-x86_64.tar.gz` | `escape` |
| `escape-linux-aarch64.tar.gz` | `escape` |
| `escape-macos-aarch64.tar.gz` | `escape` |
| `escape-wasm32-wasi.tar.gz` | `escape.wasm` for a WASI runtime |
| `escape-evaluator.tgz` | The npm package `esc-evaluator`: the WebAssembly module, its JavaScript, and its types |

The WASI archive is for stdin-only evaluation of a self-contained definition with default options. Use a native archive for `ESC_` controls, including import configuration. See the [CLI guide](cli.md#run-the-wasi-release) for a Wasmtime example.

The version in [`evaluator/package.json`](../evaluator/package.json) has to match the tag as well. The workflow installs the npm package from its archive and runs its tests against that.

With the release archives and `SHA256SUMS` in the same directory, check them with `sha256sum -c SHA256SUMS`.
