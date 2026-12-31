# Check Pulumi ESC compatibility

The default conformance run uses the Go evaluator in `github.com/pulumi/pulumi/sdk/v3` v3.283.0 and checks the SDK against the repository's pinned checksum. It compares results, not just whether an evaluation completes.

| Check | What it compares |
| --- | --- |
| Pulumi ESC fixtures | Values in open, check, and rotate modes, plus full environment output against Pulumi ESC's `expected.json` fixtures. |
| [Syntax corpus](../tools/esc-reference/syntax-cases.json) | Full environment results for malformed and unusual definitions. |
| Written documents | Encryption, decryption, and patch results after go-yaml re-marshals both sides. |
| Pulumi ESC secret rewrite corpus | Written documents byte for byte. |

In these documents, Pulumi ESC means the Go evaluator that escape reimplements, at the version above.

The comparisons cover values, schemas, traces, patches, and where errors or warnings occur. Diagnostic wording and source locations can differ in the default comparison. Add `--exact` to `blood run esc_harness.main -- test` to compare those details too. When two names are equally close, Pulumi ESC can pick different “did you mean” suggestions, so exact comparisons can report a difference.

Use the [development guide](development.md) to run the pinned checks, try a newer Go SDK, or reproduce a generated failure. Performance measurements are separate; see the [benchmark method and caveats](../BENCHMARKS.md).

## Limits and differences

The size and depth limits below are escape's own. A definition that exceeds one can still evaluate in Pulumi ESC.

- Strings are UTF-8. `fn::fromBase64` replaces invalid UTF-8 with replacement characters. Pulumi ESC can retain those bytes for `fn::toBase64` and emit them as `!!binary` in `fn::toYAML`. Keep binary data encoded when passing it through escape.
- escape exports `.inf` and `.nan` as strings. Pulumi ESC fails to export an environment containing these non-finite values.
- Definitions and values can nest 512 levels. The document and `values` are the first two levels, and each environment merged below a value adds one. Deeper nesting is reported. This fixed limit bounds stack use in WebAssembly. It also applies to text passed to `fn::fromJSON`.
- Text made from a value by interpolation, `fn::toString`, `fn::toJSON`, or `fn::toYAML` can use up to one eighth of the remaining evaluation budget. Quoting at every nested level can make the text much larger than the original value.
- The `state` of `fn::rotate` can be `fn::fromJSON` around an `fn::secret` that holds an object. Both escape and Pulumi ESC write a state that is secret as a whole in this form, but Pulumi ESC refuses to read it back and reports that the state must be an object literal. For definitions that both must read, have rotators mark the members of the state secret instead of the whole state.
- Rewrites and patch application keep the surrounding layout and comments instead of reformatting the document. Do not expect byte-for-byte agreement with go-yaml for arbitrary input. Only the first document is returned, and aliases are refused.
- Provider comparisons use the test doubles of Pulumi ESC. escape does not implement real providers, and those checks do not cover live provider behavior.
