# Benchmark escape and Pulumi ESC

Across 13 workloads, escape's median speedup over Pulumi ESC is **10.1× native** and **17.3× on WebAssembly**. See the [results and charts](benchmarks/RESULTS.md) or download the [raw data](benchmarks/results.json).

## Run the benchmarks

To reproduce the published numbers, check out the revision and install the Blood version listed in the results.

```sh
blood run esc_harness.main -- setup          # install pinned Go and Node
blood run esc_harness.main -- bench          # print measurements
blood run esc_harness.main -- bench --write  # save measurements and redraw the charts
```

To run only some workloads, name them: `blood run esc_harness.main -- bench omnibus generated-200`.

To redraw the results page and charts from saved data, run `blood run esc_harness.main -- chart`.

## What is compared

Each operation parses a definition and its imports, evaluates it with full traces, and writes the environment and diagnostics as JSON. Both engines use the same test providers and load imports from memory. The benchmark stops if their results differ.

- **Native** compares release builds of both engines.
- **WebAssembly** compares the [evaluator for JavaScript](evaluator/README.md) with Pulumi ESC compiled to WebAssembly, both in Node. escape's time includes its calls to the JavaScript host. Pulumi ESC's test data is compiled into its module, so it makes no such calls. The WASI CLI is not measured.

| Result | What it means |
|---|---|
| **Speedup** | Pulumi ESC's time divided by escape's. At 2×, escape takes half as long. Times are the median of 7 samples. |
| **Memory saved** | How much less memory escape uses. Native is the peak memory of the whole process. WebAssembly is the module's own memory after one evaluation, without the rest of Node. |
| **Size saved** | How much smaller escape's WebAssembly module is, before and after `gzip -9`. |

The [benchmark driver](programs/esc_harness.blood) pins the Pulumi ESC version and has the build commands for both engines.

## Workloads

Workloads without a number in their name are Pulumi ESC's own test fixtures. The [workload generator](programs/esc_shapes.blood) makes the rest.

| Workload | What it contains |
|---|---|
| `generated-200` | 200 objects, each with a reference to the one before, an `fn::join`, and an `fn::secret` |
| `chain-1000` | 1,000 keys that each reference the next |
| `nested-100` | A list nested 100 levels deep |
| `imports-20` | 20 environments that each import and merge over the next |
| `copies-100` | 100 references to a list of 101 strings |

## Caveats

- The test providers do almost no work. With real providers, most of the time may go to network calls.
- We measure elapsed time, not CPU time. escape runs on one thread, while Go's garbage collector can use other cores.
- All measurements come from one machine running WSL2. Expect different numbers on yours.
- The first WebAssembly evaluation is slower than the results show. So is the first time you run more evaluations at once than before.
- Other WebAssembly engines may perform differently from Node's V8.
- Pulumi ESC's module is built with the standard Go toolchain. We did not try TinyGo, which can make smaller modules.

## Find what is slow in escape

These commands measure only escape and don't need Go. Use `blood bench` for the native evaluator:

```sh
blood bench --hw --samples 41  # add `-k import` to select benchmarks
```

Look at allocations and instructions first, because they barely change between runs. To see whether your change made something slower, run `blood bench --save NAME` before it and `blood bench --compare NAME` after.

Use `npm run bench` for the evaluator for JavaScript:

```sh
cd evaluator
npm run build
npm run bench                                # every case, about 8 minutes
npm run bench -- --rounds 5 tiny generated   # only cases with these words in their names
npm run bench -- --against DIRECTORY         # compare with another version's evaluator.js and esc.wasm
```

- **Growth** cases run the same definition at different sizes. Time should grow no faster than the input and output do.
- **Waits** cases use a host that takes 5 ms to answer calls that could all run at once. The closer to 5 ms, the better.

Identical code can differ by about 7% between processes, so don't read much into smaller changes. If a case is marked `*`, its timing never settled and the command fails. Close other programs and run it again.

## Test under load

The benchmarks run one evaluation at a time. To see how both engines handle many at once, as in a service, run:

```sh
blood run esc_harness.main -- load
```

This takes about 12 minutes and doesn't save its results. Both engines run on one thread in Node, with a [host](tools/esc-wasm/load.mjs) that takes 1 to 10 ms to answer each call.

- In the `service` mix, half the definitions are only settings. The other half have imports, providers, and secrets. In `service+large`, 1% of definitions have 200 objects.
- Tests with clients send a new request after each answer. Tests with a rate send requests at random times, even if earlier ones are still running. Requests that haven't started by the end count as unserved.
- Latency leaves out the time that any engine would have to wait for the host. escape makes independent calls at the same time, and Pulumi ESC makes them one by one.
- `none` evaluates nothing. It shows the overhead of the test itself.

## Check memory limits

`blood run esc_harness.main -- wasm` runs the evaluator for JavaScript on definitions designed to exhaust it. It fails if one needs more than 128 MiB of memory or half the stack.
