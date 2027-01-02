// Tests the bridge, not the language: escape has its own conformance checks against Pulumi's evaluator.
// Needs `npm run build` first.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createEvaluator, EvaluatorCrash, HostFailure } from "@makana-foo/escape";

const wasm = await readFile(new URL(import.meta.resolve("@makana-foo/escape/esc.wasm")));
const evaluator = createEvaluator(await WebAssembly.compile(wasm));

// A stand-in cipher that binds a ciphertext to its environment.
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const secrets = {
  encrypt: async (environment, plaintext) =>
    encoder.encode(`${environment}|${decoder.decode(plaintext)}`),
  decrypt: async (environment, ciphertext) => {
    const text = decoder.decode(ciphertext);
    if (!text.startsWith(`${environment}|`)) throw new Error("cannot decrypt");
    return encoder.encode(text.slice(environment.length + 1));
  },
};
const host = (overrides = {}) => ({
  ...secrets,
  loadEnvironment: async (name) => {
    throw new Error(`environment '${name}' not found`);
  },
  authorizeImport: async () => {},
  loadProvider: async (name) => {
    throw new Error(`provider '${name}' not found`);
  },
  loadRotator: async (name) => {
    throw new Error(`rotator '${name}' not found`);
  },
  ...overrides,
});
const environments = (definitions) => async (name) => {
  if (!Object.hasOwn(definitions, name)) throw new Error(`environment '${name}' not found`);
  return { name, yaml: definitions[name] };
};
const request = (yaml, options) => ({
  name: "p/root",
  yaml,
  context: {},
  trace: false,
  ...options,
});
async function open(yaml, overrides, options) {
  const { environment, diagnostics } = await evaluator.open(
    request(yaml, options),
    host(overrides),
  );
  return {
    properties: environment && JSON.parse(environment).properties,
    diagnostics,
    environment,
  };
}
const summaries = ({ diagnostics }) => diagnostics.map(({ summary }) => summary).join("\n");

test("opens imports, context and interpolation", async () => {
  const result = await open(
    "imports: [p/base]\nvalues:\n  hi: ${context.pulumi.user.login}@${region} in ${context.currentEnvironment.name}\n",
    { loadEnvironment: environments({ "p/base": "values: {region: eu}\n" }) },
    { context: { pulumi: { user: { login: "ada" } } } },
  );
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.properties.hi.value, "ada@eu in p/root");
  assert.equal(result.properties.region.value, "eu");
});

test("keeps numbers that JavaScript cannot represent", async () => {
  const { environment } = await open("values: {big: 12345678901234567890}\n");
  assert.match(environment, /"value":12345678901234567890/);
});

test("a refused import is a diagnostic with a range and is not loaded", async () => {
  const loaded = [];
  const result = await open("imports: [p/secret]\nvalues: {a: 1}\n", {
    authorizeImport: async (importer, imported, importerIsRoot) => {
      assert.deepEqual([importer, imported, importerIsRoot], ["p/root", "p/secret", true]);
      throw new Error("not accessible");
    },
    loadEnvironment: async (name) => {
      loaded.push(name);
      return { name, yaml: "values: {leak: 1}\n" };
    },
  });
  assert.match(summaries(result), /not accessible/);
  assert.equal(result.diagnostics[0].severity, "error");
  assert.equal(result.diagnostics[0].range.begin.line, 1);
  assert.deepEqual(loaded, []);
  assert.equal(result.properties.leak, undefined);
});

test("secrets are encrypted in place and belong to their environment", async () => {
  const plain = "values:\n  # the token\n  token:\n    fn::secret: hunter2\n";
  const sealed = await evaluator.encryptSecrets("p/base", plain, secrets);
  assert.deepEqual(sealed.diagnostics, []);
  assert.doesNotMatch(sealed.yaml, /hunter2/);
  assert.match(sealed.yaml, /# the token/);
  assert.equal((await evaluator.decryptSecrets("p/base", sealed.yaml, secrets)).yaml, plain);

  // Through an import, the imported environment's own name decrypts it.
  const loadEnvironment = environments({ "p/base": sealed.yaml });
  const opened = await open("imports: [p/base]\n", { loadEnvironment });
  assert.deepEqual(opened.diagnostics, []);
  assert.equal(opened.properties.token.value, "hunter2");
  assert.equal(opened.properties.token.secret, true);

  // Copied elsewhere, it cannot be opened.
  const copied = await open(sealed.yaml);
  assert.notDeepEqual(copied.diagnostics, []);
  assert.doesNotMatch(copied.environment ?? "", /hunter2/);
  await assert.rejects(evaluator.decryptSecrets("p/root", sealed.yaml, secrets), /cannot decrypt/);
});

// What Pulumi ESC and escape on its own either drop, refuse or leave as it is.
test("encryption leaves no plaintext where the evaluator does not look", async () => {
  const later = "values: {a: 1}\n---\nvalues:\n  b: {fn::secret: hunter2}\n";
  assert.equal((await evaluator.encryptSecrets("p/base", later, secrets)).yaml, "values: {a: 1}\n");
  const alias = "values:\n  a: &p hunter2\n  b: {fn::secret: *p}\n";
  const key = "values:\n  b:\n    ? {fn::secret: hunter2}\n    : 1\n";
  for (const definition of [alias, key]) {
    const refused = await evaluator.encryptSecrets("p/base", definition, secrets);
    assert.equal(refused.yaml, null);
    assert.notDeepEqual(refused.diagnostics, []);
  }
});

test("check neither decrypts secrets nor opens providers unless asked", async () => {
  const { yaml } = await evaluator.encryptSecrets(
    "p/root",
    "values:\n  token: {fn::secret: hunter2}\n  login: {fn::open::demo: {}}\n",
    secrets,
  );
  let decrypted = 0;
  const checking = host({
    decrypt: (...args) => {
      decrypted++;
      return secrets.decrypt(...args);
    },
    loadProvider: async () => ({
      inputs: true,
      outputs: { type: "string" },
      open: () => assert.fail("check opened a provider"),
    }),
  });
  const hidden = await evaluator.check({ ...request(yaml), showSecrets: false }, checking);
  assert.deepEqual(hidden.diagnostics, []);
  assert.equal(decrypted, 0);
  assert.doesNotMatch(hidden.environment, /hunter2/);
  assert.equal(JSON.parse(hidden.environment).properties.login.unknown, true);
  const shown = await evaluator.check({ ...request(yaml), showSecrets: true }, checking);
  assert.match(shown.environment, /hunter2/);
});

test("providers get typed inputs and their secrets stay secret", async () => {
  const loadProvider = async (name) => {
    assert.equal(name, "demo");
    return {
      inputs: { type: "object", properties: { region: { type: "string" } }, required: ["region"] },
      outputs: { type: "object", properties: { key: { type: "string" } } },
      open: async (inputs, context) => {
        assert.equal(context.rootEnvironment, "p/root");
        assert.equal(context.currentEnvironment, "p/root");
        const { region } = JSON.parse(inputs);
        return JSON.stringify({ value: { key: { value: `key-${region.value}`, secret: true } } });
      },
    };
  };
  const opened = await open(
    "values:\n  login: {fn::open::demo: {region: eu}}\n  copy: ${login.key}\n",
    { loadProvider },
  );
  assert.deepEqual(opened.diagnostics, []);
  assert.equal(opened.properties.copy.value, "key-eu");
  assert.equal(opened.properties.copy.secret, true);
  const invalid = await open("values:\n  login: {fn::open::demo: {region: [1]}}\n", {
    loadProvider,
  });
  assert.match(summaries(invalid), /string/);
});

const rotator = (overrides) => ({
  inputs: { type: "object" },
  state: {
    type: "object",
    properties: { token: { type: "string" } },
    required: ["token"],
  },
  outputs: { type: "string" },
  open: async (_inputs, state) => {
    const token = JSON.parse(state).value?.token;
    return JSON.stringify(token ?? { unknown: true });
  },
  rotate: async (_inputs, state) => {
    const previous = state === null ? "first" : `${JSON.parse(state).value.token.value}-next`;
    return JSON.stringify({ value: { token: { value: previous, secret: true } } });
  },
  ...overrides,
});
const rotate = (yaml, overrides, options) =>
  evaluator.rotate(request(yaml, options), host(overrides));

test("opens a rotator with state and leaves a rotator without state unknown", async () => {
  const loadRotator = async () => rotator({ state: true });
  const { properties, diagnostics } = await open(
    "values:\n  ready: {fn::rotate::demo: {inputs: {}, state: {token: ready}}}\n  empty: {fn::rotate::demo: {inputs: {}}}\n",
    { loadRotator },
  );
  assert.deepEqual(diagnostics, []);
  assert.equal(properties.ready.value, "ready");
  assert.equal(properties.empty.unknown, true);
});

test("checks rotators using their schemas without opening or rotating them", async () => {
  const checked = await evaluator.check(
    request("values: {key: {fn::rotate::demo: {inputs: {}, state: {token: []}}}}\n", {
      showSecrets: false,
    }),
    host({
      loadRotator: async () =>
        rotator({
          open: async () => assert.fail("check opened a rotator"),
          rotate: async () => assert.fail("check rotated a value"),
        }),
    }),
  );
  assert.match(summaries(checked), /string/);
  assert.equal(JSON.parse(checked.environment).properties.key.unknown, true);
});

test("creates and replaces rotator state in place and returns encryptable secrets", async () => {
  const definition = `# the definition
values:
  key:
    fn::rotate::demo:
      # keep this input comment
      inputs: {}
  untouched: 'as written' # keep this too
`;
  const loadRotator = async () => rotator();
  const first = await rotate(definition, { loadRotator });
  assert.deepEqual(first.diagnostics, []);
  assert.deepEqual(first.rotators, [{ path: "key", name: "demo" }]);
  assert.match(first.yaml, /"?fn::secret"?: first/);
  assert.match(first.yaml, /# the definition\nvalues:/);
  assert.match(first.yaml, /# keep this input comment\n {6}inputs: \{\}/);
  assert.match(first.yaml, /untouched: 'as written' # keep this too/);
  assert.equal(JSON.parse(first.environment).properties.key.value, "first");

  const sealed = await evaluator.encryptSecrets("p/root", first.yaml, secrets);
  assert.deepEqual(sealed.diagnostics, []);
  assert.doesNotMatch(sealed.yaml, /first/);
  const second = await rotate(sealed.yaml, { loadRotator });
  assert.deepEqual(second.diagnostics, []);
  assert.deepEqual(second.rotators, first.rotators);
  assert.match(second.yaml, /fn::secret: first-next/);
  assert.equal(JSON.parse(second.environment).properties.key.secret, true);
});

test("opens imported rotators but never rotates them", async () => {
  const yaml = "imports: [p/credentials]\n";
  const overrides = {
    loadEnvironment: environments({
      "p/credentials":
        "values: {key: {fn::rotate::demo: {inputs: {}, state: {token: imported}}}}\n",
    }),
    loadRotator: async () =>
      rotator({ rotate: async () => assert.fail("rotated an imported definition") }),
  };
  const opened = await open(yaml, overrides);
  assert.deepEqual(opened.diagnostics, []);
  assert.equal(opened.properties.key.value, "imported");
  assert.deepEqual(await rotate(yaml, overrides), {
    environment: opened.environment,
    diagnostics: [],
    rotators: [],
    yaml: null,
  });
});

test("reports rotators in document order without discarding successful states", async () => {
  const yaml = `values:
  z: {fn::rotate::works: {inputs: {}}}
  a: {fn::rotate::broken: {inputs: {}, state: {token: keep-me}}}
`;
  const result = await rotate(yaml, {
    loadRotator: async (name) =>
      name === "works"
        ? rotator()
        : rotator({
            rotate: async () => {
              throw new Error("rotation refused");
            },
          }),
  });
  assert.deepEqual(result.rotators[0], { path: "z", name: "works" });
  assert.equal(result.rotators[1].path, "a");
  assert.equal(result.rotators[1].name, "broken");
  assert.match(result.rotators[1].error, /rotation refused/);
  assert.match(result.yaml, /"?fn::secret"?: first/);
  assert.match(
    result.yaml,
    /a: \{fn::rotate::broken: \{inputs: \{\}, state: \{token: keep-me\}\}\}/,
  );
});

test("rotation paths select exact property paths, including quoted keys and indexes", async () => {
  const result = await rotate(
    `values:
  'has.dot':
    - {fn::rotate::demo: {inputs: {}, state: {token: left}}}
    - {fn::rotate::demo: {inputs: {}, state: {token: right}}}
`,
    { loadRotator: async () => rotator() },
    { paths: ['["has.dot"][1]'] },
  );
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.rotators, [{ path: '["has.dot"][1]', name: "demo" }]);
  assert.match(result.yaml, /state: \{token: left\}/);
  assert.match(result.yaml, /"?fn::secret"?: right-next/);
  assert.doesNotMatch(result.yaml, /left-next/);
});

test("malformed paths do not rotate a valid prefix", async () => {
  const result = await rotate(
    "values: {key: {fn::rotate::demo: {inputs: {}, state: {token: current}}}}\n",
    { loadRotator: async () => rotator() },
    { paths: ["key}typo"] },
  );
  assert.deepEqual(result.rotators, []);
  assert.equal(result.yaml, null);
});

test("rejects invalid rotator inputs and state without invoking callbacks", async () => {
  const result = await rotate(
    `values:
  badInput: {fn::rotate::demo: {inputs: {region: []}}}
  badState: {fn::rotate::demo: {inputs: {region: eu}, state: {token: []}}}
`,
    {
      loadRotator: async () =>
        rotator({
          inputs: { type: "object", properties: { region: { type: "string" } } },
          open: async () => assert.fail("opened invalid inputs or state"),
          rotate: async () => assert.fail("rotated invalid inputs or state"),
        }),
    },
  );
  assert.equal(result.yaml, null);
  assert.match(summaries(result), /string/);
  for (const [index, path] of ["badInput", "badState"].entries()) {
    assert.equal(result.rotators[index].path, path);
    assert.ok(result.rotators[index].error);
  }
});

test("opens without evaluating rotate-only inputs and resolves them during rotation", async () => {
  const yaml = `values:
  key:
    fn::rotate::demo:
      inputs:
        permission: {fn::open::permission: {}}
      state: {token: current}
`;
  let permissionCalls = 0;
  const overrides = {
    loadProvider: async () => ({
      inputs: true,
      outputs: true,
      open: async () => {
        permissionCalls++;
        return '{"value": "granted"}';
      },
    }),
    loadRotator: async () =>
      rotator({
        inputs: {
          type: "object",
          properties: { permission: { type: "string" } },
          rotateOnly: ["permission"],
        },
        rotate: async (inputs) =>
          JSON.stringify({ value: { token: JSON.parse(inputs).permission } }),
      }),
  };
  const opened = await open(yaml, overrides);
  assert.deepEqual(opened.diagnostics, []);
  assert.equal(opened.properties.key.value, "current");
  assert.equal(permissionCalls, 0);
  const rotated = await rotate(yaml, overrides);
  assert.deepEqual(rotated.diagnostics, []);
  assert.equal(permissionCalls, 1);
  assert.equal(JSON.parse(rotated.environment).properties.key.value, "granted");
});

test("rotation without rotators returns normal evaluation and no YAML update", async () => {
  const yaml = "values: {regular: 42}\n";
  const { environment } = await open(yaml);
  assert.deepEqual(await rotate(yaml), {
    environment,
    diagnostics: [],
    rotators: [],
    yaml: null,
  });
});

test("rotators are told which definition holds them", async () => {
  const calls = [];
  const context = { user: { id: 7 } };
  const overrides = {
    loadEnvironment: environments({
      "p/base": "values: {imported: {fn::rotate::demo: {inputs: {}, state: {token: a}}}}\n",
    }),
    loadRotator: async () =>
      rotator({
        open: async (_inputs, _state, context) => {
          calls.push(["open", context]);
          return '{"value": "a"}';
        },
        rotate: async (_inputs, _state, context) => {
          calls.push(["rotate", context]);
          return '{"value": {"token": {"value": "b", "secret": true}}}';
        },
      }),
  };
  const yaml = "imports: [p/base]\nvalues: {own: {fn::rotate::demo: {inputs: {}}}}\n";
  assert.deepEqual((await rotate(yaml, overrides, { context })).diagnostics, []);
  // All of the caller's context, as Pulumi ESC gives it, and not only the names.
  const within = (currentEnvironment) => ({
    rootEnvironment: "p/root",
    currentEnvironment,
    values: {
      ...context,
      rootEnvironment: { name: "p/root" },
      currentEnvironment: { name: currentEnvironment },
    },
  });
  assert.deepEqual(calls, [
    ["open", within("p/base")],
    ["rotate", within("p/root")],
    ["open", within("p/root")],
  ]);
});

test("reads deep rotator output and refuses output that is not an ESC value", async () => {
  const yaml = "values: {key: {fn::rotate::demo: {inputs: {}, state: {token: a}}}}\n";
  const levels = 300;
  const answer = (output) => ({
    loadRotator: async () => rotator({ outputs: true, open: async () => output }),
  });
  const deep = await open(
    yaml,
    answer(`${'{"value":{"a":'.repeat(levels)}{"value":1}${"}}".repeat(levels)}`),
  );
  assert.deepEqual(deep.diagnostics, []);
  for (const output of ["nope", "{}", "[]"])
    assert.match(summaries(await open(yaml, answer(output))), /invalid output of rotator "demo"/);
  assert.deepEqual((await open(yaml, answer('{"value": null}'))).diagnostics, []);
});

// An output has two levels of JSON for each of its own.
test("deeply nested provider values arrive whole", async () => {
  const inputLevels = 500;
  const outputLevels = 500;
  let output = { value: 1 };
  for (let level = 0; level < outputLevels; level++) output = { value: { a: output } };
  const depth = (value) => {
    let found = 0;
    for (let at = value; at?.value?.a; at = at.value.a) found++;
    return found;
  };
  let received;
  const nested = `${"{a: ".repeat(inputLevels)}1${"}".repeat(inputLevels)}`;
  const { environment, diagnostics } = await evaluator.open(
    { name: "p/r", yaml: `values:\n  o: {fn::open::deep: {d: ${nested}}}\n`, context: {} },
    {
      ...host(),
      loadProvider: async () => ({
        inputs: true,
        outputs: true,
        open: async (inputs) => {
          received = JSON.parse(inputs);
          return JSON.stringify(output);
        },
      }),
    },
  );
  assert.deepEqual(diagnostics, []);
  assert.equal(depth(received.d), inputLevels);
  assert.equal(depth(JSON.parse(environment).properties.o), outputLevels);
});

test("output that is not an ESC value in JSON is a diagnostic", async () => {
  const result = await open("values:\n  o: {fn::open::demo: {}}\n", {
    loadProvider: async () => ({ inputs: true, outputs: true, open: async () => "nope" }),
  });
  assert.match(summaries(result), /invalid output of provider "demo"/);
});

test("invalid YAML is a diagnostic in every operation", async () => {
  const yaml = "values: [\n";
  const opened = await open(yaml);
  assert.equal(opened.environment, null);
  assert.equal(opened.diagnostics[0].severity, "error");
  const sealed = await evaluator.encryptSecrets("p/root", yaml, secrets);
  assert.equal(sealed.yaml, null);
  assert.notDeepEqual(sealed.diagnostics, []);
});

test("check evaluates what it can of a definition with errors", async () => {
  for (const [bad, unknown] of [
    ["${ok.}", true],
    ['"${ok.}"', true],
    ["${ok[}", true],
    ["{fn::join: [',']}", true],
    ["{fn::join: 1}", true],
    ["{fn::open: {inputs: {}}}", true],
    // Pulumi ESC gives these a value all the same.
    ["${ok", undefined],
    ["{fn::nope: 1}", undefined],
    ["{fn::toJSON: 1, y: 2}", undefined],
    ["{fn::secret: {a: 1}}", undefined],
  ]) {
    const yaml = `imports: [p/base]\nvalues:\n  ok: {a: 1}\n  bad: ${bad}\n  uses: \${bad}\n  fine: \${ok.a}-\${region}\n`;
    const loadEnvironment = environments({ "p/base": "values: {region: eu}\n" });
    const checked = await evaluator.check(request(yaml, { showSecrets: false }), host({ loadEnvironment }));
    assert(checked.diagnostics.some(({ severity }) => severity === "error"), bad);
    const { properties } = JSON.parse(checked.environment);
    assert.equal(properties.fine.value, "1-eu", bad);
    assert.equal(properties.bad.unknown, unknown, bad);
    assert.equal(properties.uses.unknown, unknown, bad);
  }
  for (const imports of ["x", "[[1]]"]) {
    const yaml = `imports: ${imports}\nvalues: {a: 1, b: "\${a}"}\n`;
    const checked = await evaluator.check(request(yaml, { showSecrets: false }), host());
    assert.notDeepEqual(checked.diagnostics, []);
    assert.equal(JSON.parse(checked.environment).properties.b.value, 1);
  }
});

test("what a check does not know of the context is unknown, in imports as well", async () => {
  const context = { pulumi: { openDuration: "", user: { login: "ada" } }, "a b": [1, { c: 2 }] };
  const yaml = [
    "imports: [p/base]",
    "values:",
    "  duration: ${context.pulumi.openDuration}",
    '  text: "for ${context.pulumi.openDuration}"',
    '  json: {fn::toJSON: "${context.pulumi}"}',
    '  odd: ${context["a b"][1].c}',
    '  beside: ${context["a b"][0]}',
    "  login: ${context.pulumi.user.login}",
    "",
  ].join("\n");
  const loadEnvironment = environments({ "p/base": 'values: {base: "${context.pulumi.openDuration}"}\n' });
  const check = (unknownContext) =>
    evaluator.check(request(yaml, { context, unknownContext, showSecrets: false }), host({ loadEnvironment }));
  const { environment, diagnostics } = await check(["pulumi.openDuration", '["a b"][1].c']);
  assert.deepEqual(diagnostics, []);
  const { properties, schema, executionContext } = JSON.parse(environment);
  const found = Object.entries(properties).map(([key, { value, unknown }]) => [key, value, unknown]);
  // What Pulumi Cloud returns for the first three.
  assert.deepEqual(Object.fromEntries(found.map(([key, ...rest]) => [key, rest])), {
    duration: ["", true],
    text: ["[unknown]", true],
    json: [null, true],
    base: ["", true],
    odd: [2, true],
    beside: [1, undefined],
    login: ["ada", undefined],
  });
  assert.deepEqual(schema.properties.duration, { type: "string", const: "" });
  const { openDuration, user } = executionContext.properties.pulumi.value;
  assert.deepEqual([openDuration.value, openDuration.unknown], ["", true]);
  assert.equal(user.value.login.unknown, undefined);
  assert.doesNotMatch((await check(undefined)).environment, /"unknown":true/);

  for (const path of ["pulumi.nope", "pulumi.", "pulumi.openDuration.x", '["a b"][2]', "nope"]) {
    const result = await check([path]);
    assert.match(summaries(result), /nothing in the context at/, path);
    assert.doesNotMatch(result.environment, /"unknown":true/);
  }
  for (const unknownContext of ["pulumi", null, [1]]) await assert.rejects(check(unknownContext), TypeError);
});

// The text at an exact range, as an editor would find it.
const textAt = (text, { start, end }) => {
  const lines = text.split(/(?<=\r\n|\n|\r(?!\n))/);
  const offset = ({ line, character }) => lines.slice(0, line).join("").length + character;
  return text.slice(offset(start), offset(end));
};
const located = async (yaml, overrides, options) => {
  const result = await evaluator.check(
    request(yaml, { showSecrets: false, positions: true, ...options }),
    host(overrides),
  );
  const positions = result.positions && JSON.parse(result.positions);
  const at = (path) => positions.find((position) => position.path === path);
  return { ...result, positions, at };
};

test("references and their errors are where they are written, in every style", async () => {
  const head = "values:\n  ok: {a: 1}\n";
  for (const [style, value, segments] of [
    ["plain", "pre ${ok.a} ${ok.nope}"],
    ["double", '"pre ${ok.a} ${ok.nope}"'],
    ["single", "'it''s ${ok.a} ${ok.nope}'"],
    ["literal", "|\n    one\n    ${ok.a} ${ok.nope}"],
    ["literal, indented", "|2-\n      one\n\n      ${ok.a}\n    ${ok.nope}\n"],
    ["folded block", ">-\n    one\n\n    ${ok.a}\n    ${ok.nope}\n\n"],
    ["folded plain", "pre\n    ${ok.a}\n\n    ${ok.nope} end"],
    ["folded double", '"pre \n\n    ${ok.a}\n    ${ok.nope}"'],
    ["wide", "😀中é ${ok.a} ${ok.nope}"],
    ["wide, quoted", '"😀中é ${ok.a} ${ok.nope}"'],
    ["tagged", '!!str "${ok.a} ${ok.nope}"'],
    ["escaped", '"\\u00e9\\t${o\\x6b.a} \\\n    ${ok.no\\\n    pe}"', ["o\\x6b", ".a", "ok", ".no\\\n    pe"]],
    ["brackets", '"${ok[\\"a\\"]} ${ok[\\"nope\\"]}"', ["ok", '[\\"a\\"]', "ok", '[\\"nope\\"]']],
  ]) {
    for (const newline of ["\n", "\r\n"]) {
      const yaml = `${head}  x: ${value}\n  z: 1\n`.replaceAll("\n", newline);
      const expected = (segments ?? ["ok", ".a", "ok", ".nope"]).map((text) => text.replaceAll("\n", newline));
      const { at, diagnostics } = await located(yaml);
      const found = at("values.x").references.flat();
      assert.deepEqual(found.map(({ range }) => textAt(yaml, range)), expected, style);
      assert.deepEqual(
        found.map(({ target }) => target && textAt(yaml, target.range)),
        ["{a: 1}", "1", "{a: 1}", undefined],
        style,
      );
      assert.equal(diagnostics.length, 1);
      assert.match(diagnostics[0].summary, /unknown property "nope"/);
      assert.deepEqual(diagnostics[0].exact, { environment: "p/root", range: found[3].range }, style);
      assert.equal(textAt(yaml, at("values.x").key), "x");
      assert.equal(textAt(yaml, at("values.x").range), value.trimEnd().replaceAll("\n", newline), style);
    }
  }
  // Counted by hand, as the helper above could be wrong in the same way.
  const { at } = await located(`${head}  x: "😀 \${ok.a}"`);
  assert.deepEqual(at("values.x").references[0][1].range, {
    start: { line: 2, character: 13 },
    end: { line: 2, character: 15 },
  });
});

test("positions cover everything in a definition, and targets in imports", async () => {
  const base = 'values:\n  "é中": 1\n  app: {"name": "x"}\n';
  const yaml = [
    "imports:",
    "  - p/base",
    "  - p/other: {merge: false}",
    "values:",
    "  a: ['', {b: }]",
    '  "q k": {fn::join: [",", ["${app.name}", "${imports[\\"p/other\\"].v}", "${context.me}", "${a[0]}"]]}',
    "  e: '${app.}'",
    "",
  ].join("\n");
  const { positions, at, diagnostics } = await located(
    yaml,
    { loadEnvironment: environments({ "p/base": base, "p/other": "values: {v: one}\n" }) },
    { context: { me: "ada" } },
  );
  const shown = positions.map(({ path, key, range }) => [path, key && textAt(yaml, key), textAt(yaml, range)]);
  assert.deepEqual(shown.slice(0, 5), [
    ["imports", "imports", "- p/base\n  - p/other: {merge: false}"],
    ["imports[0]", undefined, "p/base"],
    ["imports[1]", undefined, "p/other: {merge: false}"],
    ['imports[1]["p/other"]', "p/other", "{merge: false}"],
    ['imports[1]["p/other"].merge', "merge", "false"],
  ]);
  assert.deepEqual(shown.slice(6, 10), [
    ["values.a", "a", "['', {b: }]"],
    ["values.a[0]", undefined, "''"],
    ["values.a[1]", undefined, "{b: }"],
    ["values.a[1].b", "b", ""],
  ]);
  const list = 'values["q k"]["fn::join"][1]';
  assert.equal(textAt(yaml, at('values["q k"]["fn::join"]').key), "fn::join");
  const targets = (path) =>
    at(path).references[0].map(({ target }) =>
      target && [target.environment, textAt({ "p/base": base, "p/other": "values: {v: one}\n", "p/root": yaml }[target.environment], target.range)],
    );
  assert.deepEqual(targets(`${list}[0]`), [["p/base", '{"name": "x"}'], ["p/base", '"x"']]);
  assert.deepEqual(targets(`${list}[1]`).at(-1), ["p/other", "one"]);
  assert.deepEqual(targets(`${list}[2]`), [undefined, undefined]);
  assert.deepEqual(targets(`${list}[3]`), [["p/root", "['', {b: }]"], ["p/root", "''"]]);
  // What is before an empty segment still has its target, and the empty one its place.
  const [app, empty] = at("values.e").references[0];
  assert.equal(app.target.environment, "p/base");
  assert.deepEqual([empty.key, textAt(yaml, empty.range), empty.target], ["", ".", undefined]);
  assert(diagnostics.length > 0 && diagnostics.every(({ exact }) => textAt(yaml, exact.range) === "."));
});

test("an error in YAML has its exact place, in an import as well", async () => {
  for (const [yaml, text] of [
    ["values:\n  a: 1\n  b: [1\n  c: 2\n", ":"],
    ['values:\n  a: "x\n  b: 2\n', '"x'],
    ["values:\n\ta: 1\n", "\t"],
    ["values:\n  a: 1\n  hal\nz: 1\n", "hal"],
    ["values:\n  a: [1, 2\n", "[1"],
    ['values: {é: "\\q"}\n', '\\q"'],
    ["values: {a: *x}\n", "*x"],
    ["values: {a: &x 1, b: *x}\n", "*x"],
    ["values: {a: !!int x}\n", "!!int x"],
    ["values: {a: '\u0001'}\n", "\u0001'"],
  ]) {
    const { diagnostics, environment } = await located(yaml);
    assert.equal(environment, null);
    assert.equal(textAt(yaml, diagnostics[0].exact.range), text, yaml);
    assert.equal(diagnostics[0].exact.environment, "p/root");
    const { diagnostics: imported } = await located("imports: [p/bad]\n", {
      loadEnvironment: environments({ "p/bad": yaml }),
    });
    assert.deepEqual(imported[0].exact, { ...diagnostics[0].exact, environment: "p/bad" }, yaml);
  }
  assert.equal((await located("values: [\n")).positions, null);
});

test("positions change nothing else, and are left out unless asked for", async () => {
  const yaml = 'imports: [p/no]\nvalues:\n  a: "${b.x}"\n  b: {x: [1, ${nope}]}\n  c: {fn::nope: 1}\n';
  const plain = await evaluator.check(request(yaml, { showSecrets: false }), host());
  const { diagnostics, environment } = await located(yaml);
  assert(!("positions" in plain) && plain.diagnostics.every((diagnostic) => !("exact" in diagnostic)));
  assert.equal(environment, plain.environment);
  assert.deepEqual(diagnostics.map(({ exact, ...rest }) => rest), plain.diagnostics);
  assert(diagnostics.every(({ exact }) => exact));
  assert(!("positions" in (await evaluator.open(request(yaml, { positions: true }), host()))));
  await assert.rejects(located(yaml, {}, { positions: "yes" }), TypeError);
  const limited = createEvaluator(await WebAssembly.compile(wasm), { maxOutput: 400 });
  const refused = await limited.check(request("values: {a: 1, b: 2, c: 3, d: 4, e: 5}\n", { showSecrets: false, positions: true }), host());
  assert.equal(refused.positions, null);
  assert.match(summaries(refused), /positions exceed the size limit/);
});

test("long lines that are not ASCII take no time that grows with their square", async () => {
  // Each took more than ten seconds when every place was counted from the start of its line.
  for (const yaml of [
    `values: {b: 1, a: ["${"中".repeat(80_000)}"${', "${b}"'.repeat(4_000)}]}\n`,
    `values:\n  b: 1\n  a: é ${"${b} 中 ".repeat(20_000)}\n  z: 1\n`,
  ]) {
    const start = performance.now();
    const { diagnostics } = await open(yaml);
    assert.deepEqual(diagnostics, []);
    assert(performance.now() - start < 5_000);
  }
});

test("the built-in functions are those that an evaluation knows", async () => {
  const functions = await evaluator.functions();
  const names = functions.map(({ name }) => name);
  assert.deepEqual(names, names.toSorted((a, b) => (a < b ? -1 : 1)));
  assert(names.includes("fn::join") && names.includes("fn::open") && names.includes("fn::validate"));
  for (const { name, argSchema, description } of functions) {
    assert.match(description, /^[A-Z].*\.$/);
    const argument = {
      "fn::concat": "[[1]]",
      "fn::join": "[',', [a]]",
      "fn::split": "[',', a]",
      "fn::open": "{provider: demo, inputs: {}}",
      "fn::rotate": "{provider: demo, inputs: {}, state: {}}",
      "fn::validate": "{schema: true, value: 1}",
    }[name];
    const { environment, diagnostics } = await evaluator.check(
      request(`values: {a: {${name}: ${argument ?? "a"}}}\n`, { showSecrets: false }),
      host({
        loadProvider: async () => ({ inputs: true, outputs: true, open: async () => "" }),
        loadRotator: async () => rotator({ inputs: true, state: true }),
      }),
    );
    assert.doesNotMatch(summaries({ diagnostics }), /reserved prefix|illegal call/);
    const call = JSON.parse(environment).exprs.a.builtin;
    assert.equal(call.name, name);
    if (name !== "fn::rotate") assert.deepEqual(call.argSchema, argSchema, name);
  }
});

test("check keeps what is before an empty path segment", async () => {
  const checked = await evaluator.check(
    request("values:\n  ok: {a: {b: 1}}\n  bad: ${ok.a.}\n  z: 1\n", { showSecrets: false }),
    host(),
  );
  assert.match(summaries(checked), /unknown property ""/);
  const { symbol } = JSON.parse(checked.environment).exprs.bad;
  assert.deepEqual(
    symbol.map(({ key, range }) => [key, range.begin.column]),
    [["ok", 10], ["a", 12], ["", 14]],
  );
});

test("open and rotate call nothing for a definition with errors of its own", async () => {
  const called = [];
  const use = (name) => async () => {
    called.push(name);
    return '{"value":{}}';
  };
  const overrides = {
    authorizeImport: use("authorizeImport"),
    loadProvider: async () => ({ inputs: true, outputs: true, open: use("open") }),
    loadRotator: async () => ({
      inputs: true,
      state: true,
      outputs: true,
      open: use("rotator open"),
      rotate: use("rotate"),
    }),
    loadEnvironment: use("loadEnvironment"),
    decrypt: use("decrypt"),
  };
  const yaml =
    "imports: [p/base]\nvalues:\n  login: {fn::open::demo: {}}\n  key: {fn::rotate::demo: {inputs: {}, state: {a: 1}}}\n  bad: ${login.}\n";
  for (const operation of ["open", "rotate"]) {
    const result = await evaluator[operation](request(yaml), host(overrides));
    assert.equal(result.environment, null);
    assert.equal(result.diagnostics[0].severity, "error");
  }
  assert.deepEqual(called, []);
});

test("an empty definition opens to an empty environment", async () => {
  assert.deepEqual(await open(""), { properties: undefined, diagnostics: [], environment: "{}" });
});

test("interleaved evaluations keep their own hosts", async () => {
  const names = Array.from({ length: 50 }, (_, i) => `v${i}`);
  const results = await Promise.all(
    names.map((name, i) =>
      open("imports: [p/base]\n", {
        loadEnvironment: async () => {
          await new Promise((done) => setTimeout(done, (i * 7) % 20));
          return { name: "p/base", yaml: `values: {who: ${name}}\n` };
        },
      }),
    ),
  );
  assert.deepEqual(
    results.map(({ properties }) => properties.who.value),
    names,
  );
});

// The memories of the instances made while `work` runs.
async function instancesOf(work) {
  const { Instance } = WebAssembly;
  const memories = [];
  WebAssembly.Instance = class extends Instance {
    constructor(...options) {
      super(...options);
      memories.push(this.exports.memory);
    }
  };
  try {
    await work(createEvaluator(await WebAssembly.compile(wasm)), memories);
  } finally {
    WebAssembly.Instance = Instance;
  }
}

test("an instance is used again whatever came of the last operation", () =>
  instancesOf(async (own, memories) => {
    const encrypted = await own.encryptSecrets("p/root", "values: {a: {fn::secret: hunter2}}\n", secrets);
    const read = () => own.open(request(encrypted.yaml), host());
    const first = await read();
    assert.match(first.environment, /hunter2/);
    const offline = { ...secrets, encrypt: () => Promise.reject(new Error("offline")) };
    const keys = Array.from({ length: 1_000 }, (_, i) => `  k${i}: v${i}\n`).join("");
    const others = [
      // A failure of the host ends an operation normally, unlike a crash.
      () => assert.rejects(own.encryptSecrets("p/root", "values: {a: {fn::secret: x}}\n", offline), /offline/),
      () => own.open(request("values: ["), host()),
      () => own.open(request('values: {a: "${b}", b: "${a}"}\n'), host()),
      () => own.open(request("imports: [p/none]\nvalues: {}\n"), host()),
      () => own.open(request(`values:\n${keys}`), host()),
    ];
    for (const other of others) {
      await other();
      assert.deepEqual(await read(), first);
    }
    assert.equal(memories.length, 1);
  }));

test("operations that overlap, crash or take much memory do not share an instance", () =>
  instancesOf(async (own, memories) => {
    const small = () => own.open(request("values: {a: ok}\n"), host());
    // The host evaluates another environment while the module waits for it.
    const outer = await own.open(
      request('imports: [p/base]\nvalues: {b: "${a}"}\n'),
      host({
        loadEnvironment: async (name) => {
          assert.equal(JSON.parse((await small()).environment).properties.a.value, "ok");
          return { name, yaml: "values: {a: outer}\n" };
        },
      }),
    );
    assert.equal(JSON.parse(outer.environment).properties.b.value, "outer");
    assert.equal(memories.length, 2);

    const huge = `{"value":[${'{"value":1},'.repeat(3_000_000)}{"value":1}]}`;
    const crash = own.open(
      request("values: {a: {fn::open::huge: {}}}\n"),
      host({ loadProvider: async () => ({ inputs: true, outputs: true, open: async () => huge }) }),
    );
    // Both instances are kept. The crash costs one of them.
    await assert.rejects(crash, EvaluatorCrash);
    await small();
    assert.equal(memories.length, 2);
    await Promise.all([small(), small()]);
    assert.equal(memories.length, 3);

    const keys = Array.from({ length: 50_000 }, (_, i) => `  k${i}: v\n`).join("");
    await own.open(request(`values:\n${keys}`), host());
    assert(memories.some((memory) => memory.buffer.byteLength > 32 * 2 ** 20));
    await Promise.all([small(), small()]);
    assert.equal(memories.length, 4);
  }));

test("instances are kept for as many operations as overlap, up to a limit", () =>
  instancesOf(async (own, memories) => {
    const many = (count, yaml) =>
      Promise.all(Array.from({ length: count }, () => own.open(request(yaml), host())));
    for (let i = 0; i < 3; i++) await many(40, "values: {a: ok}\n");
    assert.equal(memories.length, 40);
    // Each of these takes more than 8 MiB, so 256 MiB are not enough for all of them.
    const keys = Array.from({ length: 10_000 }, (_, i) => `  k${i}: v\n`).join("");
    await many(40, `values:\n${keys}`);
    assert.equal(memories.length, 40);
    assert(memories.every((memory) => memory.buffer.byteLength > 8 * 2 ** 20));
    await many(40, "values: {a: ok}\n");
    assert(memories.length > 40);
  }));

test("large instances make room for small ones", () =>
  instancesOf(async (own, memories) => {
    const keys = Array.from({ length: 30_000 }, (_, i) => `  k${i}: v\n`).join("");
    const open = (count, yaml) => Array.from({ length: count }, () => own.open(request(yaml), host()));
    // The small ones are done first, and the large ones take more than is kept in all.
    await Promise.all([...open(20, "values: {a: ok}\n"), ...open(14, `values:\n${keys}`)]);
    const sizes = memories.map((memory) => memory.buffer.byteLength);
    assert(sizes.reduce((sum, size) => sum + size) > 256 * 2 ** 20);
    await Promise.all(open(20, "values: {a: ok}\n"));
    assert.equal(memories.length, 34);
  }));

test("an environment written in pieces is complete", async () => {
  // Characters of two to four bytes, at every offset from the end of a piece.
  const keys = Array.from({ length: 2_000 }, (_, i) => `  k${i}: "${"x".repeat(i % 7)}é世😀"\n`);
  const { environment, diagnostics } = await evaluator.open(request(`values:\n${keys.join("")}`), host());
  assert.deepEqual(diagnostics, []);
  assert(Buffer.byteLength(environment) > 4 * 65_536);
  assert(!environment.includes("\ufffd"));
  const { properties } = JSON.parse(environment);
  for (let i = 0; i < 2_000; i++) assert.equal(properties[`k${i}`].value, `${"x".repeat(i % 7)}é世😀`);
  // What is refused for its length returns nothing of what was written before.
  const limited = createEvaluator(await WebAssembly.compile(wasm), { maxOutput: 200_000 });
  const refused = await limited.open(request(`values:\n${keys.join("")}`), host());
  assert.equal(refused.environment, null);
  assert.match(summaries(refused), /exceeds its size limit/);
});

test("a request that is no JSON is the caller's error, not a crash", async () => {
  const context = {};
  context.itself = context;
  await assert.rejects(evaluator.open(request("values: {a: 1}\n", { context }), host()), TypeError);
});

// Each value holds the previous one twice.
const doubling = (first, next, count) =>
  `values:\n  v0: ${first}\n${Array.from({ length: count }, (_, i) => `  v${i + 1}: ${next(`\${v${i}}`)}\n`).join("")}`;

test("nested fn::toJSON past the budget is a diagnostic", async () => {
  const yaml = doubling("xxxxxxxx", (v) => `{fn::toJSON: ["${v}", "${v}"]}`, 12);
  assert.match(summaries(await open(yaml)), /exceeds its size limit/);
});
for (const [name, yaml] of [
  ["doubling strings", doubling("xxxxxxxx", (v) => `"${v}${v}"`, 40)],
  ["doubling arrays", doubling("[x]", (v) => `["${v}", "${v}"]`, 60)],
  ["deep nesting", `values:\n  a: ${"[".repeat(9_000)}1${"]".repeat(9_000)}\n`],
])
  test(`${name}: ends the evaluation, not the process`, { timeout: 60_000 }, async () => {
    const outcome = await open(yaml).catch((error) => error);
    if (outcome instanceof Error) assert(outcome instanceof EvaluatorCrash, String(outcome));
    assert.equal((await open("values: {a: ok}\n")).properties.a.value, "ok");
  });

test("encryption refuses a secret that it would leave in plaintext", async () => {
  for (const secret of ["{fn::secret: 12345}", "{fn::secret: [hunter2]}", "{fn::secret: hunter2, x: 1}"]) {
    const refused = await evaluator.encryptSecrets("p/base", `values:\n  b: ${secret}\n`, secrets);
    assert.equal(refused.yaml, null);
    assert.match(summaries(refused), /cannot encrypt/);
    assert.equal(refused.diagnostics[0].range.begin.line, 2);
  }
});

test("only bytes are stored as a ciphertext, and a host's error is the cause", async () => {
  const yaml = "values: {a: {fn::secret: hunter2}}\n";
  const plaintext = encoder.encode("hunter2");
  for (const answer of [plaintext.buffer, "hunter2", undefined, null])
    await assert.rejects(
      evaluator.encryptSecrets("p/base", yaml, { ...secrets, encrypt: async () => answer }),
      /encrypt must return a Uint8Array/,
    );
  const offline = new Error("the key service is offline");
  const refused = evaluator.encryptSecrets("p/base", yaml, {
    ...secrets,
    encrypt: () => Promise.reject(offline),
  });
  await assert.rejects(refused, (error) => error.cause === offline);
});

test("a byte order mark survives in a definition and in a secret", async () => {
  const plain = '\ufeffvalues:\n  a: {fn::secret: "\ufeffhunter2"}\n';
  let received;
  const sealed = await evaluator.encryptSecrets("p/root", plain, {
    ...secrets,
    encrypt: async (_environment, plaintext) => (received = plaintext),
  });
  assert.deepEqual(received, encoder.encode("\ufeffhunter2"));
  assert.ok(sealed.yaml.startsWith("\ufeffvalues"));
  const opened = await open(sealed.yaml, { decrypt: async (_environment, ciphertext) => ciphertext });
  assert.equal(opened.properties.a.value, "\ufeffhunter2");
});

test("requests of the wrong types reject before the host is called", async () => {
  const untouched = new Proxy({}, { get: (_, name) => assert.fail(`called ${String(name)}`) });
  const yaml = "values: {key: {fn::rotate::demo: {inputs: {}}}}\n";
  for (const paths of ["key", null, {}, [1]])
    await assert.rejects(evaluator.rotate(request(yaml, { paths }), untouched), TypeError);
  for (const rotateOnFailedImport of ["false", null, 1])
    await assert.rejects(evaluator.rotate(request(yaml, { rotateOnFailedImport }), untouched), TypeError);
  await assert.rejects(evaluator.open(request(undefined), untouched), TypeError);
  await assert.rejects(evaluator.encryptSecrets("p/root", undefined, untouched), TypeError);
});

test("a context that nests too deeply is refused instead of evaluating nothing", async () => {
  const nested = (levels) => {
    let context = "end";
    for (let level = 0; level < levels; level++) context = { a: context };
    return { context };
  };
  const { environment } = await open("values: {a: 1}\n", {}, nested(100));
  assert.equal(JSON.parse(environment).properties.a.value, 1);
  await assert.rejects(open("values: {a: 1}\n", {}, nested(400)), /context may nest too deeply/);
});

test("an import is refused by false as well, and authorized again under another name", async () => {
  const refused = await open("imports: [p/base]\n", {
    authorizeImport: async () => false,
    loadEnvironment: () => assert.fail("loaded a refused import"),
  });
  assert.match(summaries(refused), /p\/root may not import p\/base/);
  const asked = [];
  const twice = await open("imports: [p/base, p/base@2, p/base]\n", {
    authorizeImport: async (_importer, imported) => {
      asked.push(imported);
      return null;
    },
    loadEnvironment: async () => ({ name: "p/base", yaml: "values: {a: 1}\n" }),
  });
  assert.deepEqual(twice.diagnostics, []);
  assert.deepEqual(asked, ["p/base", "p/base@2", "p/base"]);
});

test("provider output that is no ESC value at any level is refused", async () => {
  const provide = (output, count = () => {}) => ({
    loadProvider: async () => {
      count();
      return { inputs: true, outputs: true, open: async () => output };
    },
  });
  const yaml = "values:\n  o: {fn::open::demo: {}}\n  p: {fn::open::demo: {}}\n";
  for (const output of [
    "{}",
    "[]",
    "null",
    '{"value":{"a":1}}',
    '{"value":[{}]}',
    // Taken as false, this would reveal the secret.
    '{"value":{"a":{"value":"hunter2","secret":"yes"}}}',
  ]) {
    const result = await open(yaml, provide(output));
    assert.match(summaries(result), /invalid output of provider "demo"/);
    assert.doesNotMatch(result.environment, /hunter2/);
  }
  const object = await open(yaml, provide({ value: 1 }));
  assert.match(summaries(object), /open must return JSON text/);

  let loads = 0;
  const secret = await open(
    yaml,
    provide('{"value":{"a":{"value":"x"}},"secret":true}', () => loads++),
  );
  assert.deepEqual(secret.diagnostics, []);
  assert.equal(secret.properties.o.value.a.secret, true);
  assert.equal(loads, 1);
});

test("paths that select nothing are reported, and unreadable ones rotate nothing", async () => {
  const yaml = "values: {key: {fn::rotate::demo: {inputs: {}, state: {token: current}}}}\n";
  const overrides = {
    loadRotator: async () => rotator({ rotate: () => assert.fail("rotated") }),
  };
  const missing = await rotate(yaml, overrides, { paths: ["kye"] });
  assert.match(summaries(missing), /no rotator at "kye"/);
  assert.deepEqual(missing.rotators, []);
  const unreadable = await rotate(yaml, overrides, { paths: ["key", "key}typo"] });
  assert.match(summaries(unreadable), /invalid rotation path "key\}typo"/);
  assert.equal(unreadable.rotators[0].path, "key");
  assert.ok(unreadable.rotators[0].error);
  assert.equal(unreadable.yaml, null);
});

test("nothing is rotated when an import is refused, missing or does not parse", async () => {
  const key = "a: {fn::rotate::demo: {inputs: {}, state: {token: current}}}";
  const loadRotator = async () => rotator({ rotate: () => assert.fail("rotated") });
  const failures = [
    { authorizeImport: () => Promise.reject(new Error("refused")) },
    { authorizeImport: async () => false },
    { loadEnvironment: () => Promise.reject(new Error("offline")) },
    { loadEnvironment: environments({ "p/base": "values: [\n" }) },
  ];
  for (const yaml of [
    `imports: [p/base]\nvalues: {${key}}\n`,
    `values: {${key}, b: "\${environments.p.base.v}"}\n`,
  ]) {
    for (const failure of failures) {
      const result = await rotate(yaml, { loadRotator, ...failure });
      assert.equal(result.diagnostics.length, 1);
      assert.equal(result.diagnostics[0].severity, "error");
      assert.match(result.rotators[0].error, /import could not be evaluated/);
      assert.equal(result.yaml, null);
      assert.equal(JSON.parse(result.environment).properties.a.value, "current");
    }
  }
});

test("a host can ask to rotate although an import failed", async () => {
  const definition = "imports: [p/base]\nvalues: {a: {fn::rotate::demo: {inputs: {}}}}\n";
  const overrides = { loadRotator: async () => rotator() };
  const rotated = await rotate(definition, overrides, { rotateOnFailedImport: true });
  assert.match(summaries(rotated), /not found/);
  assert.deepEqual(rotated.rotators, [{ path: "a", name: "demo" }]);
  assert.match(rotated.yaml, /"?fn::secret"?: first/);
  const kept = await rotate(definition, overrides, { rotateOnFailedImport: false });
  assert.equal(kept.yaml, null);
});

test("a rotation authorizes and loads an environment it refers to once", async () => {
  const asked = [];
  const result = await rotate(
    'values: {a: {fn::rotate::demo: {inputs: {}}}, b: "${environments.p.base.v}"}\n',
    {
      loadRotator: async () => rotator(),
      authorizeImport: async (...args) => void asked.push(args),
      loadEnvironment: async (name) => {
        asked.push(name);
        return { name, yaml: "values: {v: x}\n" };
      },
    },
  );
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(asked, [["p/root", "p/base", true], "p/base"]);
  assert.equal(JSON.parse(result.environment).properties.b.value, "x");
  assert.deepEqual(result.rotators, [{ path: "a", name: "demo" }]);
});

test("rotators are told their own path, as rotations list it", async () => {
  const calls = [];
  const result = await rotate(
    `imports: [p/base]\nvalues:\n  list:\n    - "has.dot": {fn::rotate::demo: {inputs: {}}}\n`,
    {
      loadEnvironment: environments({
        "p/base": "values: {theirs: {fn::rotate::demo: {inputs: {}, state: {token: a}}}}\n",
      }),
      loadRotator: async () => ({
        ...rotator(),
        open: async (_inputs, state, { currentEnvironment }, path) => {
          calls.push(["open", currentEnvironment, path]);
          return state;
        },
        rotate: async (inputs, state, { currentEnvironment }, path) => {
          calls.push(["rotate", currentEnvironment, path]);
          return rotator().rotate(inputs, state);
        },
        outputs: true,
      }),
    },
  );
  const path = 'list[0]["has.dot"]';
  assert.deepEqual(result.rotators, [{ path, name: "demo" }]);
  assert.deepEqual(calls, [
    ["open", "p/base", "theirs"],
    ["rotate", "p/root", path],
    ["open", "p/root", path],
  ]);
});

// A definition's last line has no byte offsets when no line break ends it.
test("rotators on the last line keep their order and their own errors", async () => {
  const { rotators, yaml } = await rotate(
    "values: {z: {fn::rotate::first: {inputs: {}}}, m: {fn::rotate::works: {inputs: {}}}, a: {fn::rotate::last: {inputs: {}}}}",
    {
      loadRotator: async (name) =>
        name === "works"
          ? rotator()
          : rotator({ rotate: () => Promise.reject(new Error(`refused by ${name}`)) }),
    },
  );
  assert.deepEqual(rotators, [
    { path: "z", name: "first", error: "refused by first" },
    { path: "m", name: "works" },
    { path: "a", name: "last", error: "refused by last" },
  ]);
  assert.match(yaml, /"?fn::secret"?: first/);
});

test("a state that could not be read back is a failed rotation and loses no other", async () => {
  const states = {
    unknown: '{"value":{"token":{"unknown":true}}}',
    text: '{"value":"x"}',
    works: '{"value":{"token":{"value":"stored","secret":true}}}',
  };
  const names = Object.keys(states);
  const result = await rotate(
    `values:\n${names.map((name) => `  ${name}: {fn::rotate::${name}: {inputs: {}}}\n`).join("")}`,
    { loadRotator: async (name) => rotator({ state: true, rotate: async () => states[name] }) },
  );
  for (const { name, error } of result.rotators)
    if (name === "works") assert.equal(error, undefined);
    else assert.match(error, /must be an object without unknown values/);
  assert.match(result.yaml, /"?fn::secret"?: stored/);
  const reopened = await open(result.yaml.replace(/^ {2}(unknown|text):.*\n/gm, ""), {
    loadRotator: async () => rotator(),
  });
  assert.deepEqual(reopened.diagnostics, []);
  assert.equal(reopened.properties.works.value, "stored");
});

test("a state that is secret as a whole is stored with secret members and opens again", async () => {
  const loadRotator = async () =>
    rotator({
      state: { type: "object" },
      outputs: true,
      open: async (_inputs, state) => state,
      rotate: async () =>
        '{"value":{"token":{"value":"hunter2"},"pair":{"value":{"id":{"value":7}}}},"secret":true}',
    });
  const rotated = await rotate("values: {key: {fn::rotate::demo: {inputs: {}}}}\n", { loadRotator });
  assert.deepEqual(rotated.diagnostics, []);
  assert.deepEqual(rotated.rotators, [{ path: "key", name: "demo" }]);
  const sealed = await evaluator.encryptSecrets("p/root", rotated.yaml, secrets);
  assert.deepEqual(sealed.diagnostics, []);
  assert.doesNotMatch(sealed.yaml, /hunter2|\b7\b/);
  const opened = await open(sealed.yaml, { loadRotator });
  assert.deepEqual(opened.diagnostics, []);
  const { token, pair } = opened.properties.key.value;
  assert.deepEqual([token.value, token.secret], ["hunter2", true]);
  assert.deepEqual([pair.value.id.value, pair.secret], [7, true]);
});

test("a host can set its own limits", async () => {
  const module = await WebAssembly.compile(wasm);
  const list = `values: {a: [${"1, ".repeat(2000)}1]}\n`;
  assert.deepEqual((await open(list)).diagnostics, []);
  for (const limits of [{ budget: 2 ** 17 }, { maxOutput: 2 ** 17 }]) {
    const small = createEvaluator(module, limits);
    assert.match(summaries(await small.open(request(list), host())), /exceeds its size limit/);
    assert.deepEqual((await small.open(request("values: {a: 1}\n"), host())).diagnostics, []);
  }
  for (const budget of [0, -1, 1.5, "1", null])
    assert.throws(() => createEvaluator(module, { budget }), TypeError);
});

test("a rotator's own state schema is exported as Pulumi ESC does", async () => {
  const { environment } = await open("values: {key: {fn::rotate::demo: {inputs: {}}}}\n", {
    loadRotator: async () => rotator(),
  });
  const { state } = JSON.parse(environment).exprs.key.builtin.argSchema.properties;
  assert.deepEqual(state, { oneOf: [rotator().state, { type: "null" }] });
});

test("a crash after a rotation leaves the new state with the host", async () => {
  const stored = new Map();
  const crash = rotate("values:\n  a: {fn::rotate::demo: {inputs: {}}}\n  b: {fn::open::huge: {}}\n", {
    loadRotator: async () =>
      rotator({
        rotate: async (inputs, state, _context, path) => {
          const next = await rotator().rotate(inputs, state);
          stored.set(path, next);
          return next;
        },
      }),
    loadProvider: async () => ({
      inputs: true,
      outputs: true,
      open: async () => `{"value":[${'{"value":1},'.repeat(3e6)}{"value":1}]}`,
    }),
  });
  await assert.rejects(crash, EvaluatorCrash);
  assert.deepEqual([...stored.keys()], ["a"]);
  assert.equal((await open("values: {a: ok}\n")).properties.a.value, "ok");
});

// A host that answers only once nothing more is asked of it, and so counts the rounds that it takes.
function rounds(overrides) {
  const asked = [];
  let waiting = [];
  const answerLater = (name, answer) => (...given) =>
    new Promise((resolve, reject) => {
      asked.push([name, ...given]);
      waiting.push(() => answer(...given).then(resolve, reject));
      if (waiting.length === 1) setTimeout(next, 2);
    });
  let count = 0;
  let most = 0;
  function next() {
    const answered = waiting;
    waiting = [];
    count += 1;
    most = Math.max(most, answered.length);
    for (const answer of answered) answer();
  }
  const counted = Object.entries(host(overrides)).map(([name, answer]) => [
    name,
    answerLater(name, answer),
  ]);
  return { host: Object.fromEntries(counted), asked, count: () => count, most: () => most };
}
const provider = { inputs: true, outputs: true, open: async (inputs) => `{"value": ${inputs}}` };
const sealedFor = (environment, text) =>
  evaluator.encryptSecrets(environment, text, secrets).then(({ yaml }) => yaml);

test("calls that do not depend on each other overlap", async () => {
  const list = Array.from({ length: 10 }, (_, i) => `  s${i}: {fn::secret: v${i}}\n`).join("");
  const sealing = rounds();
  const sealed = await evaluator.encryptSecrets("p/root", `values:\n${list}`, sealing.host);
  assert.deepEqual([sealing.count(), sealing.most()], [1, 10]);
  const opening = rounds();
  const opened = await evaluator.open(request(sealed.yaml), opening.host);
  assert.equal(JSON.parse(opened.environment).properties.s9.value, "v9");
  assert.deepEqual([opening.count(), opening.most()], [1, 10]);
  const unsealing = rounds();
  const { yaml } = await evaluator.decryptSecrets("p/root", sealed.yaml, unsealing.host);
  assert.match(yaml, /s9: {fn::secret: v9}/);
  assert.deepEqual([unsealing.count(), unsealing.most()], [1, 10]);
});

test("imports side by side take as long as one", async () => {
  const definitions = { "p/shared": "values: {shared: {fn::open::p: {x: 1}}}\n" };
  for (let i = 0; i < 5; i++)
    definitions[`p/${i}`] = await sealedFor(
      `p/${i}`,
      `imports: [p/shared]\nvalues:\n  s${i}: {fn::secret: v${i}}\n  last: ${i}\n`,
    );
  const calls = rounds({
    loadEnvironment: environments(definitions),
    loadProvider: async () => provider,
  });
  const yaml = `imports: [${Object.keys(definitions).join(", ")}]\n`;
  const { environment, diagnostics } = await evaluator.open(request(yaml), calls.host);
  assert.deepEqual(diagnostics, []);
  const { properties } = JSON.parse(environment);
  assert.equal(properties.last.value, 4);
  assert.equal(properties.s3.value, "v3");
  // Authorize and load the imports, then the one they share while its provider is loaded and opened, and
  // last their own secrets.
  assert.ok(calls.count() <= 7, `${calls.count()} rounds`);
  const loads = calls.asked.filter(([name]) => name === "loadEnvironment").map(([, name]) => name);
  assert.deepEqual(loads.sort(), Object.keys(definitions).sort());
  const authorized = calls.asked.filter(([name]) => name === "authorizeImport");
  assert.equal(authorized.length, 11);
  assert.equal(calls.asked.filter(([name]) => name === "loadProvider").length, 1);
});

test("an evaluation with diagnostics reports them in order and asks for nothing twice", async () => {
  const definitions = {
    "p/a": "values: {a: {fn::open::slow: {}}}\n",
    "p/b": "values: {b: {fn::open::fast: {}}}\n",
  };
  const asked = [];
  const waits = { slow: 10, fast: 0 };
  const result = await open(
    "imports: [p/a, p/refused, p/b, p/missing]\n",
    {
      authorizeImport: async (_, name) => {
        asked.push(`authorize ${name}`);
        if (name === "p/refused") throw new Error("refused");
      },
      loadEnvironment: async (name) => {
        asked.push(`load ${name}`);
        return environments(definitions)(name);
      },
      loadProvider: async (name) => ({
        ...provider,
        open: async () => {
          asked.push(`open ${name}`);
          await new Promise((resolve) => setTimeout(resolve, waits[name]));
          throw new Error(`${name} failed`);
        },
      }),
    },
  );
  assert.deepEqual(
    result.diagnostics.map(({ summary }) => summary),
    ["slow failed", "refused", "fast failed", "environment 'p/missing' not found"],
  );
  assert.deepEqual(asked.sort(), [
    "authorize p/a",
    "authorize p/b",
    "authorize p/missing",
    "authorize p/refused",
    "load p/a",
    "load p/b",
    "load p/missing",
    "open fast",
    "open slow",
  ]);
});

test("a host failure in any function ends the operation with it as the cause", async () => {
  const offline = new HostFailure("storage is offline");
  const fail = async () => {
    throw offline;
  };
  const failAtOnce = () => {
    throw offline;
  };
  const provider = { inputs: true, outputs: true, open: async () => '{"value":1}' };
  const sealed = await sealedFor("p/root", "values: {a: {fn::secret: hunter2}}\n");
  const key = "values: {a: {fn::rotate::demo: {inputs: {}, state: {token: old}}}}\n";
  for (const failing of [fail, failAtOnce]) {
    for (const [operation, yaml, overrides] of [
      ["check", "imports: [p/base]\n", { authorizeImport: failing }],
      ["open", "imports: [p/base]\n", { authorizeImport: failing }],
      ["rotate", "imports: [p/base]\n", { authorizeImport: failing }],
      ["open", "imports: [p/base]\n", { loadEnvironment: failing }],
      ["rotate", 'values: {a: "${environments.p.base.v}"}\n', { loadEnvironment: failing }],
      ["check", "values: {a: {fn::open::demo: {}}}\n", { loadProvider: failing }],
      ["open", "values: {a: {fn::open::demo: {}}}\n", { loadProvider: async () => ({ ...provider, open: failing }) }],
      ["open", sealed, { decrypt: failing }],
      ["rotate", sealed, { decrypt: failing }],
      ["open", key, { loadRotator: failing }],
      ["open", key, { loadRotator: async () => rotator({ open: failing }) }],
      ["rotate", key, { loadRotator: async () => rotator({ rotate: failing }) }],
    ]) {
      const run = evaluator[operation](request(yaml, { showSecrets: false }), host(overrides));
      await assert.rejects(run, (error) => {
        assert.equal(error.cause, offline, `${operation} of ${yaml}`);
        assert(!(error instanceof EvaluatorCrash));
        return error.message === "storage is offline";
      });
    }
    const plain = "values: {a: {fn::secret: hunter2}, b: {fn::secret: other}}\n";
    for (const run of [
      evaluator.encryptSecrets("p/root", plain, { ...secrets, encrypt: failing }),
      evaluator.decryptSecrets("p/root", sealed, { ...secrets, decrypt: failing }),
    ])
      await assert.rejects(run, (error) => error.cause === offline);
  }
  assert.equal((await open("values: {a: ok}\n")).properties.a.value, "ok");
});

test("no rotator is called after a host failure, and all are after another error", async () => {
  const yaml = `values:\n${["a", "b", "c"].map((key) => `  ${key}: {fn::rotate::demo: {inputs: {}, state: {token: ${key}}}}\n`).join("")}`;
  for (const [Kind, expected] of [
    [HostFailure, ["a", "b"]],
    [Error, ["a", "b", "c"]],
  ]) {
    const called = [];
    const opened = [];
    const loadRotator = async () =>
      rotator({
        open: async (_inputs, state, _context, path) => {
          opened.push(path);
          return '{"value":"opened"}';
        },
        rotate: async (_inputs, _state, _context, path) => {
          called.push(path);
          if (path === "b") throw new Kind("no answer");
          return '{"value":{"token":{"value":"new","secret":true}}}';
        },
      });
    const run = rotate(yaml, { loadRotator });
    if (Kind === HostFailure) {
      await assert.rejects(run, (error) => error.cause instanceof HostFailure);
      assert(!opened.includes("c"));
    } else {
      assert.deepEqual((await run).rotators.map(({ error }) => error === undefined), [true, false, true]);
    }
    assert.deepEqual(called, expected);
  }
});

test("a host failure does not wait for other calls, and nothing is called after it", async () => {
  const unhandled = [];
  const note = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", note);
  // Calls that are not answered until the operation has ended.
  let release;
  const ended = new Promise((resolve) => {
    release = resolve;
  });
  const called = [];
  const run = open("imports: [p/a, p/b, p/c]\nvalues: {x: {fn::open::demo: {}}}\n", {
    authorizeImport: async (_importer, name) => {
      called.push(`authorize ${name}`);
      if (name !== "p/a") await ended;
      if (name === "p/c") throw new HostFailure("a later one");
    },
    loadEnvironment: async (name) => {
      called.push(`load ${name}`);
      throw new HostFailure("offline");
    },
    loadProvider: async (name) => assert.fail(`loaded ${name}`),
  });
  await assert.rejects(run, /offline/);
  // Secrets are asked for ahead of time, so the last one can fail while the first is waited for.
  const sealed = await sealedFor("p/root", "values: {a: {fn::secret: slow}, b: {fn::secret: fails}}\n");
  const decrypt = async (environment, ciphertext) => {
    const plaintext = await secrets.decrypt(environment, ciphertext);
    if (decoder.decode(plaintext).includes("fails")) throw new HostFailure("no key");
    await ended;
    return plaintext;
  };
  await assert.rejects(evaluator.decryptSecrets("p/root", sealed, { ...secrets, decrypt }), /no key/);
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(called, ["authorize p/a", "authorize p/b", "authorize p/c", "load p/a"]);
  process.off("unhandledRejection", note);
  assert.deepEqual(unhandled, []);
});

test("a host that rejects with nothing, or after the operation, is no success and no crash", async () => {
  const unhandled = [];
  const note = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", note);
  const sealed = await sealedFor("p/root", "values:\n  a: {fn::secret: x}\n  b: {fn::secret: y}\n");
  const nothing = await open(sealed, { decrypt: () => Promise.reject() });
  assert.equal(summaries(nothing), "decrypting: undefined\ndecrypting: undefined");
  // The first failure ends the operation, while the other call is still running.
  let calls = 0;
  const decrypt = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, calls * 5 - 5));
    throw new Error("no key");
  };
  await assert.rejects(evaluator.decryptSecrets("p/root", sealed, { ...secrets, decrypt }), /no key/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.off("unhandledRejection", note);
  assert.equal(calls, 2);
  assert.deepEqual(unhandled, []);
});

test("secrets that are not text and differ are not confused when an evaluation begins again", async () => {
  // Neither ciphertext is UTF-8, and both would read as the same text.
  const keys = new Map([[255, "first"], [254, "second"]]);
  let next = 255;
  const binary = {
    encrypt: async () => new Uint8Array(40).fill(next--),
    decrypt: async (_, ciphertext) => encoder.encode(keys.get(ciphertext[0])),
  };
  const source = "values:\n  a: {fn::secret: first}\n  b: {fn::secret: second}\n  c: ${missing}\n";
  const { yaml } = await evaluator.encryptSecrets("p/root", source, binary);
  const result = await open(yaml, binary);
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.properties.a.value, "first");
  assert.equal(result.properties.b.value, "second");
});
