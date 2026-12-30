# escape vs Pulumi ESC benchmark results

Both engines parse and evaluate each workload with full traces, then write JSON.
Ratios divide Pulumi ESC's measurement by escape's. Above 1× means escape took less time, used less memory, or had a smaller module.

| Median ratio across 13 workloads | Native | WASM |
|---|---:|---:|
| Time per operation | 9.3× | 22.6× |
| Memory | 8.6× | 14.8× |

Native memory is peak process memory. WASM memory is linear memory after 11 evaluations, excluding the Node process.
See the [benchmark method](../BENCHMARKS.md) and [caveats](../BENCHMARKS.md#caveats).

## Native

### Time per operation

![Native time per operation](results.svg)

| Workload | Pulumi ESC | escape | Pulumi ESC / escape |
|---|---:|---:|---:|
| `literals` | 214 µs | 19.7 µs | 10.8× |
| `interp` | 432 µs | 43.9 µs | 9.8× |
| `builtin-concat` | 805 µs | 89.3 µs | 9.0× |
| `builtin-toYAML` | 231 µs | 21.1 µs | 11.0× |
| `secret-objects` | 270 µs | 29.5 µs | 9.2× |
| `open` | 429 µs | 42.5 µs | 10.1× |
| `import-merge` | 262 µs | 31.3 µs | 8.4× |
| `omnibus` | 780 µs | 95.8 µs | 8.1× |
| `generated-200` | 35.0 ms | 3.99 ms | 8.8× |
| `chain-1000` | 18.3 ms | 1.98 ms | 9.3× |
| `nested-100` | 68.4 ms | 381 µs | 179× |
| `imports-20` | 3.75 ms | 717 µs | 5.2× |
| `copies-100` | 59.8 ms | 4.34 ms | 13.8× |

### Peak process memory

![Native peak process memory](memory.svg)

| Workload | Pulumi ESC | escape | Pulumi ESC / escape |
|---|---:|---:|---:|
| `literals` | 25.4 MiB | 2.9 MiB | 8.9× |
| `interp` | 25.4 MiB | 2.9 MiB | 8.7× |
| `builtin-concat` | 25.6 MiB | 2.9 MiB | 8.7× |
| `builtin-toYAML` | 25.4 MiB | 2.9 MiB | 8.7× |
| `secret-objects` | 25.2 MiB | 2.9 MiB | 8.6× |
| `open` | 25.4 MiB | 2.9 MiB | 8.6× |
| `import-merge` | 25.8 MiB | 3.0 MiB | 8.7× |
| `omnibus` | 25.6 MiB | 3.1 MiB | 8.3× |
| `generated-200` | 41.9 MiB | 7.1 MiB | 5.9× |
| `chain-1000` | 33.4 MiB | 5.5 MiB | 6.1× |
| `nested-100` | 29.2 MiB | 3.5 MiB | 8.4× |
| `imports-20` | 26.7 MiB | 3.7 MiB | 7.2× |
| `copies-100` | 53.4 MiB | 9.4 MiB | 5.7× |

## WASM

### Time per operation

![WASM time per operation](wasm.svg)

| Workload | Pulumi ESC | escape | Pulumi ESC / escape |
|---|---:|---:|---:|
| `literals` | 838 µs | 33.2 µs | 25.2× |
| `interp` | 1.53 ms | 67.7 µs | 22.7× |
| `builtin-concat` | 3.39 ms | 148 µs | 22.9× |
| `builtin-toYAML` | 825 µs | 35.8 µs | 23.0× |
| `secret-objects` | 983 µs | 51.2 µs | 19.2× |
| `open` | 1.57 ms | 69.6 µs | 22.6× |
| `import-merge` | 983 µs | 55.8 µs | 17.6× |
| `omnibus` | 2.96 ms | 160 µs | 18.6× |
| `generated-200` | 131 ms | 6.02 ms | 21.7× |
| `chain-1000` | 60.7 ms | 2.88 ms | 21.1× |
| `nested-100` | 298 ms | 603 µs | 495× |
| `imports-20` | 13.2 ms | 1.14 ms | 11.6× |
| `copies-100` | 239 ms | 6.34 ms | 37.8× |

### Instance memory

![WASM instance memory](wasm-memory.svg)

| Workload | Pulumi ESC | escape | Pulumi ESC / escape |
|---|---:|---:|---:|
| `literals` | 17.5 MiB | 1.2 MiB | 14.7× |
| `interp` | 18.5 MiB | 1.3 MiB | 14.8× |
| `builtin-concat` | 20.3 MiB | 1.3 MiB | 16.2× |
| `builtin-toYAML` | 18.0 MiB | 1.2 MiB | 15.2× |
| `secret-objects` | 18.0 MiB | 1.2 MiB | 15.2× |
| `open` | 19.0 MiB | 1.3 MiB | 15.2× |
| `import-merge` | 18.5 MiB | 1.3 MiB | 14.8× |
| `omnibus` | 20.3 MiB | 1.3 MiB | 15.4× |
| `generated-200` | 54.0 MiB | 6.3 MiB | 8.6× |
| `chain-1000` | 29.5 MiB | 4.3 MiB | 6.9× |
| `nested-100` | 24.5 MiB | 1.8 MiB | 14.0× |
| `imports-20` | 21.0 MiB | 1.9 MiB | 11.2× |
| `copies-100` | 60.0 MiB | 7.6 MiB | 7.9× |

### Module size

![WASM module size](wasm-size.svg)

| Format | Pulumi ESC | escape | Pulumi ESC / escape |
|---|---:|---:|---:|
| Uncompressed | 29.2 MiB | 1.2 MiB | 24.1× |
| gzip -9 | 6.3 MiB | 0.5 MiB | 13.1× |

<details>
<summary>Time per operation: minimum and maximum samples</summary>

| Workload | Pulumi ESC, native | escape, native | Pulumi ESC, WASM | escape, WASM |
|---|---:|---:|---:|---:|
| `literals` | 206 µs – 219 µs | 19.2 µs – 21.2 µs | 791 µs – 880 µs | 31.8 µs – 35.3 µs |
| `interp` | 425 µs – 440 µs | 42.7 µs – 47.2 µs | 1.52 ms – 1.66 ms | 67.4 µs – 71.5 µs |
| `builtin-concat` | 801 µs – 816 µs | 88.1 µs – 95.4 µs | 2.98 ms – 3.49 ms | 147 µs – 160 µs |
| `builtin-toYAML` | 219 µs – 270 µs | 20.7 µs – 22.2 µs | 817 µs – 871 µs | 35.1 µs – 37.1 µs |
| `secret-objects` | 260 µs – 294 µs | 28.7 µs – 31.8 µs | 967 µs – 999 µs | 50.3 µs – 53.1 µs |
| `open` | 426 µs – 444 µs | 40.5 µs – 46.0 µs | 1.56 ms – 1.60 ms | 66.4 µs – 73.0 µs |
| `import-merge` | 258 µs – 267 µs | 30.5 µs – 32.1 µs | 959 µs – 1.05 ms | 53.4 µs – 56.6 µs |
| `omnibus` | 774 µs – 837 µs | 90.6 µs – 102 µs | 2.86 ms – 3.12 ms | 155 µs – 164 µs |
| `generated-200` | 34.4 ms – 35.6 ms | 3.83 ms – 4.07 ms | 128 ms – 140 ms | 5.87 ms – 6.28 ms |
| `chain-1000` | 17.8 ms – 18.8 ms | 1.92 ms – 2.08 ms | 56.0 ms – 63.9 ms | 2.87 ms – 3.18 ms |
| `nested-100` | 67.2 ms – 69.8 ms | 370 µs – 401 µs | 290 ms – 319 ms | 593 µs – 639 µs |
| `imports-20` | 3.68 ms – 3.81 ms | 677 µs – 744 µs | 13.0 ms – 14.3 ms | 1.11 ms – 1.16 ms |
| `copies-100` | 57.0 ms – 61.6 ms | 4.13 ms – 4.73 ms | 231 ms – 250 ms | 6.11 ms – 7.32 ms |

</details>

## Test setup

| Setting | Value |
|---|---|
| Revision | `c2cf62786e07` |
| CPU | AMD Ryzen 9 3900X 12-Core Processor, 24 threads |
| OS | Linux 6.18.58.1-microsoft-standard-WSL2 x86_64 |
| escape | built with `blood 0.0.27 (#b574eb11, store vintage #b6a0044a)` |
| Pulumi ESC | `github.com/pulumi/pulumi/sdk/v3@v3.283.0 (7642fa4892ea3fea59d47b1d54c40b87c85d41e2)`, built with `go version go1.26.12 linux/amd64` |
| WASM host | Node `v26.15.1` |
| escape's peak WASM stack use | 64 KiB of 1 MiB |
| Time samples | 7 per engine, workload, and target |

Data: [results.json](results.json). Regenerate this page with `blood run esc_harness.main -- chart`.
