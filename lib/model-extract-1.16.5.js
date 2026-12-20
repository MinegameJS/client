// Run the pinned target constructors, including their native UV-mapped vertices.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {nativeModels} = require('./jvm/node');
exports.extractModels = function (jar) {
  const root = path.join(__dirname, '..');
  const cache = path.join(root, 'cache/port-1.16.5');
  const client = path.join(cache, 'client.jar');
  const expected = '37fd3c903861eeff3bc24b71eed48f828b5269c8';
  const hash = data => crypto.createHash('sha1').update(data).digest('hex');
  if (hash(jar.data) !== expected || hash(fs.readFileSync(client)) !== expected) throw Error('Native model extraction requires the official 1.16.5 client jar');
  // Model constructors run in the JS JVM (lib/jvm), no Java installation needed
  const result = nativeModels(cache, '1.16.5', JSON.parse(fs.readFileSync(path.join(root, 'tools/port-1.16.5/model-specs.json'))));
  return {models: result.models, errors: Object.entries(result.errors).map(([key, error]) => key + ': ' + error)};
};
