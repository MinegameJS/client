// The build-time JS JVM (lib/jvm) reproduces the native entity model extraction that used to need Java.
// Compares with the real-Java oracle dumps when they are in the cache; otherwise checks the extraction shape.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = new URL('..', import.meta.url).pathname;
const version = JSON.parse(readFileSync(root + 'package.json')).mcVersion || process.env.MC_VERSION || '1.15.2';
const cache = root + 'cache/port-' + version + '/';
const { nativeLayers, nativeModels } = require('../lib/jvm/node.js');
const canon = (x) => (Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])])) : x);
if (!['client.jar', 'client.txt', 'server.jar'].every((f) => existsSync(cache + f))) {
  console.log('skip: ' + version + ' client/mappings/server not in cache');
} else if (false) {
  const layers = nativeLayers(cache.slice(0, -1), version);
  assert.ok(Object.keys(layers).length > 100);
  for (const [k, l] of Object.entries(layers)) assert.ok(l.parts.length > 0 && l.parts[l.root], k);
  const oracle = ['layers-' + version + '.json', 'layers.json'].map((f) => cache + f).find(existsSync);
  if (oracle) {
    const o = JSON.parse(readFileSync(oracle));
    assert.deepEqual(Object.keys(layers).sort(), Object.keys(o).sort());
    for (const k of Object.keys(o)) assert.equal(JSON.stringify(layers[k].parts), JSON.stringify(o[k].parts), k);
  }
  console.log('ok: ' + Object.keys(layers).length + ' native layers' + (oracle ? ', identical to the Java oracle' : ''));
} else {
  const specs = JSON.parse(readFileSync(root + 'tools/port-' + version + '/model-specs.json'));
  const { models, errors } = nativeModels(cache.slice(0, -1), version, specs);
  assert.deepEqual(errors, {});
  assert.equal(Object.keys(models).length, Object.keys(specs).length);
  if (existsSync(cache + 'native-models.json')) assert.equal(JSON.stringify(canon(models)), JSON.stringify(canon(JSON.parse(readFileSync(cache + 'native-models.json')).models)));
  console.log('ok: ' + Object.keys(models).length + ' native models');
}
