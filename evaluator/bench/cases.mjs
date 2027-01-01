// What the benchmarks evaluate. `npm run bench` runs each case in processes of its own.

const lines = (count, line) => Array.from({ length: count }, (_, i) => line(i)).join("");
const key = (i) => `k${String(i).padStart(5, "0")}`;
const flip = (bytes) => bytes.map((byte) => byte ^ 128);

// `count` environments p/e0, p/e1 and so on.
const environments = (count, yaml) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`p/e${i}`, yaml(i)]));

// A provider that says what it takes, as real ones do.
const strict = (size) => {
  const names = Array.from({ length: size }, (_, i) => key(i));
  const properties = Object.fromEntries(names.map((name) => [name, { type: "string" }]));
  return { type: "object", properties, required: names };
};

// A secret that `flip` decrypts.
const sealed = "ZXNjeAAAAAHhrfPl4/Ll9K324ez15a3v5q3h7q3p7fDv8vSOnJpm";

const shapes = {
  tiny: () => ({ yaml: "values: {a: ok}\n" }),
  // An import, a provider and a secret, as most definitions have.
  service: () => ({
    yaml: `imports: [p/e0]\nvalues:\n  login:\n    fn::open::any: {role: "\${account}-reader", region: "\${region}"}\n  key: {fn::secret: a-secret-key}\n  environmentVariables:\n    ROLE: \${login.role}\n    URL: "https://\${region}.example.com/?key=\${key}"\n${lines(6, (i) => `    NAME_${i}: value-${i}\n`)}`,
    imports: environments(1, () => "values: {region: eu-1, account: app}\n"),
  }),
  // Objects that refer to each other. Should grow with the size.
  generated: (size) => ({
    yaml: `values:\n  k0: {name: service-0, port: 8000}\n${lines(size - 1, (i) => `  k${i + 1}:\n    name: service-${i + 1}\n    port: ${8001 + i}\n    url: http://\${k${i}.name}:\${k${i}.port}/\n    tags: {fn::join: [",", [a, b, c]]}\n`)}`,
  }),
  // References to a list. What is written grows with the square of the size.
  copies: (size) => ({
    yaml: `values:\n  a: [${"x, ".repeat(size)}x]\n  b:\n${"    - ${a}\n".repeat(size)}`,
  }),
  // Environments that each import the next, and have a key of their own.
  "import-chain": (size) => ({
    yaml: "imports: [p/e0]\nvalues: {x: 1}\n",
    imports: environments(
      size,
      (i) => `${i + 1 === size ? "" : `imports: [p/e${i + 1}]\n`}values: {v${i}: 1}\n`,
    ),
  }),
  // One environment that imports all the others.
  "import-list": (size) => ({
    yaml: `imports: [${lines(size, (i) => `p/e${i}, `)}]\nvalues: {x: 1}\n`,
    imports: environments(size, (i) => `values: {v${i}: 1}\n`),
  }),
  // The same, where each logs in to a provider and has a secret.
  logins: (size) => ({
    yaml: `imports: [${lines(size, (i) => `p/e${i}, `)}]\nvalues: {x: 1}\n`,
    imports: environments(
      size,
      (i) => `values:\n  login${i}: {fn::open::any: {role: reader}}\n  key${i}: {fn::secret: {ciphertext: ${sealed}}}\n`,
    ),
  }),
  // The inputs of a provider with a schema.
  inputs: (size) => ({
    yaml: `values:\n  a:\n    fn::open::strict:\n${lines(size, (i) => `      ${key(i)}: v\n`)}`,
  }),
  // Encrypted secrets that do not depend on each other.
  secrets: (size) => ({
    yaml: `values:\n${lines(size, (i) => `  ${key(i)}: {fn::secret: a-secret-value-${i}}\n`)}`,
  }),
};

const warm = (shape, size) => ({ group: "warm", shape, size });
const growth = (shape, ...sizes) => sizes.map((size) => ({ group: "growth", shape, size }));

/** Benchmarks by name. Those of a shape in `growth` are compared with each other. `wait` is how many
 * milliseconds the host takes to answer, and `fresh` evaluates each time in a new instance. */
export const cases = Object.fromEntries(
  [
    warm("tiny"),
    { ...warm("tiny"), fresh: true },
    warm("service"),
    warm("generated", 200),
    warm("copies", 100),
    { group: "waits", shape: "secrets", size: 10, wait: 5 },
    { group: "waits", shape: "import-list", size: 10, wait: 5 },
    { group: "waits", shape: "logins", size: 10, wait: 5 },
    { group: "waits", shape: "import-chain", size: 5, wait: 5 },
    ...growth("generated", 50, 100, 400),
    ...growth("copies", 30, 60, 120),
    ...growth("import-chain", 40, 80, 160),
    ...growth("import-list", 80, 160, 320),
    ...growth("inputs", 250, 500, 1000),
    ...growth("secrets", 50, 100, 200),
    // Takes about 25 MiB, more than most.
    { group: "warm", shape: "generated", size: 2000 },
  ].map((one) => {
    const size = one.size ? `-${one.size}` : "";
    return [`${one.shape}${size}${one.fresh ? " (new instance)" : ""}${one.wait ? " (host waits)" : ""}`, one];
  }),
);

/** What the case evaluates and the host that it has. */
export function prepare({ shape, size, wait }) {
  const { yaml, imports = {} } = shapes[shape](size);
  const answer = async (value) => {
    if (wait) await new Promise((done) => setTimeout(done, wait));
    return value;
  };
  const open = async (inputs) => answer(`{"value":${inputs}}`);
  const host = {
    authorizeImport: async () => {},
    loadEnvironment: async (name) => answer({ name, yaml: imports[name] }),
    loadProvider: async (name) =>
      name === "strict" ? { inputs: strict(size), outputs: true, open } : { inputs: true, outputs: true, open },
    encrypt: async (_environment, bytes) => flip(bytes),
    decrypt: async (_environment, bytes) => answer(flip(bytes)),
  };
  const length = [yaml, ...Object.values(imports)].reduce((sum, text) => sum + text.length, 0);
  return { yaml, host, length };
}
