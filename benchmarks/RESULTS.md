# escape vs Pulumi ESC benchmark results

## At a glance

| Median across 13 workloads | Native | WebAssembly |
|---|---:|---:|
| Speedup | **9.3×** | **22.6×** |
| Memory saved | **88.4%** | **93.2%** |

Both engines parse and evaluate each workload with full traces, then write JSON.
Speedup divides Pulumi ESC's time by escape's; above 1× favors escape.
Memory and size savings are percentages of Pulumi ESC's measurements.
Native memory is peak process memory. WebAssembly memory is linear memory after 11 evaluations, excluding the Node process.
See the [benchmark method](../BENCHMARKS.md) and [caveats](../BENCHMARKS.md#caveats).

## Native

### Time per operation

![Native time per operation](results.svg)

| Workload | escape | Pulumi ESC | Speedup |
|---|---:|---:|---:|
| `literals` | **19.7 µs** | 214 µs | **10.8×** |
| `interp` | **43.9 µs** | 432 µs | **9.8×** |
| `builtin-concat` | **89.3 µs** | 805 µs | **9.0×** |
| `builtin-toYAML` | **21.1 µs** | 231 µs | **11.0×** |
| `secret-objects` | **29.5 µs** | 270 µs | **9.2×** |
| `open` | **42.5 µs** | 429 µs | **10.1×** |
| `import-merge` | **31.3 µs** | 262 µs | **8.4×** |
| `omnibus` | **95.8 µs** | 780 µs | **8.1×** |
| `generated-200` | **3.99 ms** | 35.0 ms | **8.8×** |
| `chain-1000` | **1.98 ms** | 18.3 ms | **9.3×** |
| `nested-100` | **381 µs** | 68.4 ms | **179×** |
| `imports-20` | **717 µs** | 3.75 ms | **5.2×** |
| `copies-100` | **4.34 ms** | 59.8 ms | **13.8×** |

### Peak process memory

![Native peak process memory](memory.svg)

| Workload | escape | Pulumi ESC | Memory saved |
|---|---:|---:|---:|
| `literals` | **2.9 MiB** | 25.4 MiB | **88.7%** |
| `interp` | **2.9 MiB** | 25.4 MiB | **88.5%** |
| `builtin-concat` | **2.9 MiB** | 25.6 MiB | **88.5%** |
| `builtin-toYAML` | **2.9 MiB** | 25.4 MiB | **88.5%** |
| `secret-objects` | **2.9 MiB** | 25.2 MiB | **88.4%** |
| `open` | **2.9 MiB** | 25.4 MiB | **88.4%** |
| `import-merge` | **3.0 MiB** | 25.8 MiB | **88.5%** |
| `omnibus` | **3.1 MiB** | 25.6 MiB | **87.9%** |
| `generated-200` | **7.1 MiB** | 41.9 MiB | **83.1%** |
| `chain-1000` | **5.5 MiB** | 33.4 MiB | **83.5%** |
| `nested-100` | **3.5 MiB** | 29.2 MiB | **88.1%** |
| `imports-20` | **3.7 MiB** | 26.7 MiB | **86.2%** |
| `copies-100` | **9.4 MiB** | 53.4 MiB | **82.4%** |

## WebAssembly

### Time per operation

![WebAssembly time per operation](wasm.svg)

| Workload | escape | Pulumi ESC | Speedup |
|---|---:|---:|---:|
| `literals` | **33.2 µs** | 838 µs | **25.2×** |
| `interp` | **67.7 µs** | 1.53 ms | **22.7×** |
| `builtin-concat` | **148 µs** | 3.39 ms | **22.9×** |
| `builtin-toYAML` | **35.8 µs** | 825 µs | **23.0×** |
| `secret-objects` | **51.2 µs** | 983 µs | **19.2×** |
| `open` | **69.6 µs** | 1.57 ms | **22.6×** |
| `import-merge` | **55.8 µs** | 983 µs | **17.6×** |
| `omnibus` | **160 µs** | 2.96 ms | **18.6×** |
| `generated-200` | **6.02 ms** | 131 ms | **21.7×** |
| `chain-1000` | **2.88 ms** | 60.7 ms | **21.1×** |
| `nested-100` | **603 µs** | 298 ms | **495×** |
| `imports-20` | **1.14 ms** | 13.2 ms | **11.6×** |
| `copies-100` | **6.34 ms** | 239 ms | **37.8×** |

### Instance memory

![WebAssembly instance memory](wasm-memory.svg)

| Workload | escape | Pulumi ESC | Memory saved |
|---|---:|---:|---:|
| `literals` | **1.2 MiB** | 17.5 MiB | **93.2%** |
| `interp` | **1.3 MiB** | 18.5 MiB | **93.2%** |
| `builtin-concat` | **1.3 MiB** | 20.3 MiB | **93.8%** |
| `builtin-toYAML` | **1.2 MiB** | 18.0 MiB | **93.4%** |
| `secret-objects` | **1.2 MiB** | 18.0 MiB | **93.4%** |
| `open` | **1.3 MiB** | 19.0 MiB | **93.4%** |
| `import-merge` | **1.3 MiB** | 18.5 MiB | **93.2%** |
| `omnibus` | **1.3 MiB** | 20.3 MiB | **93.5%** |
| `generated-200` | **6.3 MiB** | 54.0 MiB | **88.3%** |
| `chain-1000` | **4.3 MiB** | 29.5 MiB | **85.6%** |
| `nested-100` | **1.8 MiB** | 24.5 MiB | **92.9%** |
| `imports-20` | **1.9 MiB** | 21.0 MiB | **91.1%** |
| `copies-100` | **7.6 MiB** | 60.0 MiB | **87.3%** |

### Module size

![WebAssembly module size](wasm-size.svg)

| Format | escape | Pulumi ESC | Size saved |
|---|---:|---:|---:|
| Uncompressed | **1.2 MiB** | 29.2 MiB | **95.8%** |
| gzip -9 | **0.5 MiB** | 6.3 MiB | **92.3%** |

<details>
<summary>Time per operation: minimum and maximum samples</summary>

| Workload | escape, native | escape, WebAssembly | Pulumi ESC, native | Pulumi ESC, WebAssembly |
|---|---:|---:|---:|---:|
| `literals` | **19.2 µs** – **21.2 µs** | **31.8 µs** – **35.3 µs** | 206 µs – 219 µs | 791 µs – 880 µs |
| `interp` | **42.7 µs** – **47.2 µs** | **67.4 µs** – **71.5 µs** | 425 µs – 440 µs | 1.52 ms – 1.66 ms |
| `builtin-concat` | **88.1 µs** – **95.4 µs** | **147 µs** – **160 µs** | 801 µs – 816 µs | 2.98 ms – 3.49 ms |
| `builtin-toYAML` | **20.7 µs** – **22.2 µs** | **35.1 µs** – **37.1 µs** | 219 µs – 270 µs | 817 µs – 871 µs |
| `secret-objects` | **28.7 µs** – **31.8 µs** | **50.3 µs** – **53.1 µs** | 260 µs – 294 µs | 967 µs – 999 µs |
| `open` | **40.5 µs** – **46.0 µs** | **66.4 µs** – **73.0 µs** | 426 µs – 444 µs | 1.56 ms – 1.60 ms |
| `import-merge` | **30.5 µs** – **32.1 µs** | **53.4 µs** – **56.6 µs** | 258 µs – 267 µs | 959 µs – 1.05 ms |
| `omnibus` | **90.6 µs** – **102 µs** | **155 µs** – **164 µs** | 774 µs – 837 µs | 2.86 ms – 3.12 ms |
| `generated-200` | **3.83 ms** – **4.07 ms** | **5.87 ms** – **6.28 ms** | 34.4 ms – 35.6 ms | 128 ms – 140 ms |
| `chain-1000` | **1.92 ms** – **2.08 ms** | **2.87 ms** – **3.18 ms** | 17.8 ms – 18.8 ms | 56.0 ms – 63.9 ms |
| `nested-100` | **370 µs** – **401 µs** | **593 µs** – **639 µs** | 67.2 ms – 69.8 ms | 290 ms – 319 ms |
| `imports-20` | **677 µs** – **744 µs** | **1.11 ms** – **1.16 ms** | 3.68 ms – 3.81 ms | 13.0 ms – 14.3 ms |
| `copies-100` | **4.13 ms** – **4.73 ms** | **6.11 ms** – **7.32 ms** | 57.0 ms – 61.6 ms | 231 ms – 250 ms |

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
