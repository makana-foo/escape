// Runs one definition in the module wasm/ builds and prints what it took, as JSON. Used by
// programs/esc_harness.blood, which gives the request on standard input.
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";

const STACK = 1 << 20;
const UNTOUCHED = 0xa5;

const module = new WebAssembly.Module(readFileSync(process.argv[2]));
if (WebAssembly.Module.imports(module).length !== 0) throw new Error("the module has imports");
const request = JSON.parse(readFileSync(0, "utf8"));

// A module instance with the request's texts in its memory.
function instantiate() {
  const { exports } = new WebAssembly.Instance(module, {});
  exports.__wasm_call_ctors?.();
  const texts = [request.name, request.source, request.environments, request.context].flatMap((text) => {
    const bytes = new TextEncoder().encode(text);
    const at = exports.blood_alloc(Math.max(bytes.length, 1), 16) >>> 0;
    new Uint8Array(exports.memory.buffer).set(bytes, at);
    return [at, bytes.length];
  });
  const run = (call, repeats) => call(...texts, BigInt(request.budget), BigInt(request.output), BigInt(repeats));
  return { exports, run };
}

const hex = (checksum) => BigInt.asUintN(64, checksum).toString(16).padStart(16, "0");

// One evaluation in a fresh instance, whose memory never shrinks. The module's own stack is the first
// MiB of it, growing down, so the lowest byte that changed says how much was used. The call can be
// suspended, which gives it a smaller engine stack than the main one.
async function measure() {
  const { exports, run } = instantiate();
  const stack = () => new Uint8Array(exports.memory.buffer, 0, STACK - 256);
  if (stack().some((byte) => byte !== 0)) throw new Error("the stack is not where it is expected");
  stack().fill(UNTOUCHED);
  let checksum = "";
  let error = "";
  try {
    checksum = hex(await run(WebAssembly.promising?.(exports.esc_run) ?? exports.esc_run, 1));
  } catch (trap) {
    error = `${trap.name}: ${trap.message}`;
  }
  const lowest = stack().findIndex((byte) => byte !== UNTOUCHED);
  return { checksum, error, memory: exports.memory.buffer.byteLength, stack: lowest < 0 ? 0 : STACK - lowest };
}

// Nanoseconds for each evaluation, in samples of about `millis` once the engine has optimized it.
function time(checksum) {
  const { exports, run } = instantiate();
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
  return { ns, repeats };
}

const measured = await measure();
const times = request.samples > 0 && !measured.error ? time(measured.checksum) : { ns: [], repeats: 0 };
console.log(JSON.stringify({ ...measured, ...times }));
