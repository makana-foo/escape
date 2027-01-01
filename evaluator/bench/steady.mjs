// Measures an operation with node:bench once it has stopped getting faster. Needs --experimental-bench
// and --expose-gc.
//
// node:bench alone would not do. It warms up a fixed number of times, ten by default, and V8 still runs
// its baseline code for the module by then: a small definition takes about 8,000 evaluations to settle. In
// Node 26.15 it accepts its `gc` option and ignores it. And it reports the rates of batches, which hide
// how long the slowest operations took.
import { createHistogram } from "node:perf_hooks";
import { setImmediate as turn } from "node:timers/promises";

// Nanoseconds.
const WINDOW = 200e6;
// In a row that have to take the same.
const WINDOWS = 5;
const MOST_WARMUP = 30e9;
const BATCH = 20e6;
const SAMPLES = 40;
// How far apart windows may be for the operation to be steady. Processes that run the same code differ
// by as much.
const TOLERANCE = 0.05;

const now = () => Number(process.hrtime.bigint());
const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const spread = (values) => Math.max(...values) / Math.min(...values) - 1;

// Runs `operation` until it is steady or for as long as allowed, and returns how long one takes.
async function warm(operation) {
  const windows = [];
  const began = now();
  for (;;) {
    const times = [];
    const start = now();
    while (now() - start < WINDOW || times.length < 3) {
      const at = now();
      await operation();
      times.push(now() - at);
    }
    windows.push(median(times));
    // V8 installs the code that it optimized on other threads between turns.
    await turn();
    const last = windows.slice(-WINDOWS);
    const spent = now() - began;
    if (last.length === WINDOWS && spread(last) < TOLERANCE)
      return { each: median(last), steady: true };
    if (spent > MOST_WARMUP) return { each: median(last), steady: false };
  }
}

/** Declares a benchmark of `make(context)`, an operation that returns a string, on a node:bench `runner`.
 * Each sample's `detail` has the nanoseconds of every operation in it. */
export function measured(runner, name, options, make) {
  if (typeof globalThis.gc !== "function") throw new Error("run this with --expose-gc");
  const { params = {}, samples = SAMPLES, batch = BATCH } = options;
  let operation;
  let first;
  let operations;
  let steady;
  runner.bench(name, { params, samples, warmup: 1 }, async (context) => {
    if (context.phase === "warmup") {
      operation = await make(context);
      first = await operation();
      const found = await warm(operation);
      steady = found.steady;
      operations = Math.max(1, Math.round(batch / found.each));
      context.start();
      await operation();
      context.end(1);
      // What warming up left is not collected at the expense of the samples. What they leave is, as an
      // evaluation does cost that.
      globalThis.gc();
      return;
    }
    const times = new Float64Array(operations);
    let last;
    let length = 0;
    context.start();
    let at = now();
    for (let i = 0; i < operations; i++) {
      last = await operation();
      // Every result is used, so that none of the work can be left out.
      length += last.length;
      const end = now();
      times[i] = end - at;
      at = end;
    }
    context.end(operations, { detail: { times, steady } });
    if (last !== first || length !== first.length * operations)
      throw new Error("a repetition returned something else");
  });
}

/** The nanoseconds of an operation: `each` by sample and `histogram` of all of them. `unsteady` says why
 * they say little, if the process was still changing. */
export function summarize(samples) {
  const each = samples.map(({ duration_ns, operations }) => Number(duration_ns) / operations);
  const histogram = createHistogram({ figures: 3 });
  for (const { detail } of samples)
    for (const time of detail.times) histogram.record(Math.max(1, Math.round(time)));
  const half = each.length >> 1;
  const drift = half < 3 ? 0 : median(each.slice(half)) / median(each.slice(0, half)) - 1;
  const unsteady = !samples[0].detail.steady
    ? `did not settle in ${MOST_WARMUP / 1e9} s`
    : Math.abs(drift) > 2 * TOLERANCE
      ? `changed by ${(drift * 100).toFixed(0)}% while it was measured`
      : undefined;
  return { each, median: median(each), histogram, unsteady };
}
