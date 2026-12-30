const { readFileSync } = require('node:fs');
const { WASI } = require('node:wasi');

const modulePath = process.argv[2];
const wasi = new WASI({
  version: 'preview1',
  returnOnExit: true,
});
const moduleBytes = readFileSync(modulePath);
const moduleObject = new WebAssembly.Module(moduleBytes);
const instance = new WebAssembly.Instance(moduleObject, wasi.getImportObject());
process.exitCode = wasi.start(instance);
