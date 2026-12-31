# escape

escape evaluates [Pulumi ESC](https://www.pulumi.com/docs/esc/) environment definitions.

## Performance

escape is fast and light. The median of 13 workloads is about 9 times as fast as Pulumi ESC natively, and about 4 times as fast in WebAssembly.

| Target | Speedup | Memory saved |
|---|---:|---:|
| Native | **9.4×** | **88%** |
| WebAssembly | **4.1×** | **92%** |

WebAssembly is the released [evaluator for JavaScript](evaluator/README.md), including the new instance it makes for each operation. The speedup ranges from 2.3× for the smallest definitions to more than 10× for large ones.

![Native time per operation](benchmarks/results.svg)

![Native peak process memory](benchmarks/memory.svg)

[Results and charts](benchmarks/RESULTS.md) · [How we measured](BENCHMARKS.md)

## Download and run

Download a prebuilt archive from [GitHub Releases](https://github.com/makana-foo/escape/releases):

- **Native CLI:** `escape-linux-x86_64.tar.gz`, `escape-linux-aarch64.tar.gz`, or `escape-macos-aarch64.tar.gz`.
- **WASI module:** `escape-wasm32-wasi.tar.gz`, which contains `escape.wasm`, the CLI for a WASI runtime such as Wasmtime.
- **Evaluator for JavaScript:** `escape-evaluator.tgz`, an npm package with a WebAssembly module and types. Your host supplies imports, providers, rotators, and encryption. See [its guide](evaluator/README.md).

The native CLI and the WASI module read YAML from standard input. Extract the native CLI and try a short definition:

```sh
printf 'values:\n  greeting: hello\n' | ./escape
```

The JSON result has `values.greeting` set to `hello`. To read from a file, use `./escape < environment.yaml`. With the WASI module:

```sh
wasmtime run escape.wasm < environment.yaml
```

The WASI module uses default options and requires a definition with no imports. Use the native CLI to [supply imports and context](docs/cli.md#supply-imports-and-context).

**Treat the JSON output as sensitive:** it can contain plaintext secrets. Read `diagnostics` even if the command exits successfully. Neither the native CLI nor the WASI module includes providers, rotators, or support for encrypting or decrypting secrets.

## Guides

- [CLI](docs/cli.md): pass imports and context, check a definition, and read the result safely.
- [Evaluator for JavaScript](evaluator/README.md): evaluate, rotate, and encrypt from JavaScript with your own host services.
- [Library](docs/library.md): embed the evaluator in Blood, implement host services, and set resource limits.
- [Compatibility](docs/compatibility.md): see what is compared with the Go evaluator and where behavior differs.
- [Development](docs/development.md): run local and CI checks, compare against newer SDK versions, and publish a release.
