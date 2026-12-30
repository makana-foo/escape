# escape

escape evaluates [Pulumi ESC](https://www.pulumi.com/docs/esc/) environment definitions. Use it as a command-line program for local definitions or as a [Blood](https://github.com/anomalyco/blood) library for an application that supplies its own providers and import loader.

## Evaluate a definition

From a checkout, with Blood installed (the workspace uses 0.0.28):

```sh
printf 'values:\n  a: hello\n  b: ${a} world\n' | blood run escape_cli.main
```

The JSON result has `values.a` set to `hello` and `values.b` set to `hello world`. To use a file, run `blood run escape_cli.main < environment.yaml`.

You can also use the `escape` executable from a [GitHub release](https://github.com/makana-foo/escape/releases). It takes the same input on standard input. The CLI does not include providers, rotators, or a crypter. **Its normal JSON output can contain plaintext secrets.**

## Guides

- [CLI](docs/cli.md): pass imports and context, check a definition, and read the result safely.
- [Library](docs/library.md): embed the evaluator, implement host services, and set resource limits.
- [Compatibility](docs/compatibility.md): see what is compared with the Go evaluator and where behavior differs.
- [Development](docs/development.md): run local and CI checks, compare against newer SDK versions, and publish a release.
- [Benchmarks](BENCHMARKS.md): see the method and caveats, or read the [results](benchmarks/RESULTS.md).
