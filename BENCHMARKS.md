# Benchmark escape and Pulumi ESC

escape's median speedup over Pulumi ESC across 13 workloads was **9.4× native** and **4.1× on WebAssembly**. See the [results and charts](benchmarks/RESULTS.md) or download the [raw data](benchmarks/results.json).

## Run the benchmarks

Install Blood and use the revision and Blood version listed in the results to reproduce the published measurements.

```sh
blood run esc_harness.main -- setup          # install checksum-pinned Go and Node
blood run esc_harness.main -- bench          # print measurements
blood run esc_harness.main -- bench --write  # save measurements and redraw the charts
```

To measure only selected workloads, run `blood run esc_harness.main -- bench omnibus generated-200`.
To regenerate the results page and charts from saved data without measuring, run `blood run esc_harness.main -- chart`.

## Look for what is slow in escape

These measure escape alone and need no Go. `blood bench` measures the stages of an evaluation in a native build, and `npm run bench` the [evaluator for JavaScript](evaluator/README.md) as a host uses it, after `npm run build`:

```sh
blood bench --hw --samples 41                # from the repository root; `-k import` selects
cd evaluator
npm run bench                                # every case, about 8 minutes
npm run bench -- --rounds 5 tiny generated   # cases with these in their names
npm run bench -- --against DIRECTORY         # with the evaluator.js and esc.wasm of another version
```

- **Read allocations and instructions first.** `blood bench --hw` counts them, and they hardly vary. `blood bench --save NAME` and `--compare NAME` tell whether a change made something slower.
- **Growth** is in both. An evaluation has to read its input and write its output, so its time should grow as they do. `npm run bench` prints by how much more it grows, for definitions that differ only in size.
- **Waits** in `npm run bench` have a host that takes 5 ms to answer, and ask for things that do not depend on each other. One answer's time is the best there is.

`npm run bench` uses [`node:bench`](https://nodejs.org/api/bench.html), with what the version in Node 26.15 leaves to its user ([steady.mjs](evaluator/bench/steady.mjs)):

- **Warmup** lasts until five windows of 0.2 s in a row are within 5% of each other. `node:bench` warms up ten times by default, and V8 takes thousands of small evaluations to optimize the module.
- **Garbage** of the warmup is collected before the first sample. What the samples make is collected while they are measured, as it is part of what an evaluation costs. The `gc` option does nothing in this version.
- **Each evaluation** is recorded in a histogram, so that the slowest are visible. The median column is of samples that take about 20 ms each.
- **Every result** is compared with the first, so that no work can be left out.
- **Processes** differ by about 7% even when they run the same code, so each case has a new one in each round, and the table shows their range. A process that does not settle in 30 s, or changes by more than 10% while it is measured, is measured again. If that does not help, the case is marked with `*` and the command fails.

## What each comparison measures

Each operation parses the definition and every imported environment, evaluates it with full traces, and writes the entire
`esc.Environment` and its diagnostics as JSON. Both engines use Pulumi ESC's test providers and crypter and serve
imports from memory. escape's fixture code is in [testing/fixture.blood](testing/fixture.blood).

Native results compare native builds. WebAssembly (WASM) results compare the released [evaluator for JavaScript](evaluator/README.md) with a benchmark module of Pulumi ESC in the same version of Node. escape's time includes what a host pays for each operation: a new instance, the request and the result as JSON, and suspending for imports, providers, and decryption. Pulumi ESC's module evaluates again and again in one instance, with its fixtures compiled in. The WASI CLI is not measured.

| Result | How to read it |
|---|---|
| **Speedup** | Pulumi ESC's time per operation divided by escape's. A 2× speedup means escape took half as long. Times are medians of 7 samples by default; the raw data also reports the minimum and maximum. |
| **Memory saved** | The percentage reduction from Pulumi ESC's memory use, calculated from the raw measurements before rounding. Native memory is the largest peak resident memory (`VmHWM`) across samples and includes the whole process. WASM memory is the linear memory of a new instance after one evaluation. It does not shrink, so this is the peak. It excludes the rest of Node but includes Go's runtime and heap and the 1 MiB reserved for escape's stack. |
| **Size saved** | The percentage reduction from Pulumi ESC's WASM module size, calculated from raw byte counts before rounding. The results compare sizes both before and after `gzip -9`. Neither module contains debug information. |

The raw data also records escape's WASM stack use: the deepest write into patterned stack space.

A time sample is elapsed wall time divided by the number of operations. For native builds, each sample runs in a separate
process. The repetition count is set separately for each engine so that a sample takes about a second and startup is a small
part of it. Node times the WASM modules in one process each, [once they are steady](#look-for-what-is-slow-in-escape), and
compares every output with the first. A process whose times still change by more than 10% is replaced by a new one, up to
four times.

For each workload, the driver compares the native outputs as parsed JSON and checks that each WASM module returns what its
own native build wrote. A mismatch aborts the run.

`blood run esc_harness.main -- wasm` checks the released evaluator's memory and stack on stress workloads with budgets of
16, 32 and 64 MiB. It fails on a trap, which includes needing more than 128 MiB, or use of more than half the stack.

### Builds used

The [benchmark driver](programs/esc_harness.blood) pins `github.com/pulumi/pulumi/sdk/v3` by version, commit, and module checksum.

| Build | Source and options |
|---|---|
| Pulumi ESC, native | [`runBench`](tools/esc-reference/reference_test.go), compiled into the pinned SDK's test package |
| escape, native | [`ESC_BENCH` branch](programs/main.blood), built with `--release` |
| Pulumi ESC, WASM | [Standalone benchmark program](tools/esc-reference/wasm_main.go), built with `GOOS=js GOARCH=wasm` and `-ldflags='-s -w'` |
| escape, WASM | [Evaluator for JavaScript](evaluator/README.md), built as `npm run build` does |

The [Node host](tools/esc-wasm/run.mjs) runs both. It uses escape's module through `evaluator.js`, with the fixture providers
and crypter in JavaScript, and Pulumi ESC's through Go's `wasm_exec.js`. The Pulumi ESC module includes the evaluator, fixture
providers, and the Go runtime, not the SDK's test binary. Module sizes do not include either JavaScript file.

## Load test

The benchmarks evaluate one definition after another. A service evaluates many at once, and most of them wait for storage,
providers or keys. `blood run esc_harness.main -- load` shows how both engines do then. It takes about 12 minutes and prints
its results without saving them.

- Both engines run in Node on one thread, behind the [same JavaScript host](tools/esc-wasm/load.mjs), and return the whole
  environment with full traces. Pulumi ESC has a [bridge to that host](tools/esc-reference/wasm_host.go), which evaluates each
  definition in a goroutine of one instance. escape uses an instance for each evaluation that overlaps others.
- Half of the evaluations of the `service` mix are settings alone, 35% have an import, a provider and a secret, and 15% have
  three imports, two providers and three secrets. In `service+large`, 1% have 200 objects.
- With clients, each asks again once it has an answer. With a rate, evaluations arrive at random whether others are done or
  not, and one that has to wait counts from when it was due. Those that have not begun at the end are unserved.
- The host takes 1 to 10 ms for each answer. The latency is what an evaluation takes on top of the least that it has to wait,
  which is 12 ms with a provider and an import. escape asks for what does not depend on each other at the same time, and
  Pulumi ESC for one after the other. `none` asks the host the same and evaluates nothing, so it shows what the test itself
  takes.
- Every answer is compared with that of an evaluation alone, and those with the other engine's.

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
- Measurements came from one machine under WSL2, without CPU pinning or frequency control. Speedups and savings can vary on other hardware.
- About 0.3 ms of each WASM evaluation by escape does not depend on the definition; about 0.2 ms of that is making the instance.
  It is most of the time for the smallest workloads, and little of it for `generated-200`.
- The WASM timing uses Node's V8 engine. Other engines can differ, in particular in what a new instance and suspending cost.
- Pulumi ESC's module uses the standard Go toolchain. TinyGo can produce smaller modules but was not tested.
- The two engines serialize object members in different orders. The JSON content is the same.
