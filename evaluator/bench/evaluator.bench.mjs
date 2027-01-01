// Declares the case that ESC_BENCH_CASE names. main.mjs starts a process with this for each.
import * as runner from "node:bench";
import { readFileSync } from "node:fs";
import { cases, prepare } from "./cases.mjs";
import { measured } from "./steady.mjs";

const name = process.env.ESC_BENCH_CASE;
const one = cases[name];
if (!one) throw new Error("run this with `npm run bench`");

// The memory of the last instance that was made.
let memory;
const { Instance } = WebAssembly;
WebAssembly.Instance = class extends Instance {
  constructor(...options) {
    super(...options);
    memory = this.exports.memory;
  }
};

const evaluators = new URL(process.env.ESC_BENCH_EVALUATOR);
const { createEvaluator } = await import(new URL("evaluator.js", evaluators));
const module = new WebAssembly.Module(readFileSync(new URL("esc.wasm", evaluators)));
const { yaml, host, length } = prepare(one);

measured(runner, name, { samples: one.wait ? 20 : 40 }, async (context) => {
  let evaluator = createEvaluator(module);
  const sealed = await evaluator.encryptSecrets("p/root", yaml, host);
  if (sealed.yaml === null) throw new Error(sealed.diagnostics[0].summary);
  const request = { name: "p/root", yaml: sealed.yaml, context: {}, trace: true };
  const operation = async () => {
    if (one.fresh) evaluator = createEvaluator(module);
    const { environment, diagnostics } = await evaluator.open(request, host);
    if (diagnostics.length) throw new Error(diagnostics[0].summary);
    return environment;
  };
  // An instance of its own says how much memory this takes, not what encrypting it did.
  evaluator = createEvaluator(module);
  const output = Buffer.byteLength(await operation());
  context.diagnostic({ input: length, output, memory: memory.buffer.byteLength });
  return operation;
});
