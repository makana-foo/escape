# escape vs Pulumi ESC benchmark results

## At a glance

| Median across 13 workloads | Native | WebAssembly |
|---|---:|---:|
| Speedup | **9.4×** | **4.1×** |
| Memory saved | **87.9%** | **92.4%** |

Both engines parse and evaluate each workload with full traces, then write JSON.
Speedup divides Pulumi ESC's time by escape's; above 1× favors escape.
Memory and size savings are percentages of Pulumi ESC's measurements.
WebAssembly measures the [evaluator for JavaScript](../evaluator/README.md) as released: its time includes a new instance for each evaluation, while Pulumi ESC's module reuses one.
Native memory is peak process memory. WebAssembly memory is the linear memory of a new instance after one evaluation, excluding the rest of the Node process.
See the [benchmark method](../BENCHMARKS.md) and [caveats](../BENCHMARKS.md#caveats).

## Native

### Time per operation

![Native time per operation](results.svg)

| Workload | escape | Pulumi ESC | Speedup |
|---|---:|---:|---:|
| `literals` | **19.7 µs** | 213 µs | **10.8×** |
| `interp` | **42.5 µs** | 423 µs | **9.9×** |
| `builtin-concat` | **88.5 µs** | 828 µs | **9.4×** |
| `builtin-toYAML` | **21.7 µs** | 221 µs | **10.2×** |
| `secret-objects` | **31.0 µs** | 286 µs | **9.2×** |
| `open` | **44.4 µs** | 450 µs | **10.1×** |
| `import-merge` | **33.0 µs** | 266 µs | **8.1×** |
| `omnibus` | **97.7 µs** | 783 µs | **8.0×** |
| `generated-200` | **4.20 ms** | 36.0 ms | **8.6×** |
| `chain-1000` | **2.05 ms** | 18.1 ms | **8.8×** |
| `nested-100` | **366 µs** | 68.8 ms | **188×** |
| `imports-20` | **710 µs** | 3.81 ms | **5.4×** |
| `copies-100` | **3.91 ms** | 57.7 ms | **14.8×** |

### Peak process memory

![Native peak process memory](memory.svg)

| Workload | escape | Pulumi ESC | Memory saved |
|---|---:|---:|---:|
| `literals` | **3.0 MiB** | 25.3 MiB | **88.1%** |
| `interp` | **3.0 MiB** | 25.1 MiB | **88.1%** |
| `builtin-concat` | **3.1 MiB** | 25.7 MiB | **87.9%** |
| `builtin-toYAML` | **3.0 MiB** | 25.4 MiB | **88.1%** |
| `secret-objects` | **3.1 MiB** | 25.1 MiB | **87.6%** |
| `open` | **3.1 MiB** | 24.9 MiB | **87.6%** |
| `import-merge` | **3.1 MiB** | 25.6 MiB | **88.0%** |
| `omnibus` | **3.1 MiB** | 26.1 MiB | **88.1%** |
| `generated-200` | **7.2 MiB** | 41.6 MiB | **82.8%** |
| `chain-1000` | **5.6 MiB** | 33.4 MiB | **83.2%** |
| `nested-100` | **3.4 MiB** | 30.7 MiB | **88.9%** |
| `imports-20` | **4.0 MiB** | 26.8 MiB | **85.0%** |
| `copies-100` | **9.5 MiB** | 56.7 MiB | **83.3%** |

## WebAssembly

### Time per operation

![WebAssembly time per operation](wasm.svg)

| Workload | escape | Pulumi ESC | Speedup |
|---|---:|---:|---:|
| `literals` | **338 µs** | 790 µs | **2.3×** |
| `interp` | **419 µs** | 1.55 ms | **3.7×** |
| `builtin-concat` | **579 µs** | 2.96 ms | **5.1×** |
| `builtin-toYAML` | **342 µs** | 850 µs | **2.5×** |
| `secret-objects` | **434 µs** | 1.05 ms | **2.4×** |
| `open` | **485 µs** | 1.59 ms | **3.3×** |
| `import-merge` | **444 µs** | 1.01 ms | **2.3×** |
| `omnibus` | **760 µs** | 3.10 ms | **4.1×** |
| `generated-200` | **10.0 ms** | 137 ms | **13.7×** |
| `chain-1000` | **5.49 ms** | 60.5 ms | **11.0×** |
| `nested-100` | **1.60 ms** | 303 ms | **189×** |
| `imports-20` | **2.03 ms** | 13.1 ms | **6.4×** |
| `copies-100` | **11.4 ms** | 217 ms | **19.1×** |

### Instance memory

![WebAssembly instance memory](wasm-memory.svg)

| Workload | escape | Pulumi ESC | Memory saved |
|---|---:|---:|---:|
| `literals` | **1.2 MiB** | 16.5 MiB | **92.8%** |
| `interp` | **1.3 MiB** | 17.0 MiB | **92.6%** |
| `builtin-concat` | **1.3 MiB** | 17.0 MiB | **92.6%** |
| `builtin-toYAML` | **1.2 MiB** | 16.5 MiB | **92.8%** |
| `secret-objects` | **1.2 MiB** | 16.5 MiB | **92.8%** |
| `open` | **1.3 MiB** | 17.0 MiB | **92.6%** |
| `import-merge` | **1.3 MiB** | 16.5 MiB | **92.4%** |
| `omnibus` | **1.3 MiB** | 17.0 MiB | **92.3%** |
| `generated-200` | **6.3 MiB** | 34.3 MiB | **81.6%** |
| `chain-1000` | **4.3 MiB** | 27.0 MiB | **84.0%** |
| `nested-100` | **2.0 MiB** | 23.0 MiB | **91.3%** |
| `imports-20` | **1.8 MiB** | 19.0 MiB | **90.5%** |
| `copies-100` | **7.6 MiB** | 32.0 MiB | **76.2%** |

### Module size

![WebAssembly module size](wasm-size.svg)

| Format | escape | Pulumi ESC | Size saved |
|---|---:|---:|---:|
| Uncompressed | **1.4 MiB** | 29.2 MiB | **95.1%** |
| gzip -9 | **0.6 MiB** | 6.3 MiB | **91.1%** |

<details>
<summary>Time per operation: minimum and maximum samples</summary>

| Workload | escape, native | escape, WebAssembly | Pulumi ESC, native | Pulumi ESC, WebAssembly |
|---|---:|---:|---:|---:|
| `literals` | **19.5 µs** – **20.3 µs** | **330 µs** – **363 µs** | 209 µs – 231 µs | 778 µs – 836 µs |
| `interp` | **41.3 µs** – **46.3 µs** | **407 µs** – **437 µs** | 414 µs – 444 µs | 1.51 ms – 1.60 ms |
| `builtin-concat` | **85.2 µs** – **92.6 µs** | **547 µs** – **599 µs** | 800 µs – 835 µs | 2.93 ms – 3.00 ms |
| `builtin-toYAML` | **21.1 µs** – **22.8 µs** | **336 µs** – **348 µs** | 218 µs – 223 µs | 830 µs – 888 µs |
| `secret-objects` | **30.0 µs** – **32.0 µs** | **400 µs** – **451 µs** | 262 µs – 289 µs | 1.00 ms – 1.12 ms |
| `open` | **41.2 µs** – **47.4 µs** | **461 µs** – **504 µs** | 429 µs – 461 µs | 1.57 ms – 1.64 ms |
| `import-merge` | **31.6 µs** – **34.4 µs** | **438 µs** – **445 µs** | 259 µs – 287 µs | 960 µs – 1.07 ms |
| `omnibus` | **94.0 µs** – **99.0 µs** | **725 µs** – **789 µs** | 778 µs – 812 µs | 3.07 ms – 3.52 ms |
| `generated-200` | **4.08 ms** – **4.46 ms** | **9.50 ms** – **10.7 ms** | 34.9 ms – 37.5 ms | 128 ms – 147 ms |
| `chain-1000` | **1.98 ms** – **2.10 ms** | **5.35 ms** – **5.75 ms** | 17.5 ms – 18.8 ms | 58.2 ms – 63.5 ms |
| `nested-100` | **361 µs** – **379 µs** | **1.47 ms** – **1.71 ms** | 67.1 ms – 74.0 ms | 287 ms – 313 ms |
| `imports-20` | **692 µs** – **735 µs** | **2.00 ms** – **2.11 ms** | 3.67 ms – 3.97 ms | 12.4 ms – 13.5 ms |
| `copies-100` | **3.78 ms** – **4.05 ms** | **11.0 ms** – **11.8 ms** | 54.9 ms – 59.3 ms | 215 ms – 222 ms |

</details>

## Test setup

| Setting | Value |
|---|---|
| Revision | `2b5b67c5f0f4` |
| CPU | AMD Ryzen 9 3900X 12-Core Processor, 24 threads |
| OS | Linux 6.18.58.1-microsoft-standard-WSL2 x86_64 |
| escape | built with `blood 0.0.28 (#de7e0ab5, store vintage #b6a0044a)` |
| Pulumi ESC | `github.com/pulumi/pulumi/sdk/v3@v3.283.0 (7642fa4892ea3fea59d47b1d54c40b87c85d41e2)`, built with `go version go1.26.12 linux/amd64` |
| WASM host | Node `v26.15.1` |
| escape's peak WASM stack use | 66 KiB of 1 MiB |
| Time samples | 7 per engine, workload, and target |

Data: [results.json](results.json). Regenerate this page with `blood run esc_harness.main -- chart`.
