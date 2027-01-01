// npm run bench [-- --rounds N] [name ...]
//
// Measures the cases whose names contain one of those given, or all. Each is measured in a new process
// in each round, and the rounds go through all cases, because processes differ from each other by more
// than the samples of one do, and the machine changes over time.
import { runFile } from "node:bench";
import { createHistogram } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { cases } from "./cases.mjs";
import { summarize } from "./steady.mjs";

const { values, positionals } = parseArgs({
  options: { rounds: { type: "string", default: "3" } },
  allowPositionals: true,
});
const rounds = Number(values.rounds);
if (!Number.isInteger(rounds) || rounds < 1) throw new Error("--rounds must be a positive number");
const names = Object.keys(cases).filter(
  (name) => !positionals.length || positionals.some((part) => name.includes(part)),
);
if (!names.length) throw new Error(`no such case; there are ${Object.keys(cases).join(", ")}`);

async function measure(name) {
  const file = new URL("./evaluator.bench.mjs", import.meta.url);
  const env = { ...process.env, ESC_BENCH_CASE: name };
  let found;
  let sizes;
  const problems = [];
  for await (const { type, data } of runFile(file, { env })) {
    if (type === "bench:diagnostic") {
      if (data.message?.output) sizes = data.message;
      else problems.push(data.message?.stack ?? String(data.message));
    }
    if (type !== "bench:complete") continue;
    if (data.error) throw new Error(`${name}: ${data.error.stack ?? data.error}`);
    found = summarize(data.samples);
  }
  if (!found || !sizes) throw new Error(`${name}: ${problems.join("\n") || "nothing was measured"}`);
  return { ...found, ...sizes };
}

const runs = Object.fromEntries(names.map((name) => [name, []]));
for (let round = 1; round <= rounds; round++) {
  for (const name of names) {
    process.stderr.write(`round ${round} of ${rounds}: ${name}\n`);
    let run = await measure(name);
    // It may have been something else on the machine.
    if (run.unsteady) run = await measure(name);
    runs[name].push(run);
  }
}

const time = (ns) =>
  ns < 1e6 ? `${(ns / 1e3).toFixed(ns < 1e5 ? 1 : 0)} µs` : `${(ns / 1e6).toFixed(ns < 1e8 ? 2 : 0)} ms`;
function table(head, rows) {
  const widths = head.map((title, i) => Math.max(title.length, ...rows.map((row) => row[i].length)));
  for (const row of [head, ...rows])
    console.log(row.map((cell, i) => (i ? cell.padStart(widths[i]) : cell.padEnd(widths[i]))).join("  "));
}

const results = names.map((name) => {
  const medians = runs[name].map((run) => run.median).sort((a, b) => a - b);
  const all = createHistogram({ figures: 3 });
  for (const run of runs[name]) all.add(run.histogram);
  const unsteady = runs[name].find((run) => run.unsteady)?.unsteady;
  return { name, ...cases[name], ...runs[name][0], medians, each: medians[medians.length >> 1], all, unsteady };
});

console.log(`node ${process.version}, ${rounds} processes each\n`);
table(
  ["", "median", "processes", "p50", "p90", "p99", "p99.9", "max", "evaluations", "output", "ns/B", "memory"],
  results.map(({ name, each, medians, all, input, output, memory, unsteady }) => [
    unsteady ? `${name} *` : name,
    time(each),
    `${time(medians[0])} – ${time(medians.at(-1))}`,
    ...[50, 90, 99, 99.9].map((share) => time(all.percentile(share))),
    time(all.max),
    `${all.count}`,
    `${(output / 1024).toFixed(0)} KiB`,
    (each / (input + output)).toFixed(1),
    `${(memory / 2 ** 20).toFixed(1)} MiB`,
  ]),
);

const unsteady = results.filter((result) => result.unsteady);
if (unsteady.length) {
  console.log("\n* Not steady, so the numbers say little:");
  for (const { name, unsteady: why } of unsteady) console.log(`  ${name} ${why}`);
  process.exitCode = 1;
}

// An evaluation has to read its input and write its output, so the best it can do is to grow as they do.
const families = Map.groupBy(results.filter(({ group }) => group === "growth"), ({ shape }) => shape);
const grown = [...families].filter(([, members]) => members.length > 1);
if (grown.length) {
  console.log("\nGrowth from the smallest size to the largest, as a power of the size\n");
  table(
    ["", "sizes", "input + output", "time", "memory", "time beyond the best"],
    grown.map(([shape, members]) => {
      const [least, most] = [members[0], members.at(-1)];
      const power = (of) => Math.log(of(most) / of(least)) / Math.log(most.size / least.size);
      const bytes = power(({ input, output }) => input + output);
      const taken = power(({ each }) => each);
      // The stack and static data are not the evaluation's.
      const memory = power((one) => Math.max(one.memory - 1216 * 1024, 65536));
      return [shape, members.map(({ size }) => size).join(", "), ...[bytes, taken, memory, taken - bytes].map((x) => x.toFixed(2))];
    }),
  );
}
