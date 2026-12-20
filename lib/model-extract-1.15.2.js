// Run the pinned target constructors, including their native UV-mapped vertices.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {nativeModels} = require('./jvm/node');
exports.extractModels = function (jar) {
  const root = path.join(__dirname, '..');
  const cache = path.join(root, 'cache/port-1.15.2');
  const client = path.join(cache, 'client.jar');
  const expected = 'e3f78cd16f9eb9a52307ed96ebec64241cc5b32d';
  const hash = data => crypto.createHash('sha1').update(data).digest('hex');
  if (hash(jar.data) !== expected || hash(fs.readFileSync(client)) !== expected) throw Error('Native model extraction requires the official 1.15.2 client jar');
  // Model constructors run in the JS JVM (lib/jvm), no Java installation needed
  const result = nativeModels(cache, '1.15.2', JSON.parse(fs.readFileSync(path.join(root, 'tools/port-1.15.2/model-specs.json'))));
  return {models: result.models, errors: Object.entries(result.errors).map(([key, error]) => key + ': ' + error)};
};
