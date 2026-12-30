# How escape is compared with Pulumi ESC

Results: [benchmarks/RESULTS.md](benchmarks/RESULTS.md), raw data in [benchmarks/results.json](benchmarks/results.json).

## Reproduce

```sh
blood run esc_harness.main -- setup          # Go and Node, checksum-pinned
blood run esc_harness.main -- bench          # print timings
blood run esc_harness.main -- bench --write  # also regenerate benchmarks/
blood run esc_harness.main -- chart          # redraw benchmarks/ from results.json, without measuring
```

A Blood toolchain is also needed; the published results record its version. To time a subset, name the
workloads: `blood run esc_harness.main -- bench omnibus generated-1000`. To reproduce published figures, check out the
revision listed with them.

`blood bench` times the stages of an evaluation on their own, and `blood bench --hw` counts their instructions, which
vary far less than time does. The benchmarks are in [programs/esc_bench.blood](programs/esc_bench.blood).

## What is timed

Each engine does the same work in a loop inside one process:

1. parse the definition and every environment it imports,
2. evaluate it, recording full traces,
3. serialize the whole `esc.Environment` and its diagnostics to JSON.

| | Source |
|---|---|
| Pulumi ESC | `runBench` in [reference_test.go](tools/esc-reference/reference_test.go), compiled into the pinned SDK's own test package |
| escape | the `ESC_BENCH` branch of [programs/main.blood](programs/main.blood), built with `--release` |
| Pulumi ESC, WASM | [tools/esc-reference/wasm_main.go](tools/esc-reference/wasm_main.go), built with `GOOS=js GOARCH=wasm` and `-ldflags='-s -w'` |
| escape, WASM | [wasm/esc_wasm.blood](wasm/esc_wasm.blood), built with `--release` for `wasm32-unknown-unknown` |
| Driver | `bench` in [programs/esc_harness.blood](programs/esc_harness.blood) |

All use upstream's test providers and crypter (escape's copies are in [testing/fixture.blood](testing/fixture.blood))
and serve imports from memory. The reference is `github.com/pulumi/pulumi/sdk/v3`, pinned by version, commit
and module checksum at the top of the driver.

Native builds are compared only with native builds, and WASM modules only with WASM modules. Both modules run in the
same Node, hosted by [tools/esc-wasm/run.mjs](tools/esc-wasm/run.mjs). Pulumi ESC's is a program of its own, not the
test binary, so that its size is that of the evaluator, the fixture providers and the Go runtime.

## Measurement

- Before timing a workload, the outputs of escape and Pulumi ESC are compared as parsed JSON, and the checksum of what each
  WASM module wrote with that of its native build. A difference aborts the run.
- A sample is the wall time of one process divided by its repetitions. Repetitions are calibrated per engine
  so that a sample takes about a second, which makes process startup a small part of it.
- The table reports the median of 7 samples, with the minimum and maximum.
- A WASM module is timed inside Node, once V8 has had about as long as a sample to optimize it. escape's may have no
  imports, and Go's has those of the toolchain's `wasm_exec.js`. Every repetition has to write the same, and twice the repetitions have to take about twice as long.

## Memory and size

- Native: the peak resident memory (`VmHWM`) each process reports about itself after its repetitions, the largest of
  the samples. It includes the runtime and the program, and for Go what its garbage collector lets accumulate.
- WASM: the size of all of an instance's memory after 11 evaluations in separate calls. It never shrinks, so that is
  its peak. It includes Go's runtime and heap, and for escape 1 MiB set aside for the stack.
- Size: each module's file, and the same compressed with `gzip -9`. Neither has debug information.
- Stack: the free part of the module's stack is filled with a pattern first, and the lowest byte that changed shows how
  far it was used. That call is one that could be suspended, which gives it the smaller engine stack such calls get.

`blood run esc_harness.main -- wasm` measures the same for definitions made to take much memory or stack, with budgets
of 16, 32 and 48 MiB, and fails if one traps or takes more than 128 MiB or half of the stack.

## Workloads

Those without a number are upstream evaluator fixtures, unchanged. The others are built by
[programs/esc_shapes.blood](programs/esc_shapes.blood) at the size they name:

| Workload | Is |
|---|---|
| `generated-200` | 200 objects that reference their predecessor, with a `fn::join` and a `fn::secret` each |
| `chain-1000` | 1,000 keys that each reference the next |
| `nested-100` | a list nested 100 levels deep |
| `imports-20` | 20 environments that each import the next and merge over it |
| `copies-100` | 100 references to a list of 101 strings |

## Caveats

- Providers are trivial test doubles, so these figures measure the evaluator. With real providers, network
  calls would dominate.
- Pulumi ESC runs with Go's default garbage collector settings and may use other cores for collection. escape's
  evaluation is single-threaded. Only wall time is measured, not CPU time.
- One machine, under WSL2, with no CPU pinning or frequency control. Expect ratios to move on other hardware.
- WASM is timed in Node, whose engine is V8. With escape's module, JavaScriptCore, in Bun 1.5.0, was 4% to 13% faster
  on five of the workloads, with the same output and the same instance memory.
- Go's module is built with the standard toolchain. TinyGo, which makes smaller ones, was not tried.
- The two serializers order object members differently; the content is the same.
