// Node entry points for the build-time JVM: fetches the pinned client jar, Mojang mappings and server jar
// (the server jar carries the libraries: Guava, fastutil, JOML, DFU...) into cache/port-<version>/, verifying
// their SHA-1 against the version JSON, then runs the native model extraction without any Java installation.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { extractLayers } = require('./extract-layers');
const { extractModels } = require('./extract-models');

const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  return Buffer.from(await res.arrayBuffer());
}

async function versionJson(cache, version) {
  const file = path.join(cache, 'version.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const manifest = JSON.parse(await download('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'));
  const entry = manifest.versions.find((v) => v.id === version);
  if (!entry) throw new Error('Mojang has no version ' + version);
  const buf = await download(entry.url);
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(file, buf);
  return JSON.parse(buf);
}

const INPUTS = { client: ['client', 'client.jar'], mappings: ['client_mappings', 'client.txt'], server: ['server', 'server.jar'] };

// { client, mappings, server } buffers; downloads whatever is missing or does not match Mojang's checksum
async function ensureInputs(cache, version) {
  const vj = await versionJson(cache, version);
  const out = {};
  for (const [key, [dl, name]] of Object.entries(INPUTS)) {
    const meta = vj.downloads && vj.downloads[dl];
    if (!meta) throw new Error(version + ' has no ' + dl + ' download');
    const file = path.join(cache, name);
    let buf = fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (!buf || sha1(buf) !== meta.sha1) {
      console.log('Downloading the ' + version + ' ' + name + '...');
      buf = await download(meta.url);
      if (sha1(buf) !== meta.sha1) throw new Error(name + ' checksum mismatch');
      fs.mkdirSync(cache, { recursive: true });
      fs.writeFileSync(file, buf);
    }
    out[key] = buf;
  }
  return out;
}

const inflateRaw = (b) => zlib.inflateRawSync(b);

// Synchronous: the inputs must already be in the cache (tools/build.js runs ensureInputs first)
function readInputs(cache, version) {
  const vj = fs.existsSync(path.join(cache, 'version.json')) ? JSON.parse(fs.readFileSync(path.join(cache, 'version.json'), 'utf8')) : null;
  const out = {};
  for (const [key, [dl, name]] of Object.entries(INPUTS)) {
    const file = path.join(cache, name);
    if (!fs.existsSync(file)) throw new Error('Missing ' + file + ' (run the build, which downloads the ' + version + ' ' + dl + ' file from Mojang)');
    out[key] = fs.readFileSync(file);
    if (vj && vj.downloads && vj.downloads[dl] && sha1(out[key]) !== vj.downloads[dl].sha1) throw new Error(file + ' does not match Mojang\'s ' + version + ' ' + dl + ' checksum');
  }
  return out;
}

function nativeLayers(cache, version) {
  const inp = readInputs(cache, version);
  return extractLayers({ client: inp.client, server: inp.server, mappingsText: inp.mappings.toString('utf8'), inflateRaw });
}

function nativeModels(cache, version, specs) {
  const inp = readInputs(cache, version);
  return extractModels({ client: inp.client, server: inp.server, mappingsText: inp.mappings.toString('utf8'), inflateRaw }, specs);
}

module.exports = { ensureInputs, readInputs, nativeLayers, nativeModels, versionJson };
