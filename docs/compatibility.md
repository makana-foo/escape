# Check Pulumi ESC compatibility

escape is tested against the Go evaluator in `github.com/pulumi/pulumi/sdk/v3` v3.283.0. That is what "Pulumi ESC" means in these docs.

| Check | What has to match |
| --- | --- |
| Pulumi ESC's own fixtures | The results of opening, checking, and rotating, and the full exported environment |
| [Malformed and unusual definitions](../tools/esc-reference/syntax-cases.json) | The full exported environment |
| Encryption, decryption, and patches | The rewritten YAML, ignoring formatting |
| Pulumi ESC's own secret rewrite cases | The rewritten YAML, byte for byte |

The results include values, schemas, traces, patches, and which expressions have errors or warnings. The wording and exact position of a diagnostic can differ. To compare those too, run `blood run esc_harness.main -- test --exact`. That can report a difference in "did you mean" suggestions when two names are equally close.

Providers are compared with Pulumi ESC's test providers. escape doesn't include real ones.

To run the checks yourself or try a newer SDK, see the [development guide](development.md).

## Limits and differences

These definitions work in Pulumi ESC but not in escape, or give a different result:

- **Deep nesting.** Definitions and values can nest 512 levels, including text passed to `fn::fromJSON`. The document and `values` count as two levels, and each environment merged below a value adds one. Deeper nesting is an error.
- **Large generated text.** Text from interpolation, `fn::toString`, `fn::toJSON`, or `fn::toYAML` can use at most an eighth of the remaining evaluation budget. Nested `fn::toJSON` calls reach this quickly, because each one escapes the quotes of the last.
- **Binary data.** `fn::fromBase64` reports an error if the result isn't UTF-8. Keep binary data encoded.
- **`.inf` and `.nan` in providers.** escape refuses these numbers in the inputs and state of providers and rotators.
- **Rotated state that is secret as a whole.** Pulumi ESC writes YAML that neither engine can read back. escape makes each member a secret instead, which both can read. The member names are in plaintext.
- **Rotating with a failed import.** If an import is refused, can't be loaded, or doesn't parse, escape rotates nothing. Pulumi ESC still rotates. This includes imports of imports and `${environments.project.name}` references, which escape loads before it rotates anything. To rotate anyway, set `rotate_on_failed_import` in `EvalMode`, or `rotateOnFailedImport` in JavaScript.
- **Formatting of rewritten YAML.** escape keeps your layout and comments, so its output won't always match Pulumi ESC's byte for byte. It returns only the first document and refuses aliases.

Two limits are the same in both and may still surprise you:

- An environment that contains `.inf` or `.nan` can't be exported. You get an error and no values, but rotation patches are still returned.
- The `state` of `fn::rotate` must be an object literal.
