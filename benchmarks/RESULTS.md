# escape vs Pulumi ESC

- **Native:** `escape` is 11.7× faster, with 8.1× less memory.
- **WASM:** `escape` is 22.5× faster, with 14.8× less memory, in a module 18.6× smaller.

Medians over 13 workloads, measured as [BENCHMARKS.md](../BENCHMARKS.md) describes and with its
[caveats](../BENCHMARKS.md#caveats).

## Native

![Time per operation, native](results.svg)

| Workload | Pulumi ESC | escape | times as fast |
|---|---:|---:|---:|
| `literals` | 305 µs | 21.7 µs | **14.1×** |
| `interp` | 556 µs | 47.3 µs | **11.8×** |
| `builtin-concat` | 1.04 ms | 93.7 µs | **11.1×** |
| `builtin-toYAML` | 334 µs | 23.6 µs | **14.2×** |
| `secret-objects` | 374 µs | 32.0 µs | **11.7×** |
| `open` | 548 µs | 44.2 µs | **12.4×** |
| `import-merge` | 362 µs | 34.5 µs | **10.5×** |
| `omnibus` | 993 µs | 100 µs | **9.9×** |
| `generated-200` | 35.8 ms | 4.69 ms | **7.6×** |
| `chain-1000` | 18.3 ms | 2.18 ms | **8.4×** |
| `nested-100` | 67.2 ms | 388 µs | **173×** |
| `imports-20` | 4.67 ms | 728 µs | **6.4×** |
| `copies-100` | 56.9 ms | 4.87 ms | **11.7×** |

![Peak memory of the process, native](memory.svg)

| Workload | Pulumi ESC | escape | times less |
|---|---:|---:|---:|
| `literals` | 23.7 MiB | 3.0 MiB | **7.8×** |
| `interp` | 23.8 MiB | 2.9 MiB | **8.2×** |
| `builtin-concat` | 25.0 MiB | 3.0 MiB | **8.3×** |
| `builtin-toYAML` | 24.0 MiB | 3.0 MiB | **8.1×** |
| `secret-objects` | 24.1 MiB | 2.9 MiB | **8.3×** |
| `open` | 24.5 MiB | 2.9 MiB | **8.5×** |
| `import-merge` | 24.3 MiB | 3.0 MiB | **8.2×** |
| `omnibus` | 24.1 MiB | 3.0 MiB | **8.0×** |
| `generated-200` | 44.5 MiB | 7.1 MiB | **6.3×** |
| `chain-1000` | 31.8 MiB | 5.4 MiB | **5.9×** |
| `nested-100` | 30.7 MiB | 3.3 MiB | **9.4×** |
| `imports-20` | 24.6 MiB | 3.6 MiB | **6.8×** |
| `copies-100` | 62.1 MiB | 9.2 MiB | **6.7×** |

## WASM

![Time per operation, WASM](wasm.svg)

| Workload | Pulumi ESC | escape | times as fast |
|---|---:|---:|---:|
| `literals` | 833 µs | 34.8 µs | **23.9×** |
| `interp` | 1.66 ms | 73.8 µs | **22.5×** |
| `builtin-concat` | 3.11 ms | 149 µs | **20.8×** |
| `builtin-toYAML` | 942 µs | 37.9 µs | **24.9×** |
| `secret-objects` | 1.08 ms | 54.5 µs | **19.8×** |
| `open` | 1.65 ms | 68.9 µs | **24.0×** |
| `import-merge` | 1.09 ms | 60.4 µs | **18.0×** |
| `omnibus` | 3.18 ms | 167 µs | **19.1×** |
| `generated-200` | 145 ms | 6.36 ms | **22.8×** |
| `chain-1000` | 59.5 ms | 3.17 ms | **18.8×** |
| `nested-100` | 283 ms | 625 µs | **452×** |
| `imports-20` | 13.2 ms | 1.10 ms | **12.1×** |
| `copies-100` | 239 ms | 6.89 ms | **34.6×** |

![Memory of a module instance, WASM](wasm-memory.svg)

| Workload | Pulumi ESC | escape | times less |
|---|---:|---:|---:|
| `literals` | 17.5 MiB | 1.2 MiB | **14.7×** |
| `interp` | 18.5 MiB | 1.3 MiB | **14.8×** |
| `builtin-concat` | 20.3 MiB | 1.3 MiB | **16.2×** |
| `builtin-toYAML` | 18.0 MiB | 1.2 MiB | **15.2×** |
| `secret-objects` | 18.0 MiB | 1.2 MiB | **15.2×** |
| `open` | 19.0 MiB | 1.3 MiB | **15.2×** |
| `import-merge` | 18.5 MiB | 1.3 MiB | **14.8×** |
| `omnibus` | 20.3 MiB | 1.3 MiB | **15.4×** |
| `generated-200` | 54.0 MiB | 6.3 MiB | **8.6×** |
| `chain-1000` | 33.0 MiB | 4.3 MiB | **7.8×** |
| `nested-100` | 24.5 MiB | 1.8 MiB | **14.0×** |
| `imports-20` | 21.5 MiB | 1.9 MiB | **11.5×** |
| `copies-100` | 44.0 MiB | 7.6 MiB | **5.8×** |

![Module size, WASM](wasm-size.svg)

| | Pulumi ESC | escape | times smaller |
|---|---:|---:|---:|
| module | 29.2 MiB | 1.2 MiB | **24.1×** |
| gzip -9 | 6.3 MiB | 0.5 MiB | **13.1×** |

<details>
<summary>Fastest and slowest sample</summary>

| Workload | Pulumi ESC | escape | Pulumi ESC, WASM | escape, WASM |
|---|---:|---:|---:|---:|
| `literals` | 298 µs – 320 µs | 21.4 µs – 22.0 µs | 790 µs – 870 µs | 34.6 µs – 34.9 µs |
| `interp` | 553 µs – 567 µs | 47.0 µs – 47.3 µs | 1.64 ms – 1.72 ms | 72.2 µs – 75.5 µs |
| `builtin-concat` | 1.00 ms – 1.06 ms | 93.4 µs – 99.3 µs | 2.99 ms – 3.28 ms | 148 µs – 162 µs |
| `builtin-toYAML` | 318 µs – 337 µs | 23.2 µs – 26.3 µs | 942 µs – 976 µs | 37.4 µs – 39.2 µs |
| `secret-objects` | 362 µs – 377 µs | 31.9 µs – 32.5 µs | 1.04 ms – 1.10 ms | 54.2 µs – 55.2 µs |
| `open` | 533 µs – 559 µs | 44.1 µs – 47.2 µs | 1.65 ms – 1.76 ms | 68.7 µs – 70.0 µs |
| `import-merge` | 340 µs – 373 µs | 33.8 µs – 34.6 µs | 1.03 ms – 1.10 ms | 58.3 µs – 61.5 µs |
| `omnibus` | 926 µs – 1.02 ms | 98.7 µs – 101 µs | 3.09 ms – 3.21 ms | 167 µs – 178 µs |
| `generated-200` | 35.8 ms – 36.7 ms | 4.51 ms – 4.76 ms | 120 ms – 145 ms | 6.33 ms – 6.37 ms |
| `chain-1000` | 18.1 ms – 18.8 ms | 2.15 ms – 2.22 ms | 57.7 ms – 65.1 ms | 3.10 ms – 3.20 ms |
| `nested-100` | 63.7 ms – 68.6 ms | 379 µs – 391 µs | 275 ms – 284 ms | 623 µs – 634 µs |
| `imports-20` | 4.60 ms – 4.79 ms | 724 µs – 740 µs | 13.0 ms – 14.0 ms | 1.10 ms – 1.25 ms |
| `copies-100` | 54.8 ms – 57.4 ms | 4.73 ms – 5.01 ms | 214 ms – 248 ms | 6.80 ms – 7.36 ms |

</details>

## Measured with

| | |
|---|---|
| Revision | `c46e93edf253-dirty` |
| CPU | AMD Ryzen 9 3900X 12-Core Processor, 24 threads |
| OS | Linux 6.18.58.1-microsoft-standard-WSL2 x86_64 |
| escape | built with `blood 0.0.27 (#b574eb11, store vintage #b6a0044a)` |
| Pulumi ESC | `github.com/pulumi/pulumi/sdk/v3@v3.283.0 (7642fa4892ea3fea59d47b1d54c40b87c85d41e2)`, built with `go version go1.26.12 linux/amd64` |
| WASM host | Node `v26.15.1` |
| escape's stack, WASM | at most 64 KiB of 1 MiB |
| Samples | 3 for each |

Generated by `blood run esc_harness.main -- bench --write` from [results.json](results.json); do not edit.
