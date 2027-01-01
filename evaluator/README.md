# Evaluator for JavaScript

`esc-evaluator` is escape as a WebAssembly module that a JavaScript host can use as its [Pulumi ESC](https://www.pulumi.com/docs/esc/) evaluator. It checks, opens and rotates environments, and encrypts and decrypts their secrets. The host loads and authorizes imports, supplies providers and rotators, and holds the keys. The module has no access to storage, keys or the network, and includes no providers or rotators.

## Install

Install `escape-evaluator.tgz` from a [release](https://github.com/makana-foo/escape/releases):

```sh
npm install https://github.com/makana-foo/escape/releases/download/VERSION/escape-evaluator.tgz
```

The runtime needs WebAssembly JavaScript Promise Integration (`WebAssembly.Suspending`). The package is tested with Node 26. `createEvaluator` throws if it is missing.

## Open an environment

```js
import { readFile } from "node:fs/promises";
import { createEvaluator } from "esc-evaluator";

const wasm = await readFile(new URL(import.meta.resolve("esc-evaluator/esc.wasm")));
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

A runtime that does not compile WebAssembly itself can import `esc-evaluator/esc.wasm` as a module and pass that. [`evaluator.d.ts`](evaluator.d.ts) documents every operation and what the host has to return.

## What the host has to do

- **Read `diagnostics`.** Errors in a definition, and rejections of the host's functions during an evaluation, are diagnostics next to a partial result. Their messages are shown to whoever reads the diagnostics, so keep secrets out of them.
- **Store rotated state inside `rotate`.** The definition with the new states arrives only when the whole evaluation ends. If it fails before that, a state that the host did not store is lost, and the old credential may be gone. `rotate` gets the property path of the value for this.
- **Encrypt what `rotate` returns.** Its `yaml` has the new secrets in plaintext. Pass it to `encryptSecrets` before storing it.
- **Return a `Uint8Array` from `encrypt` and `decrypt`.** WebCrypto returns an `ArrayBuffer`, which is refused.
- **Expect calls at the same time.** An operation makes calls that do not depend on each other without waiting in between: for all imports of an environment, all secrets, and providers whose inputs are known. It authorizes each import before loading it. There is no limit, so if your key service or storage has one, queue the calls in the host's functions. `rotate` makes one call after the other.
- **Bound the operations that run at once.** Each has an instance of its own that can take 128 MiB. One that needs more rejects with `EvaluatorCrash` and leaves the others alone.
- **Keep the evaluator.** Making an instance takes longer than evaluating a small definition, so an evaluator keeps those that are done for its next operations, up to 32 MiB each and 256 MiB in all. It never has more than ran at the same time. Decrypted values can stay in their memory until they are overwritten. No operation reads what another left, but to keep tenants apart in memory as well, give each an evaluator of its own.
- **Bound the length of definitions**, including imported ones.

escape's [limits and differences](https://github.com/makana-foo/escape/blob/main/docs/compatibility.md#limits-and-differences) from Pulumi ESC apply. An evaluation has a budget of 64 MiB and writes at most 32 MiB of JSON. More than that is an error diagnostic. A definition close to these limits, such as one with 35,000 references that each wait for the next, can run out of its instance's 128 MiB first and reject with `EvaluatorCrash`. Pass lower limits to `createEvaluator` for definitions you do not control:

```js
createEvaluator(module, { budget: 16 * 2 ** 20, maxOutput: 8 * 2 ** 20 });
```
