# Benchmark methodology

Results: [benchmarks/RESULTS.md](benchmarks/RESULTS.md), raw data in [benchmarks/results.json](benchmarks/results.json).

## Reproduce

```sh
blood run esc_harness.main -- setup          # Go, checksum-pinned
blood run esc_harness.main -- bench          # print timings
blood run esc_harness.main -- bench --write  # also regenerate benchmarks/
```

A Blood toolchain is also needed; the published results record its version. To time a subset, name the
workloads: `blood run esc_harness.main -- bench omnibus generated-1000`. To reproduce published figures, check out the
revision listed with them.

## What is timed

Each engine does the same work in a loop inside one process:

1. parse the definition and every environment it imports,
2. evaluate it, recording full traces,
3. serialize the whole `esc.Environment` and its diagnostics to JSON.

| | Source |
|---|---|
| Go | `runBench` in [reference_test.go](tools/esc-reference/reference_test.go), compiled into the pinned SDK's own test package |
| Blood | the `ESC_BENCH` branch of [main.blood](main.blood), built with `--release` |
| Driver | `bench` in [programs/esc_harness.blood](programs/esc_harness.blood) |

Both use upstream's test providers and crypter (Blood's copies are in [testing/fixture.blood](testing/fixture.blood))
and serve imports from memory. The reference is `github.com/pulumi/pulumi/sdk/v3`, pinned by version, commit
and module checksum at the top of the driver.

## Measurement

- Before timing a workload, the two outputs are compared as parsed JSON. A difference aborts the run.
- A sample is the wall time of one process divided by its repetitions. Repetitions are calibrated per engine
  so that a sample takes about a second, which makes process startup a small part of it.
- The table reports the median of 7 samples, with the minimum and maximum.

## Workloads

All but one are upstream evaluator fixtures, unchanged. `generated-200` is built by `generated()` in the
driver: 200 objects that reference their predecessor, with a `fn::join` and a `fn::secret` each.

## Caveats

- Providers are trivial test doubles, so these figures measure the evaluator. With real providers, network
  calls would dominate.
- Go runs with its default garbage collector settings and may use other cores for collection. Blood's
  evaluation is single-threaded. Only wall time is measured, not CPU time or memory.
- One machine, under WSL2, with no CPU pinning or frequency control. Expect ratios to move on other hardware.
- The two serializers order object members differently; the content is the same.
