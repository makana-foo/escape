// Evaluates one definition in WebAssembly and prints what it took, as JSON. The module is that of the
// evaluator for JavaScript in evaluator/, run as its hosts run it, or Pulumi ESC's, which
// tools/esc-reference/wasm_main.go is. Used by programs/esc_harness.blood, which gives the request on
// standard input.
import { createRunner } from "node:bench";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { measured, summarize } from "../../evaluator/bench/steady.mjs";
import { createEvaluator } from "../../evaluator/evaluator.js";

const STACK = 1 << 20;
const UNTOUCHED = 0xa5;

const module = new WebAssembly.Module(readFileSync(process.argv[2]));
const request = JSON.parse(readFileSync(0, "utf8"));
// Go's module needs the JavaScript that its toolchain ships.
if (request.runtime) await import(request.runtime);

// The providers and the crypter of Pulumi ESC's tests that the definitions use.
const flip = async (_environment, bytes) => bytes.map((byte) => byte ^ 128);
const pair = {
  type: "object",
  properties: { a: { type: "string" }, b: { type: "string" } },
  required: ["a", "b"],
};
const definitions = JSON.parse(request.environments);
function known(names, name) {
  if (!Object.hasOwn(names, name)) throw new Error(`${name} not found`);
  return names[name];
}
const providers = { test: { inputs: true, outputs: true, open: async (inputs) => `{"value":${inputs}}` } };
const rotators = {
  swap: {
    inputs: true,
    state: pair,
    outputs: pair,
    open: async (_inputs, state) => state,
    rotate: async () => {
      throw new Error("not rotating");
    },
  },
};
const host = {
  authorizeImport: async () => {},
  loadEnvironment: async (name) => ({ name, yaml: known(definitions, name) }),
  loadProvider: async (name) => known(providers, name),
  loadRotator: async (name) => known(rotators, name),
  encrypt: flip,
  decrypt: flip,
};

// `evaluate` evaluates once and returns what `text` makes a string of, `measured` is all the memory the
// instance has that evaluated last.
const engine = request.runtime ? await pulumi() : escape();

async function pulumi() {
  const go = new globalThis.Go();
  const { exports } = await WebAssembly.instantiate(module, go.importObject).then((instance) => {
    // Runs until main has exported escRun and waits to be called.
    go.run(instance);
    return instance;
  });
  const escRun = globalThis.escRun;
  const memory = () => exports.mem.buffer.byteLength;
  const atRest = memory();
  return {
    evaluate: async () => {
      const found = escRun(request.name, request.source, request.environments, 1);
      if (found.startsWith("error: ")) throw new Error(found);
      return found;
    },
    text: (output) => output,
    measured: () => ({ at_rest: atRest, used: memory(), stack: 0 }),
  };
}

function escape() {
  // The evaluator's defaults, unless the request has limits.
  const limits = request.budget ? { budget: request.budget, maxOutput: request.output } : {};
  const evaluator = createEvaluator(module, limits);
  const evaluation = {
    name: request.name,
    yaml: request.source,
    context: JSON.parse(request.context),
    trace: true,
  };
  let exports;
  let atRest;
  return {
    evaluate: () => evaluator.open(evaluation, host),
    text: ({ environment, diagnostics }) =>
      diagnostics.length ? environment + JSON.stringify(diagnostics) : environment,
    // Keeps the instance of an evaluation, until what this returns is called. The stack is the first
    // MiB of its memory, growing down, so the lowest byte that changed says how much was used.
    observe: () => {
      const { Instance } = WebAssembly;
      WebAssembly.Instance = class extends Instance {
        constructor(...options) {
          super(...options);
          exports = this.exports;
          atRest = exports.memory.buffer.byteLength;
          const stack = new Uint8Array(exports.memory.buffer, 0, STACK - 256);
          if (stack.some((byte) => byte !== 0)) throw new Error("the stack is not where it is expected");
          stack.fill(UNTOUCHED);
        }
      };
      return () => {
        WebAssembly.Instance = Instance;
      };
    },
    measured: () => {
      const stack = new Uint8Array(exports.memory.buffer, 0, STACK - 256);
      const lowest = stack.findIndex((byte) => byte !== UNTOUCHED);
      return {
        at_rest: atRest,
        used: exports.memory.buffer.byteLength,
        stack: lowest < 0 ? 0 : STACK - lowest,
      };
    },
  };
}

// The native build writes diagnostics and the environment as one object, the evaluator apart.
function check({ environment, diagnostics }) {
  const { eval: native = {}, evalDiags = [] } = JSON.parse(request.expected);
  const same =
    isDeepStrictEqual(JSON.parse(environment), native) &&
    isDeepStrictEqual(
      diagnostics.map(({ summary }) => summary),
      evalDiags.map(({ Summary }) => Summary),
    );
  if (!same) throw new Error("the evaluator returned something else than the native build");
}

// What a fresh instance takes for one evaluation.
async function measure() {
  const restore = engine.observe?.();
  let checksum = "";
  let error = "";
  try {
    const output = await engine.evaluate();
    if (request.runtime) checksum = output;
    else if (request.expected) check(output);
  } catch (trap) {
    if (trap.name !== "EvaluatorCrash") throw trap;
    error = `${trap.name}: ${trap.message}`;
  }
  restore?.();
  return { checksum, error, ...engine.measured() };
}

// Nanoseconds for each evaluation, in samples of about `millis` once the engine has optimized it, and
// the slowest of 100.
async function time() {
  const runner = createRunner();
  const options = { samples: request.samples, batch: request.millis * 1e6 };
  measured(runner, request.name || "evaluation", options, async () => async () => engine.text(await engine.evaluate()));
  let found;
  for await (const { type, data } of runner.run()) {
    if (type !== "bench:complete") continue;
    if (data.error) throw data.error;
    found = { ...summarize(data.samples), repeats: data.samples[0].operations };
  }
  if (found.unsteady) throw new Error(`the time of an evaluation ${found.unsteady}`);
  return { ns: found.each, repeats: found.repeats, p99: found.histogram.percentile(99) };
}

// Measured first, as Go's instance is used again.
const taken = await measure();
const times = request.samples > 0 ? await time() : { ns: [], repeats: 0, p99: 0 };
console.log(JSON.stringify({ ...times, ...taken }));
// A Go instance stays alive.
process.exit();
