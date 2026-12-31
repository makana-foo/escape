// Evaluates one definition in WebAssembly and prints what it took, as JSON. The module is that of the
// evaluator for JavaScript in evaluator/, run as its hosts run it, or Pulumi ESC's, which
// tools/esc-reference/wasm_main.go is. Used by programs/esc_harness.blood, which gives the request on
// standard input.
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";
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

// `evaluate` evaluates so many times and returns the last output, `measured` is the memory and stack of
// the instance that evaluated last.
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
    evaluate: async (repeats) => {
      const found = escRun(request.name, request.source, request.environments, repeats);
      if (found.startsWith("error: ")) throw new Error(found);
      return found;
    },
    measured: () => ({ at_rest: atRest, used: memory(), stack: 0 }),
  };
}

function escape() {
  // The evaluator's defaults, unless the request has limits.
  const limits = request.budget ? { budget: request.budget, maxOutput: request.output } : {};
  let evaluator = createEvaluator(module, limits);
  const evaluation = {
    name: request.name,
    yaml: request.source,
    context: JSON.parse(request.context),
    trace: true,
  };
  let measured;
  return {
    evaluate: async (repeats) => {
      let last;
      for (let i = 0; i < repeats; i++) last = await evaluator.open(evaluation, host);
      return last;
    },
    // Measures the instance of an evaluation, until what this returns is called. The stack is the first
    // MiB of its memory, growing down, so the lowest byte that changed says how much was used. The
    // evaluator clears the memory of an instance that it keeps, so an evaluation that does not crash is
    // measured when it replies, which it does last.
    observe: () => {
      const { Instance } = WebAssembly;
      WebAssembly.Instance = class extends Instance {
        constructor(module, { env }) {
          let replied;
          const reply = (...result) => {
            env.esc_reply(...result);
            replied = now();
          };
          super(module, { env: { ...env, esc_reply: reply } });
          const { memory } = this.exports;
          const atRest = memory.buffer.byteLength;
          const stack = () => new Uint8Array(memory.buffer, 0, STACK - 256);
          if (stack().some((byte) => byte !== 0)) throw new Error("the stack is not where it is expected");
          stack().fill(UNTOUCHED);
          const now = () => {
            const lowest = stack().findIndex((byte) => byte !== UNTOUCHED);
            const used = memory.buffer.byteLength;
            return { at_rest: atRest, used, stack: lowest < 0 ? 0 : STACK - lowest };
          };
          measured = () => replied ?? now();
        }
      };
      return () => {
        WebAssembly.Instance = Instance;
        // The last one keeps the instance that measures.
        evaluator = createEvaluator(module, limits);
      };
    },
    measured: () => measured(),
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
    const output = await engine.evaluate(1);
    if (request.runtime) checksum = output;
    else if (request.expected) check(output);
  } catch (trap) {
    if (trap.name !== "EvaluatorCrash") throw trap;
    error = `${trap.name}: ${trap.message}`;
  }
  restore?.();
  return { checksum, error, ...engine.measured() };
}

// Nanoseconds for each evaluation, in samples of about `millis` once the engine has optimized it.
async function time() {
  const first = await engine.evaluate(1);
  const timed = async (repeats) => {
    const start = performance.now();
    const found = await engine.evaluate(repeats);
    const elapsed = performance.now() - start;
    if (!isDeepStrictEqual(found, first)) throw new Error("a repetition returned something else");
    return elapsed;
  };
  let repeats = 1;
  for (let spent = 0, calls = 0; spent < request.millis || calls < 5; calls++) {
    const elapsed = await timed(repeats);
    spent += elapsed;
    repeats = Math.max(1, Math.round((repeats * request.millis) / Math.max(elapsed, 0.01)));
  }
  const ns = [];
  for (let i = 0; i < request.samples; i++) ns.push(((await timed(repeats)) * 1e6) / repeats);
  // Work that was skipped or cached would not take twice as long when done twice.
  const median = [...ns].sort((a, b) => a - b)[ns.length >> 1];
  const growth = ((await timed(repeats * 2)) * 1e6) / (median * repeats);
  if (growth < 1.5 || growth > 2.7) throw new Error(`twice the repetitions took ${growth.toFixed(2)} times as long`);
  return { ns, repeats };
}

// Measured first, as Go's instance is used again.
const taken = await measure();
const times = request.samples > 0 ? await time() : { ns: [], repeats: 0 };
console.log(JSON.stringify({ ...times, ...taken }));
// A Go instance stays alive.
process.exit();
