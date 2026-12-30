# Benchmark escape and Pulumi ESC

See the [results and charts](benchmarks/RESULTS.md) or download the [raw data](benchmarks/results.json).

## Run the benchmarks

Install Blood and use the revision and Blood version listed in the results to reproduce the published measurements.

```sh
blood run esc_harness.main -- setup          # install checksum-pinned Go and Node
blood run esc_harness.main -- bench          # print measurements
blood run esc_harness.main -- bench --write  # save measurements and redraw the charts
```

To measure only selected workloads, run `blood run esc_harness.main -- bench omnibus generated-200`.
To regenerate the results page and charts from saved data without measuring, run `blood run esc_harness.main -- chart`.

To measure stages of escape's evaluation separately, run `blood bench`. Use `blood bench --hw` for instruction counts,
which vary less than elapsed time. See [the stage benchmarks](programs/esc_bench.blood).

## What each comparison measures

Each operation parses the definition and every imported environment, evaluates it with full traces, and writes the entire
`esc.Environment` and its diagnostics as JSON. Both engines use Pulumi ESC's test providers and crypter and serve
imports from memory. escape's fixture code is in [testing/fixture.blood](testing/fixture.blood).

Native results compare native builds. WebAssembly (WASM) results compare modules running in the same version of Node.
Ratios divide Pulumi ESC's measurement by escape's, so a value above 1 means escape took less time, used less memory,
or had a smaller module. Chart axes are logarithmic: equal distances represent equal ratios.

| Measurement | What the results report |
|---|---|
| Time per operation | Median of 7 samples by default, with the minimum and maximum also reported. |
| Native process memory | Largest peak resident memory (`VmHWM`) across samples. Includes the whole process, including the runtime and any heap the Go garbage collector lets accumulate. |
| WASM instance memory | Linear memory after 11 evaluations in separate calls. It does not shrink, so this is the peak for those calls. It excludes the Node process, but includes Go's runtime and heap and the 1 MiB reserved for escape's stack. |
| WASM module size | File size before and after `gzip -9`. Neither module contains debug information. |
| escape's WASM stack use | The deepest write into the patterned stack space during a call that can suspend and therefore uses the smaller engine stack. |

A time sample is elapsed wall time divided by the number of operations. For native builds, each sample runs in a separate
process. The repetition count is set separately for each engine so that a sample takes about a second and startup is a small
part of it. Node times the WASM modules after giving V8 about one sample's worth of warm-up. The host checks that output
checksums agree between calls and that doubling the repetition count roughly doubles elapsed time.

For each workload, the driver compares the native outputs as parsed JSON and checks that each WASM module's output
checksum matches its own native build. A mismatch aborts the run.

`blood run esc_harness.main -- wasm` checks WASM memory and stack on stress workloads with budgets of 16, 32 and 48 MiB.
It fails on a trap, memory use above 128 MiB, or use of more than half the stack.

### Builds used

The [benchmark driver](programs/esc_harness.blood) pins `github.com/pulumi/pulumi/sdk/v3` by version, commit, and module checksum.

| Build | Source and options |
|---|---|
| Pulumi ESC, native | [`runBench`](tools/esc-reference/reference_test.go), compiled into the pinned SDK's test package |
| escape, native | [`ESC_BENCH` branch](programs/main.blood), built with `--release` |
| Pulumi ESC, WASM | [Standalone benchmark program](tools/esc-reference/wasm_main.go), built with `GOOS=js GOARCH=wasm` and `-ldflags='-s -w'` |
| escape, WASM | [WASM entry point](wasm/esc_wasm.blood), built with `--release` for `wasm32-unknown-unknown` |

The [Node host](tools/esc-wasm/run.mjs) runs both modules. Pulumi ESC requires Go's `wasm_exec.js`; escape's module
has no imports. The Pulumi ESC module includes the evaluator, fixture providers, and the Go runtime, not the SDK's test binary.

## Workloads

Workloads without a number use Pulumi ESC's evaluator fixtures unchanged. The [workload generator](programs/esc_shapes.blood)
builds the others at the size in their names.

| Workload | What it contains |
|---|---|
| `generated-200` | 200 objects linked by references to their predecessors, each with a `fn::join` and a `fn::secret` |
| `chain-1000` | A chain of references across 1,000 keys |
| `nested-100` | A list nested 100 levels deep |
| `imports-20` | A chain of 20 environments linked by imports, with each importer merging over its import |
| `copies-100` | 100 references to a list of 101 strings |

## Caveats

- The test providers do little work. Real providers may spend most of their time on network calls.
- Pulumi ESC uses Go's default garbage collector, which may use other cores. escape evaluates on one thread. The comparisons
  measure elapsed time, not CPU time.
- Measurements came from one machine under WSL2, without CPU pinning or frequency control. Ratios can vary on other hardware.
- The WASM timing uses Node's V8 engine. In a separate comparison on five workloads, escape's module ran 4% to 13% faster
  in Bun 1.5.0 (JavaScriptCore), with the same output and instance memory.
- Pulumi ESC's module uses the standard Go toolchain. TinyGo can produce smaller modules but was not tested.
- The two engines serialize object members in different orders. The JSON content is the same.
