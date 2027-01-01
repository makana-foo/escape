# escape vs Pulumi ESC benchmark results

## At a glance

| Median across 13 workloads | Native | WebAssembly |
|---|---:|---:|
| Speedup | **10.1×** | **17.3×** |
| Memory saved | **88.8%** | **92.4%** |

Both engines parse and evaluate each workload with full traces, then write JSON.
Speedup divides Pulumi ESC's time by escape's; above 1× favors escape.
Memory and size savings are percentages of Pulumi ESC's measurements.
WebAssembly measures the [evaluator for JavaScript](../evaluator/README.md) as released: its time includes the request and result as JSON and calls to a JavaScript host, while Pulumi ESC's module has its fixtures compiled in. Both use an instance again.
Native memory is peak process memory. WebAssembly memory is the linear memory of a new instance after one evaluation, excluding the rest of the Node process.
See the [benchmark method](../BENCHMARKS.md) and [caveats](../BENCHMARKS.md#caveats).

## Native

### Time per operation

![Native time per operation](results.svg)

| Workload | escape | Pulumi ESC | Speedup |
|---|---:|---:|---:|
| `literals` | **17.8 µs** | 213 µs | **11.9×** |
| `interp` | **41.5 µs** | 420 µs | **10.1×** |
| `builtin-concat` | **83.3 µs** | 837 µs | **10.0×** |
| `builtin-toYAML` | **19.3 µs** | 227 µs | **11.8×** |
| `secret-objects` | **27.7 µs** | 263 µs | **9.5×** |
| `open` | **36.2 µs** | 433 µs | **12.0×** |
| `import-merge` | **30.8 µs** | 262 µs | **8.5×** |
| `omnibus` | **85.3 µs** | 778 µs | **9.1×** |
| `generated-200` | **3.57 ms** | 34.5 ms | **9.6×** |
| `chain-1000` | **1.77 ms** | 17.5 ms | **9.9×** |
| `nested-100` | **320 µs** | 66.0 ms | **207×** |
| `imports-20` | **307 µs** | 3.81 ms | **12.4×** |
| `copies-100` | **2.95 ms** | 56.4 ms | **19.1×** |

### Peak process memory

![Native peak process memory](memory.svg)

| Workload | escape | Pulumi ESC | Memory saved |
|---|---:|---:|---:|
| `literals` | **2.8 MiB** | 25.7 MiB | **89.1%** |
| `interp` | **2.8 MiB** | 25.3 MiB | **88.8%** |
| `builtin-concat` | **2.8 MiB** | 25.5 MiB | **88.9%** |
| `builtin-toYAML` | **2.8 MiB** | 25.3 MiB | **89.1%** |
| `secret-objects` | **2.8 MiB** | 25.3 MiB | **89.0%** |
| `open` | **2.9 MiB** | 25.7 MiB | **88.7%** |
| `import-merge` | **2.9 MiB** | 25.8 MiB | **88.9%** |
| `omnibus` | **2.9 MiB** | 25.4 MiB | **88.5%** |
| `generated-200` | **6.7 MiB** | 48.2 MiB | **86.1%** |
| `chain-1000` | **5.9 MiB** | 32.7 MiB | **81.9%** |
| `nested-100` | **3.2 MiB** | 29.0 MiB | **89.1%** |
| `imports-20` | **3.2 MiB** | 27.2 MiB | **88.1%** |
| `copies-100` | **7.8 MiB** | 60.5 MiB | **87.1%** |

## WebAssembly

### Time per operation

![WebAssembly time per operation](wasm.svg)

| Workload | escape | Pulumi ESC | Speedup |
|---|---:|---:|---:|
| `literals` | **45.3 µs** | 825 µs | **18.2×** |
| `interp` | **80.4 µs** | 1.54 ms | **19.1×** |
| `builtin-concat` | **163 µs** | 2.79 ms | **17.1×** |
| `builtin-toYAML` | **48.9 µs** | 847 µs | **17.3×** |
| `secret-objects` | **64.4 µs** | 994 µs | **15.4×** |
| `open` | **128 µs** | 1.59 ms | **12.4×** |
| `import-merge` | **97.8 µs** | 946 µs | **9.7×** |
| `omnibus` | **275 µs** | 2.88 ms | **10.5×** |
| `generated-200` | **5.76 ms** | 128 ms | **22.3×** |
| `chain-1000` | **2.70 ms** | 57.3 ms | **21.2×** |
| `nested-100` | **643 µs** | 285 ms | **443×** |
| `imports-20` | **755 µs** | 12.8 ms | **17.0×** |
| `copies-100` | **4.54 ms** | 223 ms | **49.1×** |

### Instance memory

![WebAssembly instance memory](wasm-memory.svg)

| Workload | escape | Pulumi ESC | Memory saved |
|---|---:|---:|---:|
| `literals` | **1.2 MiB** | 16.5 MiB | **92.8%** |
| `interp` | **1.3 MiB** | 17.0 MiB | **92.6%** |
| `builtin-concat` | **1.3 MiB** | 17.0 MiB | **92.6%** |
| `builtin-toYAML` | **1.2 MiB** | 16.5 MiB | **92.8%** |
| `secret-objects` | **1.3 MiB** | 16.5 MiB | **92.4%** |
| `open` | **1.3 MiB** | 17.0 MiB | **92.6%** |
| `import-merge` | **1.3 MiB** | 16.5 MiB | **92.4%** |
| `omnibus` | **1.3 MiB** | 17.0 MiB | **92.3%** |
| `generated-200` | **3.8 MiB** | 34.5 MiB | **88.9%** |
| `chain-1000` | **3.3 MiB** | 27.5 MiB | **88.2%** |
| `nested-100` | **1.4 MiB** | 23.5 MiB | **93.9%** |
| `imports-20` | **1.6 MiB** | 19.0 MiB | **91.4%** |
| `copies-100` | **3.9 MiB** | 32.5 MiB | **88.1%** |

### Module size

![WebAssembly module size](wasm-size.svg)

| Format | escape | Pulumi ESC | Size saved |
|---|---:|---:|---:|
| Uncompressed | **1.5 MiB** | 29.3 MiB | **95.0%** |
| gzip -9 | **0.6 MiB** | 6.3 MiB | **91.1%** |

<details>
<summary>Time per operation: minimum and maximum samples</summary>

| Workload | escape, native | escape, WebAssembly | Pulumi ESC, native | Pulumi ESC, WebAssembly |
|---|---:|---:|---:|---:|
| `literals` | **17.5 µs** – **19.7 µs** | **43.2 µs** – **48.2 µs** | 209 µs – 219 µs | 787 µs – 896 µs |
| `interp` | **37.9 µs** – **51.7 µs** | **77.9 µs** – **80.9 µs** | 412 µs – 427 µs | 1.47 ms – 1.58 ms |
| `builtin-concat` | **80.7 µs** – **89.2 µs** | **154 µs** – **164 µs** | 825 µs – 1.00 ms | 2.76 ms – 2.91 ms |
| `builtin-toYAML` | **19.0 µs** – **20.5 µs** | **47.9 µs** – **50.6 µs** | 219 µs – 230 µs | 817 µs – 881 µs |
| `secret-objects` | **26.4 µs** – **28.6 µs** | **62.1 µs** – **66.7 µs** | 258 µs – 267 µs | 972 µs – 1.05 ms |
| `open` | **35.8 µs** – **36.8 µs** | **125 µs** – **131 µs** | 422 µs – 441 µs | 1.55 ms – 1.69 ms |
| `import-merge` | **29.4 µs** – **31.4 µs** | **95.0 µs** – **101 µs** | 262 µs – 269 µs | 931 µs – 1.08 ms |
| `omnibus` | **84.0 µs** – **91.9 µs** | **261 µs** – **278 µs** | 763 µs – 786 µs | 2.72 ms – 3.03 ms |
| `generated-200` | **3.52 ms** – **3.86 ms** | **5.69 ms** – **5.95 ms** | 33.6 ms – 34.9 ms | 127 ms – 136 ms |
| `chain-1000` | **1.72 ms** – **1.96 ms** | **2.64 ms** – **2.75 ms** | 17.4 ms – 18.0 ms | 55.3 ms – 60.1 ms |
| `nested-100` | **313 µs** – **328 µs** | **610 µs** – **659 µs** | 65.1 ms – 66.3 ms | 283 ms – 303 ms |
| `imports-20` | **303 µs** – **327 µs** | **737 µs** – **785 µs** | 3.74 ms – 3.86 ms | 12.6 ms – 13.2 ms |
| `copies-100` | **2.68 ms** – **3.20 ms** | **4.47 ms** – **4.66 ms** | 53.7 ms – 60.1 ms | 216 ms – 230 ms |

</details>

## Test setup

| Setting | Value |
|---|---|
| Revision | `2b3cff653c9a` |
| CPU | AMD Ryzen 9 3900X 12-Core Processor, 24 threads |
| OS | Linux 6.18.58.1-microsoft-standard-WSL2 x86_64 |
| escape | built with `blood 0.0.29 (#60aab0c7, store vintage #0a10e4f8)` |
| Pulumi ESC | `github.com/pulumi/pulumi/sdk/v3@v3.283.0 (7642fa4892ea3fea59d47b1d54c40b87c85d41e2)`, built with `go version go1.26.12 linux/amd64` |
| WASM host | Node `v26.15.1` |
| escape's peak WASM stack use | 77 KiB of 1 MiB |
| Time samples | 7 per engine, workload, and target |

Data: [results.json](results.json). Regenerate this page with `blood run esc_harness.main -- chart`.
