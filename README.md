# escape

escape evaluates [Pulumi ESC](https://www.pulumi.com/docs/esc/) environment definitions.

## Performance

escape is fast and light. You can expect an order of magnitude performance increase over Pulumi ESC.

| Target | Speedup | Memory saved |
|---|---:|---:|
| Native | **9.3×** | **88%** |
| WebAssembly | **22.6×** | **93%** |

![Native time per operation](benchmarks/results.svg)

![Native peak process memory](benchmarks/memory.svg)

[Results and charts](benchmarks/RESULTS.md) · [How we measured](BENCHMARKS.md)

## Download and run

Download a prebuilt archive from [GitHub Releases](https://github.com/makana-foo/escape/releases) and extract it:

- **Native CLI:** `escape-linux-x86_64.tar.gz`, `escape-linux-aarch64.tar.gz`, or `escape-macos-aarch64.tar.gz`.
- **WASI module:** `escape-wasm32-wasi.tar.gz`, which contains `escape.wasm` for a WASI runtime such as Wasmtime.

Both read YAML from standard input. Try the native CLI with a short definition:

```sh
printf 'values:\n  greeting: hello\n' | ./escape
```

The JSON result has `values.greeting` set to `hello`. To read from a file, use `./escape < environment.yaml`. With the WASI module:

```sh
wasmtime run escape.wasm < environment.yaml
```

The WASI module uses default options and requires a definition with no imports. Use the native CLI to [supply imports and context](docs/cli.md#supply-imports-and-context).

**Treat the JSON output as sensitive:** it can contain plaintext secrets. Read `diagnostics` even if the command exits successfully. Neither release includes providers, rotators, or support for encrypting or decrypting secrets.

## Guides

- [CLI](docs/cli.md): pass imports and context, check a definition, and read the result safely.
- [Library](docs/library.md): embed the evaluator, implement host services, and set resource limits.
- [Compatibility](docs/compatibility.md): see what is compared with the Go evaluator and where behavior differs.
- [Development](docs/development.md): run local and CI checks, compare against newer SDK versions, and publish a release.
