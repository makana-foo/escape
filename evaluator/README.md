# Evaluator for JavaScript

`@makana-foo/escape` lets you evaluate [Pulumi ESC](https://www.pulumi.com/docs/esc/) environments from JavaScript. It can check, open, and rotate environments, and encrypt and decrypt their secrets.

It runs as a WebAssembly module with no access to your storage, keys, or network. Your code, the host, loads imports and decides who may use them, supplies providers and rotators, and holds the keys.

## Install

The package is on GitHub Packages, which needs a token even for public packages. Create a [personal access token (classic)](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry#authenticating-to-github-packages) with the `read:packages` scope, set it as `GITHUB_PACKAGES_TOKEN`, and add this to your project's `.npmrc`:

```ini
@makana-foo:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_PACKAGES_TOKEN}
```

Then install it:

```sh
npm install @makana-foo/escape
```

To install without a token, use `escape-evaluator.tgz` from a [release](https://github.com/makana-foo/escape/releases). It is the same package:

```sh
npm install https://github.com/makana-foo/escape/releases/download/VERSION/escape-evaluator.tgz
```

We test with Node 26. Other runtimes need to support `WebAssembly.Suspending`, and `createEvaluator` throws if yours doesn't.

## Open an environment

```js
import { readFile } from "node:fs/promises";
import { createEvaluator } from "@makana-foo/escape";

const wasm = await readFile(new URL(import.meta.resolve("@makana-foo/escape/esc.wasm")));
const evaluator = createEvaluator(await WebAssembly.compile(wasm));

const definitions = { "app/base": "values: {region: eu}\n" };
const refuse = async (name) => {
  throw new Error(`${name} is not available`);
};
const host = {
  authorizeImport: async (importer, imported) => {
    if (!imported.startsWith("app/")) throw new Error(`${importer} may not import ${imported}`);
  },
  loadEnvironment: async (name) => ({ name, yaml: definitions[name] ?? (await refuse(name)) }),
  loadProvider: refuse,
  loadRotator: refuse,
  encrypt: refuse,
  decrypt: refuse,
};

const { environment, diagnostics } = await evaluator.open(
  {
    name: "app/dev",
    yaml: "imports: [app/base]\nvalues: {greeting: 'hello from ${region}'}\n",
    context: {},
    trace: false,
  },
  host,
);
console.log(diagnostics, JSON.parse(environment).properties.greeting.value);
```

If your runtime doesn't allow `WebAssembly.compile`, import `@makana-foo/escape/esc.wasm` as a module and pass that to `createEvaluator`. See [`evaluator.d.ts`](evaluator.d.ts) for every operation and what your host has to return.

## Support an editor

Call `check` with `positions: true` to find out where everything is. Lines and characters count as in the Language Server Protocol.

- Each diagnostic gets an `exact` location, also for invalid YAML.
- `positions` is JSON text that lists every expression with its path, its key, and the segments of its references. Each segment says where the value it leads to is defined, which can be in an import.

Don't use the ranges in `environment` for this. They match Pulumi ESC's, which are wrong in many strings.

`functions()` lists the built-in functions with a description and the schema of their argument, for example to complete `fn::`.

## What the host has to do

- **Read `diagnostics`.** If a definition has an error or one of your functions rejects, you get a partial result and a diagnostic. The diagnostic includes your error message, so keep secrets out of it. Don't take a result for success: `check` returns one for nearly every definition that is valid YAML. `open` and `rotate` return none, and call nothing, for errors they find before evaluating, such as an unknown function.
- **Tell your own failures apart.** When your storage or key service is down, throw a `HostFailure` from any host function. The operation stops and rejects with an error that has yours as its `cause`. Without it, the outage looks like an error in the definition.
- **Store rotated state inside `rotate`.** If you wait for the evaluation to finish and it fails, you lose the new credential, and the old one may already be gone. `rotate` gets the property path so you know where the state belongs.
- **Expect no rotation if an import fails.** If an import is refused, can't be loaded, or doesn't parse, `rotate` rotates nothing. You get a diagnostic, and each rotator in `rotators` has an `error`. Providers and rotators are still opened. To rotate anyway, as Pulumi ESC does, set `rotateOnFailedImport: true` in the request. A rotator can then get the wrong inputs: if the failed import would have overridden a value, it gets the one from an earlier import.
- **Encrypt what `rotate` returns.** Its `yaml` has the new secrets in plaintext. Pass it to `encryptSecrets` before storing it.
- **Return a `Uint8Array` from `encrypt` and `decrypt`.** WebCrypto returns an `ArrayBuffer`, which is refused.
- **Expect concurrent calls.** Imports, secrets, and providers load in parallel, with no limit. If your storage or key service has one, queue the calls yourself. Each import is authorized before it is loaded, and rotation makes one call at a time.
- **Limit how many operations run at once.** Each can use up to 128 MiB. One that needs more rejects with `EvaluatorCrash` and doesn't affect the others.
- **Reuse the evaluator.** Creating one for every operation is slow. An evaluator holds on to up to 256 MiB between operations, and that memory can contain decrypted values. Operations can't read each other's leftovers, but use one evaluator per tenant if you don't want their secrets in the same memory.
- **Limit the length of definitions**, including imported ones.

## Limits

By default, an evaluation can use about 64 MiB and return 32 MiB of JSON. If it needs more, you get an error diagnostic. A definition close to these limits can also run out of memory and reject with `EvaluatorCrash`. Set lower limits for definitions you don't control:

```js
createEvaluator(module, { budget: 16 * 2 ** 20, maxOutput: 8 * 2 ** 20 });
```

See also how escape [differs from Pulumi ESC](https://github.com/makana-foo/escape/blob/main/docs/compatibility.md#limits-and-differences).
