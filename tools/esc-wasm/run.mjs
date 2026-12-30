// Runs one definition in a WebAssembly module and prints what it took, as JSON. The module is escape's,
// which wasm/ builds, or Pulumi ESC's, which tools/esc-reference/wasm_main.go is. Used by
// programs/esc_harness.blood, which gives the request on standard input.
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";

const STACK = 1 << 20;
const UNTOUCHED = 0xa5;
// How often an instance is used again.
const REUSES = 10;

const module = new WebAssembly.Module(readFileSync(process.argv[2]));
const request = JSON.parse(readFileSync(0, "utf8"));
// Go's module needs the JavaScript that its toolchain ships; escape's imports nothing.
if (request.runtime) await import(request.runtime);
else if (WebAssembly.Module.imports(module).length !== 0) throw new Error("the module has imports");

const hex = (checksum) => BigInt.asUintN(64, checksum).toString(16).padStart(16, "0");

// An instance ready to evaluate: `run` evaluates so many times and returns the checksum of the last
// output, `memory` is all the memory it has.
function instantiate() {
  return request.runtime ? instantiateGo() : instantiateEscape();
}

function instantiateGo() {
  const go = new globalThis.Go();
  const instance = new WebAssembly.Instance(module, go.importObject);
  const { exports } = instance;
  // Runs until main has exported escRun and waits to be called.
  go.run(instance);
  const escRun = globalThis.escRun;
  const run = (repeats) => {
    const found = escRun(request.name, request.source, request.environments, repeats);
    if (found.startsWith("error: ")) throw new Error(found);
    return found;
  };
  const memory = () => exports.mem.buffer.byteLength;
  return { run, again: run, memory, atRest: memory() };
}

function instantiateEscape() {
  const { exports } = new WebAssembly.Instance(module, {});
  exports.__wasm_call_ctors?.();
  const memory = () => exports.memory.buffer.byteLength;
  const atRest = memory();
  const texts = [request.name, request.source, request.environments, request.context].flatMap((text) => {
    const bytes = new TextEncoder().encode(text);
    const at = exports.blood_alloc(Math.max(bytes.length, 1), 16) >>> 0;
    new Uint8Array(exports.memory.buffer).set(bytes, at);
    return [at, bytes.length];
  });
  const call = (entry, repeats) => entry(...texts, BigInt(request.budget), BigInt(request.output), BigInt(repeats));
  const run = (repeats) => hex(call(exports.esc_run, repeats));
  // A call that can be suspended has a smaller engine stack than the main one.
  const suspendable = WebAssembly.promising?.(exports.esc_run) ?? exports.esc_run;
  const again = async () => hex(await call(suspendable, 1));
  return { run, again, memory, atRest, exports };
}

// The memory of an instance, all of it, before anything is evaluated and after it was used and reused;
// it never shrinks. escape's own stack is the first MiB of it, growing down, so the lowest byte that
// changed says how much was used. Go keeps its stacks in its heap.
async function measure() {
  const { again, memory, atRest, exports } = instantiate();
  const stack = () => new Uint8Array(exports.memory.buffer, 0, STACK - 256);
  if (exports) {
    if (stack().some((byte) => byte !== 0)) throw new Error("the stack is not where it is expected");
    stack().fill(UNTOUCHED);
  }
  let checksum = "";
  let error = "";
  try {
    checksum = await again(1);
    for (let i = 0; i < REUSES; i++) {
      if ((await again(1)) !== checksum) throw new Error("a reused instance wrote something else");
    }
  } catch (trap) {
    error = `${trap.name}: ${trap.message}`;
  }
  const lowest = exports ? stack().findIndex((byte) => byte !== UNTOUCHED) : -1;
  return { checksum, error, at_rest: atRest, used: memory(), stack: lowest < 0 ? 0 : STACK - lowest };
}

// Nanoseconds for each evaluation, in samples of about `millis` once the engine has optimized it.
function time() {
  const { run } = instantiate();
  const checksum = run(1);
  const timed = (repeats) => {
    const start = performance.now();
    const found = run(repeats);
    const elapsed = performance.now() - start;
    if (found !== checksum) throw new Error(`a repetition wrote something else: ${found}, not ${checksum}`);
    return elapsed;
  };
  let repeats = 1;
  for (let spent = 0, calls = 0; spent < request.millis || calls < 5; calls++) {
    const elapsed = timed(repeats);
    spent += elapsed;
    repeats = Math.max(1, Math.round((repeats * request.millis) / Math.max(elapsed, 0.01)));
  }
  const ns = Array.from({ length: request.samples }, () => (timed(repeats) * 1e6) / repeats);
  // Work that was skipped or cached would not take twice as long when done twice.
  const median = [...ns].sort((a, b) => a - b)[ns.length >> 1];
  const growth = (timed(repeats * 2) * 1e6) / (median * repeats);
  if (growth < 1.5 || growth > 2.7) throw new Error(`twice the repetitions took ${growth.toFixed(2)} times as long`);
  return { ns, repeats };
}

const times = request.samples > 0 ? time() : { ns: [], repeats: 0 };
console.log(JSON.stringify({ ...times, ...(await measure()) }));
// A Go instance stays alive.
process.exit();
