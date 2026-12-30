// Runs one definition in the module wasm/ builds and prints what it took, as JSON. Used by
// programs/esc_harness.blood, which gives the request on standard input.
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";

const STACK = 1 << 20;
const UNTOUCHED = 0xa5;
// How often an instance is used again.
const REUSES = 10;

// The memory of the runtime alone.
if (process.argv[2] === "--idle") {
  console.log(peak());
  process.exit();
}

const module = new WebAssembly.Module(readFileSync(process.argv[2]));
if (WebAssembly.Module.imports(module).length !== 0) throw new Error("the module has imports");
const request = JSON.parse(readFileSync(0, "utf8"));

// A module instance with the request's texts in its memory.
function instantiate() {
  const { exports } = new WebAssembly.Instance(module, {});
  exports.__wasm_call_ctors?.();
  const atRest = exports.memory.buffer.byteLength;
  const texts = [request.name, request.source, request.environments, request.context].flatMap((text) => {
    const bytes = new TextEncoder().encode(text);
    const at = exports.blood_alloc(Math.max(bytes.length, 1), 16) >>> 0;
    new Uint8Array(exports.memory.buffer).set(bytes, at);
    return [at, bytes.length];
  });
  const run = (call, repeats) => call(...texts, BigInt(request.budget), BigInt(request.output), BigInt(repeats));
  return { exports, run, atRest };
}

const hex = (checksum) => BigInt.asUintN(64, checksum).toString(16).padStart(16, "0");

// The most memory this process has had, as the native benchmarks report it. Linux only.
function peak() {
  const status = readFileSync("/proc/self/status", "utf8");
  return Number(/VmHWM:\s+(\d+)/.exec(status)[1]) * 1024;
}

// The memory of an instance, all of it, before anything is evaluated and after it was used and reused;
// it never shrinks. The module's own stack is the first MiB of it, growing down, so the
// lowest byte that changed says how much was used. The call can be suspended, which gives it a
// smaller engine stack than the main one.
async function measure() {
  const { exports, run, atRest } = instantiate();
  const evaluate = WebAssembly.promising?.(exports.esc_run) ?? exports.esc_run;
  const stack = () => new Uint8Array(exports.memory.buffer, 0, STACK - 256);
  if (stack().some((byte) => byte !== 0)) throw new Error("the stack is not where it is expected");
  stack().fill(UNTOUCHED);
  let checksum = "";
  let error = "";
  try {
    checksum = hex(await run(evaluate, 1));
    for (let i = 0; i < REUSES; i++) {
      if (hex(await run(evaluate, 1)) !== checksum) throw new Error("a reused instance wrote something else");
    }
  } catch (trap) {
    error = `${trap.name}: ${trap.message}`;
  }
  const lowest = stack().findIndex((byte) => byte !== UNTOUCHED);
  const used = exports.memory.buffer.byteLength;
  return { checksum, error, at_rest: atRest, used, stack: lowest < 0 ? 0 : STACK - lowest };
}

// Nanoseconds for each evaluation, in samples of about `millis` once the engine has optimized it.
function time() {
  const { exports, run } = instantiate();
  const checksum = hex(run(exports.esc_run, 1));
  const timed = (repeats) => {
    const start = performance.now();
    const found = hex(run(exports.esc_run, repeats));
    const elapsed = performance.now() - start;
    if (found !== checksum) throw new Error(`a repetition wrote something else: ${found}, not ${checksum}`);
    return elapsed;
  };
  let repeats = 1;
  for (let spent = 0; spent < request.millis; ) {
    const elapsed = timed(repeats);
    spent += elapsed;
    repeats = Math.max(1, Math.round((repeats * request.millis) / Math.max(elapsed, 0.01)));
  }
  const ns = Array.from({ length: request.samples }, () => (timed(repeats) * 1e6) / repeats);
  // Work that was skipped or cached would not take twice as long when done twice.
  const growth = timed(repeats * 2) / timed(repeats);
  if (growth < 1.5 || growth > 2.7) throw new Error(`twice the repetitions took ${growth.toFixed(2)} times as long`);
  // Read here, before another instance is made: this is what a process that only evaluates takes.
  return { ns, repeats, process: peak() };
}

const times = request.samples > 0 ? time() : { ns: [], repeats: 0, process: 0 };
console.log(JSON.stringify({ ...times, ...(await measure()) }));
