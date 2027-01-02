export class EvaluatorCrash extends Error {
  name = "EvaluatorCrash";
}

export class HostFailure extends Error {
  name = "HostFailure";
}

const encoder = new TextEncoder();
// A byte order mark is part of a definition or a secret.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const message = (error) => (error instanceof Error ? error.message : String(error));

// Numbers that evaluator.blood gives the same meaning.
const operations = { check: 0, open: 1, encryptSecrets: 2, decryptSecrets: 3, rotate: 4, functions: 5 };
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

const authorizeImport = 0;
const loadEnvironment = 1;

// The host's functions in the order in which evaluator.blood numbers them. Each gets two strings
// around one block of bytes and returns text, bytes or nothing.
function calls(host) {
  const providers = new Map();
  const rotators = new Map();
  // Every use of a name in one operation gets the same provider or rotator.
  function loaded(from, name, load) {
    if (!from.has(name)) from.set(name, load());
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
    async (name, inputs, context) => {
      const provider = await providers.get(name);
      const opened = provider.open(
        decoder.decode(inputs),
        executionContext(JSON.parse(context)),
      );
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
    async (target, inputs, state) => {
      const [name, path, context] = JSON.parse(target);
      const rotator = await rotators.get(name);
      const opened = rotator.open(decoder.decode(inputs), state, executionContext(context), path);
      return json(opened, "open");
    },
    async (target, inputs, state) => {
      const [name, path, context] = JSON.parse(target);
      const rotator = await rotators.get(name);
      const rotated = rotator.rotate(
        decoder.decode(inputs),
        state || null,
        executionContext(context),
        path,
      );
      return json(rotated, "rotate");
    },
  ];
}

const toBytes = (answer) => (ArrayBuffer.isView(answer) ? answer : encoder.encode(answer ?? ""));

const sameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

// The calls of one operation on the environment `root`. Most are begun before their answer is needed.
function createCalls(host, root) {
  const functions = calls(host);
  // All calls, and those with an answer that is still to be asked for, by what they have in common.
  const made = [];
  let expected = new Map();
  // The calls that load environments, of which each is loaded once. The root is there already.
  const environments = new Map([[root, undefined]]);
  // The answers by ticket, and the tickets in the order of their answers, of which `settled` has returned
  // some.
  const answers = [];
  const ready = [];
  let returned = 0;
  let wake;
  // The first `HostFailure`, which ends the operation.
  let failure;
  let stop;
  const stopped = new Promise((resolve) => {
    stop = resolve;
  });

  function fail(error) {
    if (failure) return;
    failure = error;
    stop();
    wake?.();
  }
  // Once the host has failed, every function of the module's ends it by throwing, so that it asks for
  // nothing more.
  const unlessFailed =
    (work) =>
    (...given) => {
      if (failure) throw failure;
      return work(...given);
    };

  // `answer` never rejects, as an operation can end without asking for it.
  function begin(id, a, b, c) {
    const answer = (async () => {
      try {
        return { bytes: toBytes(await functions[id](a, b, c)) };
      } catch (error) {
        if (error instanceof HostFailure) fail(error);
        return { bytes: encoder.encode(message(error)), failed: true, error };
      }
    })();
    const call = { id, a, b, c, answer };
    made.push(call);
    return call;
  }
  const kindOf = (id, a, c) => JSON.stringify([id, a, c]);
  function expect(call) {
    const kind = kindOf(call.id, call.a, call.c);
    const others = expected.get(kind);
    if (others) others.push(call);
    else expected.set(kind, [call]);
  }
  function takeExpected(id, a, b, c) {
    if (expected.size === 0) return undefined;
    const found = expected.get(kindOf(id, a, c)) ?? [];
    const at = found.findIndex((call) => sameBytes(call.b, b));
    return at === -1 ? undefined : found.splice(at, 1)[0];
  }
  // Returns the ticket for the answer that `work` resolves to, and the `next` one if it has that.
  function ticketFor(work) {
    const ticket = answers.push(undefined) - 1;
    work.then((answer) => {
      answers[ticket] = answer;
      ready.push(ticket);
      wake?.();
    });
    return ticket;
  }
  async function authorizeAndLoad(importer, imported, isRoot) {
    const authorized = await begin(authorizeImport, importer, imported, isRoot).answer;
    // Only what may be imported is loaded, and nothing once the operation has ended.
    if (authorized.failed || failure) return authorized;
    const name = decoder.decode(imported);
    if (!environments.has(name)) environments.set(name, begin(loadEnvironment, name, new Uint8Array(0), ""));
    return { ...authorized, next: await environments.get(name)?.answer };
  }
  return {
    failure: () => failure,
    call: unlessFailed(async (id, a, b, c) => {
      const { answer } = takeExpected(id, a, b, c) ?? begin(id, a, b, c);
      // Another call that was begun can fail before this one is answered.
      await Promise.race([answer, stopped]);
      if (failure) throw failure;
      return answer;
    }),
    begin: unlessFailed((...asked) => ticketFor(begin(...asked).answer)),
    expect: unlessFailed((...asked) => expect(begin(...asked))),
    import: unlessFailed((...asked) => ticketFor(authorizeAndLoad(...asked))),
    settled: unlessFailed(() => {
      if (returned < ready.length) return ready[returned++];
      return new Promise((resolve, reject) => {
        wake = () => {
          wake = undefined;
          if (failure) reject(failure);
          else resolve(ready[returned++]);
        };
      });
    }),
    answer(ticket) {
      const answer = answers[ticket];
      answers[ticket] = answer.next;
      return answer;
    },
    restart() {
      expected = new Map();
      made.forEach(expect);
    },
  };
}

// An instance of the module. It is suspended while the host works, and nothing else may enter it then.
function instantiate(module) {
  // What the running operation works with.
  let operation;
  // Memory can move when it grows, so no view of it is kept.
  const view = (pointer, length) =>
    new Uint8Array(exports.memory.buffer, pointer >>> 0, length >>> 0);
  const text = (pointer, length) => decoder.decode(view(pointer, length));

  // Keeps an answer for `esc_take` and returns its length, as evaluator.blood describes it.
  function answered({ bytes, failed, error }) {
    operation.answer = bytes;
    if (!failed) return bytes.length;
    operation.failure = error;
    return -1 - bytes.length;
  }
  const given = (a, aLength, b, bLength, c, cLength) => [
    text(a, aLength),
    view(b, bLength).slice(),
    text(c, cLength),
  ];
  const { exports } = new WebAssembly.Instance(module, {
    env: {
      esc_call: new WebAssembly.Suspending(async (id, ...block) =>
        answered(await operation.calls.call(id, ...given(...block))),
      ),
      esc_begin: (id, ...block) => operation.calls.begin(id, ...given(...block)),
      esc_settled: new WebAssembly.Suspending(() => operation.calls.settled()),
      esc_answer: (ticket) => answered(operation.calls.answer(ticket)),
      esc_expect: (id, ...block) => operation.calls.expect(id, ...given(...block)),
      esc_import: (...block) => operation.calls.import(...given(...block)),
      esc_restart: () => operation.calls.restart(),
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
      esc_positions: (complete) => {
        const written = operation.pieces.join("");
        operation.pieces = [];
        if (complete) operation.positions = written;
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
    async run(number, request, root, host) {
      const calls = createCalls(host, root);
      operation = { calls, answer: request, pieces: [] };
      try {
        await start(number, request.length);
      } catch (error) {
        throw calls.failure() ?? error;
      }
      const { reply, rotation, positions, failure } = operation;
      operation = undefined;
      return { reply, rotation, positions, failure };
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
      ended = await instance.run(operations[operation], encoded, request.name, host);
      // One that failed is not used again.
      giveBack(instance);
    } catch (error) {
      if (error instanceof HostFailure) throw new Error(message(error), { cause: error });
      throw new EvaluatorCrash(`The ESC evaluator failed: ${message(error)}`, { cause: error });
    }
    const { code, result, diagnostics } = ended.reply;
    if (code === status.failed) throw new Error(result, { cause: ended.failure });
    return {
      result: code === status.noResult ? null : result,
      diagnostics,
      rotation: ended.rotation,
      positions: ended.positions ?? null,
    };
  };
}

// A missing definition would read as an empty one, and paths that are no list as a request to rotate
// everything.
function checkDefinition({ name, yaml }) {
  if (typeof name !== "string") throw new TypeError("name must be a string");
  if (typeof yaml !== "string") throw new TypeError("yaml must be a string");
}
function checkPaths(paths, name) {
  if (paths === undefined) return;
  if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string"))
    throw new TypeError(`${name} must be an array of strings`);
}

function checkFlag(value, name) {
  if (value !== undefined && typeof value !== "boolean")
    throw new TypeError(`${name} must be a boolean`);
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
    const { result, diagnostics, positions } = await run(operation, { ...request, limits }, host);
    const evaluation = { environment: result, diagnostics };
    return operation === "check" && request.positions ? { ...evaluation, positions } : evaluation;
  }
  async function rewrite(operation, name, yaml, host) {
    checkDefinition({ name, yaml });
    const { result, diagnostics } = await run(operation, { name, yaml }, host);
    return { yaml: result, diagnostics };
  }
  return {
    async check(request, host) {
      checkPaths(request.unknownContext, "unknownContext");
      checkFlag(request.positions, "positions");
      return evaluate("check", request, host);
    },
    open: (request, host) => evaluate("open", request, host),
    async rotate(request, host) {
      checkDefinition(request);
      checkPaths(request.paths, "paths");
      checkFlag(request.rotateOnFailedImport, "rotateOnFailedImport");
      const limited = { ...request, limits };
      const { result, diagnostics, rotation } = await run("rotate", limited, host);
      return { environment: result, diagnostics, ...rotation };
    },
    functions: async () => JSON.parse((await run("functions", { name: "" }, {})).result),
    encryptSecrets: (name, yaml, host) => rewrite("encryptSecrets", name, yaml, host),
    decryptSecrets: (name, yaml, host) => rewrite("decryptSecrets", name, yaml, host),
  };
}
