export class EvaluatorCrash extends Error {
  name = "EvaluatorCrash";
}

const encoder = new TextEncoder();
// A byte order mark is part of a definition or a secret.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const message = (error) => (error instanceof Error ? error.message : String(error));

// Numbers that evaluator.blood gives the same meaning.
const operations = { check: 0, open: 1, encryptSecrets: 2, decryptSecrets: 3, rotate: 4 };
const status = { noResult: 1, failed: 2 };

// In bytes. An instance has 128 MiB for these and everything else.
const defaultLimits = { budget: 64 * 2 ** 20, maxOutput: 32 * 2 ** 20 };

// The most memory, in bytes, that one instance is kept with and that all of them are, as none shrinks.
// Under load, a limit below what the overlapping operations need drops instances only to make them again.
const keptMemory = 32 * 2 ** 20;
const keptInAll = 256 * 2 ** 20;

// What providers and rotators are told about where they run, as Pulumi's `EnvExecContext`.
function executionContext(values) {
  return {
    rootEnvironment: values.rootEnvironment.name,
    currentEnvironment: values.currentEnvironment.name,
    values,
  };
}

// Encoding whatever a host returns would store text such as "[object ArrayBuffer]" as the ciphertext.
async function bytes(answer, name) {
  const found = await answer;
  if (ArrayBuffer.isView(found) && found.BYTES_PER_ELEMENT === 1) return found;
  throw new TypeError(`${name} must return a Uint8Array`);
}
async function json(answer, name) {
  const found = await answer;
  if (typeof found === "string") return found;
  throw new TypeError(`${name} must return JSON text`);
}

// The host's functions in the order in which evaluator.blood numbers them. Each gets two strings
// around one block of bytes and returns text, bytes or nothing.
function calls(host) {
  const providers = new Map();
  const rotators = new Map();
  // Every use of a name in one operation gets the same provider or rotator.
  async function loaded(from, name, load) {
    if (!from.has(name)) from.set(name, await load());
    return from.get(name);
  }
  return [
    async (importer, imported, isRoot) => {
      const name = decoder.decode(imported);
      // The contract is to reject, but a refusal expressed as false must not authorize.
      if ((await host.authorizeImport(importer, name, isRoot === "1")) === false)
        throw new Error(`${importer} may not import ${name}`);
    },
    async (name) => JSON.stringify(await host.loadEnvironment(name)),
    async (name) => {
      const { inputs, outputs } = await loaded(providers, name, () => host.loadProvider(name));
      return JSON.stringify({ inputs, outputs });
    },
    (name, inputs, context) => {
      const opened = providers
        .get(name)
        .open(decoder.decode(inputs), executionContext(JSON.parse(context)));
      return json(opened, "open");
    },
    (environment, plaintext) => bytes(host.encrypt(environment, plaintext), "encrypt"),
    (environment, ciphertext) => bytes(host.decrypt(environment, ciphertext), "decrypt"),
    async (name) => {
      const rotator = await loaded(rotators, name, () => host.loadRotator(name));
      return JSON.stringify({
        inputs: rotator.inputs,
        state: rotator.state,
        outputs: rotator.outputs,
      });
    },
    (target, inputs, state) => {
      const [name, path, context] = JSON.parse(target);
      const opened = rotators
        .get(name)
        .open(decoder.decode(inputs), state, executionContext(context), path);
      return json(opened, "open");
    },
    (target, inputs, state) => {
      const [name, path, context] = JSON.parse(target);
      const rotated = rotators
        .get(name)
        .rotate(decoder.decode(inputs), state || null, executionContext(context), path);
      return json(rotated, "rotate");
    },
  ];
}

const toBytes = (answer) => (ArrayBuffer.isView(answer) ? answer : encoder.encode(answer ?? ""));

// An instance of the module. It is suspended while the host works, and nothing else may enter it then.
function instantiate(module) {
  // What the running operation works with.
  let operation;
  // Memory can move when it grows, so no view of it is kept.
  const view = (pointer, length) =>
    new Uint8Array(exports.memory.buffer, pointer >>> 0, length >>> 0);
  const text = (pointer, length) => decoder.decode(view(pointer, length));

  async function call(id, a, aLength, b, bLength, c, cLength) {
    try {
      operation.answer = toBytes(
        await operation.functions[id](
          text(a, aLength),
          view(b, bLength).slice(),
          text(c, cLength),
        ),
      );
      return operation.answer.length;
    } catch (error) {
      operation.failure = error;
      operation.answer = encoder.encode(message(error));
      return -1 - operation.answer.length;
    }
  }
  const { exports } = new WebAssembly.Instance(module, {
    env: {
      esc_call: new WebAssembly.Suspending(call),
      esc_take: (pointer, length) => view(pointer, length).set(operation.answer),
      esc_rotation: (rotators, rotatorsLength, yaml, yamlLength) => {
        operation.rotation = {
          rotators: JSON.parse(text(rotators, rotatorsLength)),
          yaml: yamlLength ? text(yaml, yamlLength) : null,
        };
      },
      esc_output: (json, length) => {
        operation.pieces.push(text(json, length));
      },
      esc_reply: (code, rest, restLength, diagnostics, diagnosticsLength) => {
        operation.pieces.push(text(rest, restLength));
        operation.reply = {
          code,
          result: operation.pieces.join(""),
          diagnostics: JSON.parse(text(diagnostics, diagnosticsLength)),
        };
      },
    },
  });
  exports.__wasm_call_ctors?.();
  const start = WebAssembly.promising(exports.esc_run);

  return {
    size: () => exports.memory.buffer.byteLength,
    async run(number, request, host) {
      operation = { functions: calls(host), answer: request, pieces: [] };
      await start(number, request.length);
      const { reply, rotation, failure } = operation;
      operation = undefined;
      return { reply, rotation, failure };
    },
  };
}

// Runs operations, each in an instance that no other has while it runs: they would share a stack, and
// could end in another order than they began. Making an instance takes longer than evaluating a small
// definition, so those that are done are kept for the next operations. There are never more than ran at
// the same time.
function createRunner(module) {
  const idle = [];
  let held = 0;

  function take() {
    const instance = idle.pop();
    if (!instance) return instantiate(module);
    held -= instance.size();
    return instance;
  }
  function giveBack(instance) {
    if (instance.size() > keptMemory) return;
    held += instance.size();
    idle.push(instance);
    // The largest goes first, so that a few that are large do not displace many that are small.
    while (held > keptInAll) {
      const largest = idle.reduce((found, { size }, i) => (size() > idle[found].size() ? i : found), 0);
      held -= idle[largest].size();
      idle.splice(largest, 1);
    }
  }
  return async (operation, request, host) => {
    const encoded = encoder.encode(JSON.stringify(request));
    let ended;
    try {
      const instance = take();
      ended = await instance.run(operations[operation], encoded, host);
      // One that failed is not used again.
      giveBack(instance);
    } catch (error) {
      throw new EvaluatorCrash(`The ESC evaluator failed: ${message(error)}`, { cause: error });
    }
    const { code, result, diagnostics } = ended.reply;
    if (code === status.failed) throw new Error(result, { cause: ended.failure });
    return {
      result: code === status.noResult ? null : result,
      diagnostics,
      rotation: ended.rotation,
    };
  };
}

// A missing definition would read as an empty one, and paths that are no list as a request to rotate
// everything.
function checkDefinition({ name, yaml }) {
  if (typeof name !== "string") throw new TypeError("name must be a string");
  if (typeof yaml !== "string") throw new TypeError("yaml must be a string");
}
function checkPaths(paths) {
  if (paths === undefined) return;
  if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string"))
    throw new TypeError("paths must be an array of strings");
}

function checkedLimits(given) {
  const limits = { ...defaultLimits };
  for (const name of Object.keys(limits)) {
    if (given[name] === undefined) continue;
    if (!Number.isSafeInteger(given[name]) || given[name] <= 0)
      throw new TypeError(`${name} must be a positive number of bytes`);
    limits[name] = given[name];
  }
  return limits;
}

export function createEvaluator(module, options = {}) {
  if (!WebAssembly.Suspending || !WebAssembly.promising)
    throw new Error("The ESC evaluator needs WebAssembly JavaScript Promise Integration");
  const limits = checkedLimits(options);
  const run = createRunner(module);

  async function evaluate(operation, request, host) {
    checkDefinition(request);
    const { result, diagnostics } = await run(operation, { ...request, limits }, host);
    return { environment: result, diagnostics };
  }
  async function rewrite(operation, name, yaml, host) {
    checkDefinition({ name, yaml });
    const { result, diagnostics } = await run(operation, { name, yaml }, host);
    return { yaml: result, diagnostics };
  }
  return {
    check: (request, host) => evaluate("check", request, host),
    open: (request, host) => evaluate("open", request, host),
    async rotate(request, host) {
      checkDefinition(request);
      checkPaths(request.paths);
      const limited = { ...request, limits };
      const { result, diagnostics, rotation } = await run("rotate", limited, host);
      return { environment: result, diagnostics, ...rotation };
    },
    encryptSecrets: (name, yaml, host) => rewrite("encryptSecrets", name, yaml, host),
    decryptSecrets: (name, yaml, host) => rewrite("decryptSecrets", name, yaml, host),
  };
}
