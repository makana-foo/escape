// Gives a WebAssembly module's memory a maximum size, which Blood cannot pass to the linker. escape
// bounds what an evaluation takes only roughly. With a maximum, a definition that asks for too much
// ends its evaluator's instance instead of the process that hosts it.
//
// usage: node limit-memory.mjs <in.wasm> <out.wasm> <MiB>
import { readFileSync, writeFileSync } from "node:fs";

const [input, output, mebibytes] = process.argv.slice(2);
const maximum = Number(mebibytes) * 16;
if (!input || !output || !(maximum > 0))
  throw new Error("usage: limit-memory.mjs <in> <out> <MiB>");
const wasm = readFileSync(input);

function readLeb(offset) {
  let value = 0;
  for (let shift = 0; ; shift += 7) {
    const byte = wasm[offset++];
    value += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) return [value, offset];
  }
}
function leb(value) {
  const bytes = [];
  do {
    bytes.push((value & 0x7f) | (value > 0x7f ? 0x80 : 0));
    value >>>= 7;
  } while (value);
  return bytes;
}

const memorySection = 5;
let offset = 8;
while (offset < wasm.length) {
  const start = offset;
  const id = wasm[offset];
  const [size, body] = readLeb(offset + 1);
  offset = body + size;
  if (id !== memorySection) continue;
  const [count, limits] = readLeb(body);
  const [minimum] = readLeb(limits + 1);
  if (count !== 1 || wasm[limits] !== 0) throw new Error("expected one memory without a maximum");
  if (minimum > maximum) throw new Error(`the module needs at least ${minimum / 16} MiB`);
  const section = [1, 1, ...leb(minimum), ...leb(maximum)];
  writeFileSync(
    output,
    Buffer.concat([
      wasm.subarray(0, start),
      Buffer.from([memorySection, ...leb(section.length), ...section]),
      wasm.subarray(offset),
    ]),
  );
  process.exit();
}
throw new Error("the module has no memory section");
