# Check Pulumi ESC compatibility

The default conformance run uses the Go evaluator in `github.com/pulumi/pulumi/sdk/v3` v3.283.0 and checks the SDK against the repository's pinned checksum. It compares results, not just whether an evaluation completes.

| Check | What it compares |
| --- | --- |
| Upstream fixtures | Values in open, check, and rotate modes, plus full environment output against upstream's `expected.json` fixtures. |
| [Syntax corpus](../tools/esc-reference/syntax-cases.json) | Full environment results for malformed and unusual definitions. |
| Written documents | Encryption, decryption, and patch results after go-yaml re-marshals both sides. |
| Upstream secret rewrite corpus | Written documents byte for byte. |

The comparisons cover values, schemas, traces, patches, and where errors or warnings occur. Diagnostic wording and source locations can differ in the default comparison. Add `--exact` to `blood run esc_harness.main -- test` to compare those details too. When two names are equally close, upstream can pick different “did you mean” suggestions, so exact comparisons can report a difference.

Use the [development guide](development.md) to run the pinned checks, try a newer Go SDK, or reproduce a generated failure. Performance measurements are separate; see the [benchmark method and caveats](../BENCHMARKS.md).

## Limits and differences

- Strings are UTF-8. `fn::fromBase64` replaces invalid UTF-8 with replacement characters. Upstream can retain those bytes for `fn::toBase64` and emit them as `!!binary` in `fn::toYAML`. Keep binary data encoded when passing it through escape.
- escape exports `.inf` and `.nan` as strings. Upstream fails to export an environment containing these non-finite values.
- Definitions and values can nest 512 levels. The document and `values` are the first two levels, and each environment merged below a value adds one. Deeper nesting is reported. This fixed limit bounds stack use in WebAssembly. Text passed to `fn::fromJSON` can nest 256 levels.
- Converting a list or object to text by interpolation or `fn::toString` can use up to one eighth of the evaluation budget. Quoting at every nested level can make the text much larger than the original value.
- Rewrites and patch application keep the surrounding layout and comments instead of reformatting the document. Do not expect byte-for-byte agreement with go-yaml for arbitrary input. Only the first document is returned, and aliases are refused.
- Provider comparisons use upstream's test doubles. escape does not implement real providers, and those checks do not cover live provider behavior.
