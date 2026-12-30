# escape vs Pulumi ESC

**`escape` is 9.0× faster than Pulumi ESC, with 8.5× less memory.** As a WebAssembly module in Node it is still 5.9× faster.
These are medians over 13 workloads, measured as [BENCHMARKS.md](../BENCHMARKS.md) describes and with its
[caveats](../BENCHMARKS.md#caveats).

## Time

![Time per operation of escape, escape as WebAssembly and Pulumi ESC](results.svg)

| Workload | Pulumi ESC | escape | times as fast | escape as WebAssembly | times as fast |
|---|---:|---:|---:|---:|---:|
| `literals` | 206 µs | 19.5 µs | **10.6×** | 31.9 µs | **6.5×** |
| `interp` | 416 µs | 42.1 µs | **9.9×** | 70.5 µs | **5.9×** |
| `builtin-concat` | 792 µs | 90.1 µs | **8.8×** | 147 µs | **5.4×** |
| `builtin-toYAML` | 216 µs | 22.0 µs | **9.8×** | 36.5 µs | **5.9×** |
| `secret-objects` | 256 µs | 29.1 µs | **8.8×** | 50.5 µs | **5.1×** |
| `open` | 418 µs | 41.4 µs | **10.1×** | 68.3 µs | **6.1×** |
| `import-merge` | 268 µs | 32.6 µs | **8.2×** | 56.0 µs | **4.8×** |
| `omnibus` | 774 µs | 92.8 µs | **8.3×** | 153 µs | **5.0×** |
| `generated-200` | 34.2 ms | 3.89 ms | **8.8×** | 6.01 ms | **5.7×** |
| `chain-1000` | 17.4 ms | 1.92 ms | **9.0×** | 2.90 ms | **6.0×** |
| `nested-100` | 64.5 ms | 364 µs | **177×** | 598 µs | **108×** |
| `imports-20` | 3.75 ms | 712 µs | **5.3×** | 1.13 ms | **3.3×** |
| `copies-100` | 55.2 ms | 3.97 ms | **13.9×** | 6.30 ms | **8.8×** |

<details>
<summary>Fastest and slowest sample</summary>

| Workload | Pulumi ESC | escape | escape as WebAssembly |
|---|---:|---:|---:|
| `literals` | 201 µs – 211 µs | 19.3 µs – 19.8 µs | 31.9 µs – 32.4 µs |
| `interp` | 404 µs – 446 µs | 41.3 µs – 44.3 µs | 67.3 µs – 73.6 µs |
| `builtin-concat` | 782 µs – 808 µs | 86.3 µs – 96.1 µs | 145 µs – 153 µs |
| `builtin-toYAML` | 212 µs – 218 µs | 21.4 µs – 22.2 µs | 35.0 µs – 37.4 µs |
| `secret-objects` | 249 µs – 265 µs | 28.6 µs – 30.1 µs | 50.2 µs – 51.3 µs |
| `open` | 413 µs – 428 µs | 40.4 µs – 43.5 µs | 66.4 µs – 71.2 µs |
| `import-merge` | 251 µs – 274 µs | 31.4 µs – 33.2 µs | 54.0 µs – 58.5 µs |
| `omnibus` | 759 µs – 808 µs | 91.8 µs – 101 µs | 151 µs – 156 µs |
| `generated-200` | 33.5 ms – 34.6 ms | 3.82 ms – 3.93 ms | 5.91 ms – 6.38 ms |
| `chain-1000` | 16.9 ms – 17.5 ms | 1.88 ms – 1.98 ms | 2.81 ms – 2.94 ms |
| `nested-100` | 64.0 ms – 65.9 ms | 355 µs – 366 µs | 588 µs – 606 µs |
| `imports-20` | 3.65 ms – 4.11 ms | 699 µs – 723 µs | 1.09 ms – 1.13 ms |
| `copies-100` | 53.7 ms – 55.6 ms | 3.83 ms – 4.27 ms | 6.13 ms – 6.72 ms |

</details>

## Peak memory

![Peak memory of escape, Node running escape and Pulumi ESC](memory.svg)

Of the whole process, which is what compares. For WebAssembly that is all of Node, which takes 50.4 MiB before
it does anything.

| Workload | Pulumi ESC | escape | times less | Node running escape | times less |
|---|---:|---:|---:|---:|---:|
| `literals` | 24.8 MiB | 2.9 MiB | **8.5×** | 67.3 MiB | 2.7× more |
| `interp` | 25.3 MiB | 3.0 MiB | **8.6×** | 68.5 MiB | 2.7× more |
| `builtin-concat` | 25.4 MiB | 3.0 MiB | **8.4×** | 67.7 MiB | 2.7× more |
| `builtin-toYAML` | 25.2 MiB | 2.9 MiB | **8.6×** | 67.2 MiB | 2.7× more |
| `secret-objects` | 25.2 MiB | 2.9 MiB | **8.6×** | 67.3 MiB | 2.7× more |
| `open` | 25.8 MiB | 2.9 MiB | **8.8×** | 67.4 MiB | 2.6× more |
| `import-merge` | 25.7 MiB | 3.0 MiB | **8.7×** | 67.6 MiB | 2.6× more |
| `omnibus` | 25.8 MiB | 3.0 MiB | **8.5×** | 68.0 MiB | 2.6× more |
| `generated-200` | 41.4 MiB | 7.1 MiB | **5.9×** | 70.4 MiB | 1.7× more |
| `chain-1000` | 33.4 MiB | 5.6 MiB | **5.9×** | 69.7 MiB | 2.1× more |
| `nested-100` | 29.9 MiB | 3.4 MiB | **8.9×** | 66.5 MiB | 2.2× more |
| `imports-20` | 26.7 MiB | 3.8 MiB | **7.0×** | 68.0 MiB | 2.5× more |
| `copies-100` | 62.6 MiB | 9.4 MiB | **6.7×** | 71.4 MiB | 1.1× more |

## A WebAssembly instance

What each instance adds to a host that is running anyway: all of its memory, including 1 MiB set aside for its stack.
It has no counterpart in Pulumi ESC, so it is not compared.

| Workload | Before evaluating | After evaluating 11 times | Stack used |
|---|---:|---:|---:|
| `literals` | 1.2 MiB | 1.2 MiB | 7 KiB |
| `interp` | 1.2 MiB | 1.3 MiB | 7 KiB |
| `builtin-concat` | 1.2 MiB | 1.3 MiB | 12 KiB |
| `builtin-toYAML` | 1.2 MiB | 1.2 MiB | 8 KiB |
| `secret-objects` | 1.2 MiB | 1.2 MiB | 15 KiB |
| `open` | 1.2 MiB | 1.3 MiB | 9 KiB |
| `import-merge` | 1.2 MiB | 1.3 MiB | 9 KiB |
| `omnibus` | 1.2 MiB | 1.3 MiB | 18 KiB |
| `generated-200` | 1.2 MiB | 6.3 MiB | 18 KiB |
| `chain-1000` | 1.2 MiB | 4.3 MiB | 7 KiB |
| `nested-100` | 1.2 MiB | 1.8 MiB | 64 KiB |
| `imports-20` | 1.2 MiB | 1.9 MiB | 12 KiB |
| `copies-100` | 1.2 MiB | 7.6 MiB | 7 KiB |

## Measured with

| | |
|---|---|
| Revision | `6ab9c5e4f702` |
| CPU | AMD Ryzen 9 3900X 12-Core Processor, 24 threads |
| OS | Linux 6.18.58.1-microsoft-standard-WSL2 x86_64 |
| escape | built with `blood 0.0.27 (#b574eb11, store vintage #b6a0044a)` |
| Pulumi ESC | `github.com/pulumi/pulumi/sdk/v3@v3.283.0 (7642fa4892ea3fea59d47b1d54c40b87c85d41e2)`, built with `go version go1.26.12 linux/amd64` |
| WebAssembly | Node `v26.15.1`, module of 1244 KiB |
| Samples | 7 for each engine |

Generated by `blood run esc_harness.main -- bench --write` from [results.json](results.json); do not edit.
