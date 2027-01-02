# Develop and release escape

You need Blood 0.0.30. Run these commands from the repository root.

## Run the local checks

```sh
blood check
blood test
```

To fuzz one property for longer, select it by name:

```sh
blood test -k 'a patch' --fuzz 60s
```

To build and test the [evaluator for JavaScript](../evaluator/README.md), you also need Node 26, Clang, and `wasm-ld`:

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

On Linux, `setup` installs the right Go and Node versions under `~/.local` and replaces `~/.local/bin/go`. To use your own, skip it and set `GO` and `NODE` to their paths. You also need a WebAssembly linker and `gzip`.

`test` runs the local checks, the [comparisons with Pulumi ESC](compatibility.md), and a check that [hostile definitions](../programs/esc_shapes.blood) stay within the memory and stack limits in WebAssembly. To run only that last check, use `blood run esc_harness.main -- wasm`.

To compare with another version of the Pulumi SDK:

```sh
blood run esc_harness.main -- test --sdk latest
blood run esc_harness.main -- test --sdk v3.283.0
blood run esc_harness.main -- test --sdk master
```

[CI](../.github/workflows/ci.yml) tests pull requests and `main` against the pinned SDK. Every Monday, and when you start it manually, it also tests the latest release and `master`. If one of those fails, the log has a command to reproduce it. First check that the Go test harness still builds, since a change in the SDK can break it.

## Fuzz against Pulumi ESC

This generates definitions, breaks half of them, and compares how both engines handle them:

```sh
blood run esc_harness.main -- fuzz --seed 1 --count 1000
```

A failure is reduced to a small case and printed with a token. To run it again, use `blood run esc_harness.main -- fuzz --replay TOKEN`.

To measure performance, see the [benchmark guide](../BENCHMARKS.md).

## Publish a release

1. Set the version in [`package.blood`](../package.blood) and [`evaluator/package.json`](../evaluator/package.json).
2. Write down what changes for hosts and library users in `.github/release-notes`, in a file named after the tag, such as `v0.1.0.md`. GitHub adds the list of changes.
3. Push a matching tag, such as `v0.1.0` for version `0.1.0`.

The [release workflow](../.github/workflows/release.yml) then runs CI against the pinned SDK, builds and tests the archives, and publishes them with a `SHA256SUMS` file. It also publishes `escape-evaluator.tgz` to GitHub Packages as `@makana-foo/escape`. Failures against newer SDKs don't block a release.

GitHub makes a new package private. After the first release that publishes it, set its visibility to public in the package settings. This can't be undone.

If one platform fails, the others are still published. To add the missing archives or npm package, run the workflow again on the same tag. It doesn't replace anything that is already published:

```sh
gh workflow run release.yml --ref v0.1.0
```

A complete release contains:

| Archive | Contents |
| --- | --- |
| `escape-linux-x86_64.tar.gz` | The native CLI, `escape` |
| `escape-linux-aarch64.tar.gz` | The native CLI, `escape` |
| `escape-macos-aarch64.tar.gz` | The native CLI, `escape` |
| `escape-wasm32-wasi.tar.gz` | The [CLI for WASI runtimes](cli.md#run-the-wasi-release), `escape.wasm` |
| `escape-evaluator.tgz` | The npm package `@makana-foo/escape` |

To verify downloaded archives, run `sha256sum -c SHA256SUMS` in their directory.
