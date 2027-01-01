// Evaluates definitions as a busy service does, many at once and with a host that answers after a while,
// and prints how that went as JSON. Used by programs/esc_harness.blood, which gives the request on
// standard input. Everything but the engine is the same for each.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { createEvaluator } from "../../evaluator/evaluator.js";

const request = JSON.parse(readFileSync(0, "utf8"));
const { engine, scenario } = request;

// Milliseconds that the host takes for what a service has to ask others.
const waits = { slow: { environment: 2, open: 10, decrypt: 1 }, none: { environment: 0, open: 0, decrypt: 0 } };
const wait = waits[scenario.waits];
const after = (ms, value) => (ms ? new Promise((done) => setTimeout(done, ms, value)) : Promise.resolve(value));

// ---- Definitions. Each tenant has its own values, so that an answer to another one would be noticed.

const flip = (bytes) => bytes.map((byte) => byte ^ 128);
const lines = (count, line) => Array.from({ length: count }, (_, i) => line(i)).join("");
const variables = (tenant, count) => lines(count, (i) => `    NAME_${i}: ${tenant}-value-${i}\n`);
const kinds = {
  // Settings alone.
  small: (tenant) => ({ yaml: `values:\n  stage: ${tenant}\n  environmentVariables:\n    STAGE: \${stage}\n${variables(tenant, 8)}` }),
  // An import, a provider and a secret.
  typical: (tenant) => ({
    yaml: `imports: [${tenant}/base]\nvalues:\n  login:\n    fn::open::test: {role: "\${account}-reader", region: "\${region}"}\n  key: {fn::secret: ${tenant}-key}\n  environmentVariables:\n    ROLE: \${login.role}\n    URL: "https://\${region}.example.com/?key=\${key}"\n${variables(tenant, 6)}`,
    imports: { base: `values:\n  region: eu-1\n  account: ${tenant}\n` },
  }),
  // Imports that override each other, two providers and three secrets.
  layered: (tenant) => ({
    yaml: `imports: [${tenant}/shared, ${tenant}/region, ${tenant}/app]\nvalues:\n  database:\n    fn::open::test: {host: "\${service.host}", user: "\${account}"}\n  queue:\n    fn::open::test: {name: "\${service.name}-jobs"}\n  secrets:\n${lines(3, (i) => `    s${i}: {fn::secret: ${tenant}-secret-${i}}\n`)}  environmentVariables:\n    DATABASE: "\${database.user}@\${database.host}"\n    QUEUE: \${queue.name}\n    SECRET: \${secrets.s1}\n`,
    imports: {
      shared: `values:\n  account: ${tenant}\n  service: {name: none, host: none, port: 80}\n  environmentVariables:\n${variables(tenant, 15)}`,
      region: `values:\n  region: eu-1\n  service: {host: eu-1.example.com}\n  environmentVariables:\n${variables(`${tenant}-eu`, 10)}`,
      app: `values:\n  service: {name: ${tenant}-app, port: 8080}\n  environmentVariables:\n${variables(`${tenant}-app`, 5)}`,
    },
  }),
  // 200 objects that refer to each other, as `generated-200` of the benchmark.
  large: (tenant) => ({
    yaml: `values:\n  k0: {name: ${tenant}, port: 8000}\n${lines(199, (i) => `  k${i + 1}:\n    name: service-${i + 1}\n    port: ${8001 + i}\n    url: http://\${k${i}.name}:\${k${i}.port}/\n    tags: {fn::join: [",", [a, b, c]]}\n`)}`,
  }),
};
// How many of 100 evaluations are of each kind.
const mixes = {
  small: { small: 100 },
  service: { small: 50, typical: 35, layered: 15 },
  "service+large": { small: 50, typical: 34, layered: 15, large: 1 },
};
const TENANTS = 50;

const module = new WebAssembly.Module(readFileSync(request.module));
const evaluator = createEvaluator(module);
const environments = new Map();
const cases = {};
for (const kind of Object.keys(mixes[scenario.mix])) {
  cases[kind] = [];
  for (let i = 0; i < TENANTS; i++) {
    const { yaml, imports = {} } = kinds[kind](`t${i}`);
    for (const [name, text] of Object.entries(imports)) environments.set(`t${i}/${name}`, text);
    // What a service stores has its secrets encrypted.
    const sealed = await evaluator.encryptSecrets(`t${i}/${kind}`, yaml, { encrypt: async (_, bytes) => flip(bytes) });
    if (sealed.yaml === null) throw new Error(sealed.diagnostics[0].summary);
    cases[kind].push({ name: `t${i}/${kind}`, yaml: sealed.yaml });
  }
}
const context = { pulumi: { user: { id: "USER_123" } } };

// ---- The host, which is the same for each engine

const calls = { loadEnvironment: 0, open: 0, decrypt: 0 };
const test = {
  inputs: true,
  outputs: true,
  open: (inputs) => (calls.open++, after(wait.open, `{"value":${inputs}}`)),
};
const host = {
  authorizeImport: async () => {},
  loadEnvironment: (name) => (calls.loadEnvironment++, after(wait.environment, { name, yaml: environments.get(name) })),
  loadProvider: async () => test,
  decrypt: (_environment, bytes) => (calls.decrypt++, after(wait.decrypt, flip(bytes))),
};

// ---- Engines: each has `open`, which returns the environment as JSON, and the memory of its instances

let instances = 0;
const engines = {
  async escape() {
    const { Instance } = WebAssembly;
    // An instance that is dropped keeps its memory until V8 collects it.
    const made = new Set();
    const collected = new FinalizationRegistry((reference) => made.delete(reference));
    WebAssembly.Instance = class extends Instance {
      constructor(...options) {
        super(...options);
        const reference = new WeakRef(this.exports.memory);
        made.add(reference);
        collected.register(this.exports.memory, reference);
        instances++;
      }
    };
    const own = createEvaluator(module);
    return {
      open: async ({ name, yaml }) => {
        const { environment, diagnostics } = await own.open({ name, yaml, context, trace: true }, host);
        if (diagnostics.length) throw new Error(diagnostics[0].summary);
        return environment;
      },
      memory: () => {
        let bytes = 0;
        for (const reference of made) bytes += reference.deref()?.buffer.byteLength ?? 0;
        return bytes;
      },
    };
  },
  async pulumi() {
    await import(request.runtime);
    const go = new globalThis.Go();
    const instance = await WebAssembly.instantiate(new WebAssembly.Module(readFileSync(request.reference)), go.importObject);
    // Runs until main waits to be called.
    go.run(instance);
    instances = 1;
    const given = JSON.stringify(context);
    return {
      open: ({ name, yaml }) =>
        new Promise((resolve, reject) => {
          const done = (environment, diagnostics) =>
            diagnostics === "[]" ? resolve(environment) : reject(new Error(diagnostics));
          globalThis.escOpen(name, yaml, given, host, done, (message) => reject(new Error(message)));
        }),
      memory: () => instance.exports.mem.buffer.byteLength,
    };
  },
  // Asks the host what an evaluation asks and evaluates nothing: what is left is the cost of this test.
  async none() {
    const asked = { small: [0, 0, 0], typical: [1, 1, 1], layered: [3, 2, 3], large: [0, 0, 0] };
    return {
      open: async ({ name }) => {
        const [tenant, kind] = name.split("/");
        const [imports, opens, secrets] = asked[kind];
        // At the same time where nothing depends on the other, as the least that an engine can wait.
        const several = (count, ask) => Array.from({ length: count }, (_, i) => ask(i));
        await Promise.all(
          several(imports, async (i) => {
            await host.authorizeImport();
            await host.loadEnvironment(`${tenant}/${["shared", "region", "app"][i]}`);
          }),
        );
        await Promise.all([
          ...several(opens, async () => {
            await host.loadProvider();
            await test.open("{}");
          }),
          ...several(secrets, () => host.decrypt("", new Uint8Array(8))),
        ]);
        return name;
      },
      memory: () => 0,
    };
  },
};
const running = await engines[engine]();

// What each definition evaluates to, first alone. The digests are the same for each engine.
const sorted = (value) =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
      : value;
const digest = createHash("sha256");
const asked = {};
for (const [kind, definitions] of Object.entries(cases)) {
  const before = { ...calls };
  for (const definition of definitions) {
    definition.expected = await running.open(definition);
    if (engine !== "none") digest.update(JSON.stringify(sorted(JSON.parse(definition.expected))));
  }
  const count = (name) => (calls[name] - before[name]) / TENANTS;
  asked[kind] = [count("loadEnvironment"), count("open"), count("decrypt")];
  // The least: no import has one of its own, and providers and secrets do not depend on each other.
  const [imports, opens, secrets] = asked[kind];
  const waits = (imports && wait.environment) + Math.max(opens && wait.open, secrets && wait.decrypt);
  for (const definition of definitions) definition.waits = waits;
}

// ---- Load

// The same sequence of definitions and arrivals each time.
let state = 1;
function random() {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}
const deck = Object.entries(mixes[scenario.mix]).flatMap(([kind, share]) => Array(share).fill(kind));
const next = () => {
  const kind = deck[Math.floor(random() * deck.length)];
  return cases[kind][Math.floor(random() * TENANTS)];
};

// Milliseconds that each took on top of the least that the host makes it wait.
let latencies = [];
let current = 0;
let most = 0;
let wrong = 0;
async function serve(due) {
  const definition = next();
  current++;
  most = Math.max(most, current);
  try {
    if ((await running.open(definition)) !== definition.expected) wrong++;
  } finally {
    current--;
  }
  latencies.push(performance.now() - due - definition.waits);
}

// Each of `clients` asks again as soon as it has an answer.
async function closed(clients, until) {
  await Promise.all(
    Array.from({ length: clients }, async () => {
      while (performance.now() < until) await serve(performance.now());
    }),
  );
}

// Evaluations arrive at random, `rate` in a second on average, whether others are done or not. One that
// has to wait counts from when it was due, not from when this got to it. Those that have not begun when
// the time is over are not served.
let unserved = 0;
async function open(rate, until) {
  let due = performance.now();
  const all = new Set();
  while (due < until) {
    due += (-Math.log(1 - random()) * 1000) / rate;
    const ahead = due - performance.now();
    if (ahead > 0) await new Promise((done) => setTimeout(done, ahead));
    // Timers cannot run while evaluations take every turn, and neither could a server's sockets.
    else if (performance.now() < until && all.size % 16 === 0) await new Promise((done) => setImmediate(done));
    if (performance.now() >= until) {
      if (due < until) unserved++;
      continue;
    }
    const one = serve(due).finally(() => all.delete(one));
    all.add(one);
  }
  await Promise.all(all);
}

const load = (seconds) => {
  const until = performance.now() + seconds * 1000;
  return scenario.rate ? open(scenario.rate, until) : closed(scenario.clients, until);
};
// V8 optimizes what the engine uses most, Go's heap grows to its usual size, and escape makes the
// instances that a load needs.
await closed(64, performance.now() + request.warmup * 1000);
await new Promise((done) => setTimeout(done, 100));

latencies = [];
most = 0;
wrong = 0;
let peak = running.memory();
let resident = process.memoryUsage.rss();
const sampling = setInterval(() => {
  peak = Math.max(peak, running.memory());
  resident = Math.max(resident, process.memoryUsage.rss());
}, 20);
const before = instances;
const processor = process.cpuUsage();
const turns = performance.eventLoopUtilization();
const began = performance.now();
await load(request.seconds);
const elapsed = performance.now() - began;
const { user, system } = process.cpuUsage(processor);
const busy = performance.eventLoopUtilization(turns).utilization;
clearInterval(sampling);

latencies.sort((a, b) => a - b);
const at = (share) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * share))] ?? 0;
console.log(
  JSON.stringify({
    digest: engine === "none" ? "" : digest.digest("hex"),
    asked: JSON.stringify(asked),
    completed: latencies.length,
    wrong,
    unserved,
    per_second: (latencies.length * 1000) / elapsed,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    cpu_ms: (user + system) / 1000 / Math.max(latencies.length, 1),
    busy,
    most_at_once: most,
    made: instances - before,
    memory: peak,
    resident,
  }),
);
process.exit();
