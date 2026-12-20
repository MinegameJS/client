// The MinecraftJS asset build, shared by every version branch and by the web launcher (same file everywhere).
// Environment neutral: works on Uint8Arrays, takes the jar / asset index / sound encoder / entity model
// extractor as inputs, and returns Map<path, Uint8Array>. Version differences live in the branch's
// lib/asset-profile.js, never in code paths here.
//
// profile: {
//   version, packFormat,
//   textureDirs: ['block', 'item'] | ['blocks', 'items'],   block/item texture folders bundled into textures.bin
//   indexFilter(name) -> bool,                               asset-index objects the client uses
//   jarLangAuthoritative: 'minecraft/lang/en_us.json' | null, an index copy of this file never replaces the jar's
//   recipesFromData: bool,     copy data/minecraft/recipes/*.json to minecraft/recipes/ (1.13+; 1.12 has them in assets)
//   recipeBundle: bool,        bundles/recipes.json
//   guiSprites: bool,          bundles/gui-sprites.json (1.20.2+ sprite scaling)
//   manifest: bool,            asset-manifest.json (layout 4)
// }
'use strict';

const enc = new TextEncoder(), dec = new TextDecoder();
const bytes = (s) => enc.encode(typeof s === 'string' ? s : JSON.stringify(s));
const json = (b) => JSON.parse(dec.decode(b));
const concat = (parts) => {
  let n = 0; for (const p of parts) n += p.length;
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

// jar: { list(prefix) -> names, read(name) -> Uint8Array|null }
// index: { objects, read(name) -> Promise<Uint8Array|null> } or null (jar-only build: no sounds / extra languages)
// encodeSound(relName, bytes) -> Promise<Uint8Array> (identity when omitted)
// entityModels: object from the branch's extractor (already validated)
async function collectAssets({ profile, jar, index, encodeSound, entityModels, entityModelStamp, jarSha1, concurrency = 4, onProgress = () => {} }) {
  const files = new Map();
  const P = 'assets/minecraft/';
  for (const name of jar.list(P)) {
    if (name.startsWith(P + 'shaders/')) continue; // post-processing shaders are not used by this client
    files.set('minecraft/' + name.slice(P.length), jar.read(name));
  }
  if (profile.recipesFromData) {
    for (const name of jar.list('data/minecraft/recipes/')) if (name.endsWith('.json')) files.set('minecraft/recipes/' + name.slice('data/minecraft/recipes/'.length), jar.read(name));
  }
  const icon = jar.read('pack.png');
  if (icon) files.set('pack.png', icon);
  const modelsJson = bytes(entityModels);
  files.set('bundles/entity-models.json', modelsJson);
  if (entityModelStamp) files.set('bundles/entity-models-source.json', bytes(entityModelStamp(modelsJson)));

  const meta = index && index.objects['pack.mcmeta'] ? await index.read('pack.mcmeta') : null;
  const mcmeta = meta ? json(meta) : {};
  mcmeta.pack = { pack_format: profile.packFormat, description: 'The default look and feel of Minecraft' };
  files.set('pack.mcmeta', bytes(mcmeta));

  if (index) {
    const names = Object.keys(index.objects).filter(profile.indexFilter);
    let next = 0, done = 0;
    const worker = async () => {
      while (next < names.length) {
        const name = names[next++];
        if (name === profile.jarLangAuthoritative && files.has(name)) continue;
        let buf = await index.read(name);
        if (!buf) throw new Error('Asset ' + name + ' is missing');
        if (encodeSound && name.startsWith('minecraft/sounds/') && name.endsWith('.ogg')) buf = await encodeSound(name.slice('minecraft/sounds/'.length), buf);
        files.set(name, buf);
        onProgress(++done, names.length);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  }
  if (profile.manifest) files.set('asset-manifest.json', bytes({ layoutVersion: 4, minecraftVersion: profile.version, clientJarSha1: jarSha1, assetIndex: index ? index.id : null }));
  return files;
}

// CraftingManager recipe ids (1.12): 11 built-in recipes, then the jar's recipes/*.json in the order the zip
// filesystem walks them: the reverse of the jar's entry order. The list keeps that order: id = 11 + index.
function recipeBundle(files) {
  const list = [];
  for (const [name, buf] of files) {
    const m = name.match(/^minecraft\/recipes\/(.+)\.json$/);
    if (m) list.push({ name: m[1], ...json(buf) });
  }
  return bytes(list.reverse());
}

// Block models + blockstates in one JSON, block/item textures in one binary container
// (u32 headerLength, JSON header { files: [[name, offset, length]], mcmeta }, then the PNG bytes)
function buildBundles(files, profile) {
  const models = { blockstates: {}, models: {} };
  const tex = [], blobs = [], mcmeta = {}, guiSprites = {};
  const texRe = new RegExp('^minecraft/textures/(' + profile.textureDirs.join('|') + ')/');
  let offset = 0;
  for (const [name, buf] of files) {
    if (profile.guiSprites && name.startsWith('minecraft/textures/gui/sprites/') && name.endsWith('.png')) {
      const meta = files.get(name + '.mcmeta');
      guiSprites[name.slice(19)] = meta ? json(meta).gui?.scaling || { type: 'stretch' } : { type: 'stretch' };
    }
    if (name.startsWith('minecraft/blockstates/') && name.endsWith('.json')) models.blockstates[name.slice(22, -5)] = json(buf);
    else if (name.startsWith('minecraft/models/') && name.endsWith('.json')) models.models[name.slice(17, -5)] = json(buf);
    else if (texRe.test(name)) {
      const rel = name.slice('minecraft/textures/'.length);
      if (name.endsWith('.png')) { tex.push([rel.slice(0, -4), offset, buf.length]); blobs.push(buf); offset += buf.length; }
      else if (name.endsWith('.png.mcmeta')) { try { mcmeta[rel.slice(0, -11)] = json(buf); } catch (e) { /* skip */ } }
    }
  }
  const header = bytes({ files: tex, mcmeta });
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, header.length, true);
  const out = {};
  if (profile.guiSprites) out['bundles/gui-sprites.json'] = bytes(guiSprites);
  // every .mcmeta in the vanilla assets: the folder source only requests these (no 404 per texture)
  out['bundles/mcmeta-index.json'] = bytes([...files.keys()].filter((n) => n.endsWith('.mcmeta') && n !== 'pack.mcmeta'));
  out['bundles/texture-index.json'] = bytes([...files].filter(([n]) => n.startsWith('minecraft/textures/') && n.endsWith('.png')).map(([n, b]) => [n.slice(19), u32be(b, 16), u32be(b, 20)]));
  if (profile.recipeBundle) out['bundles/recipes.json'] = recipeBundle(files);
  out['bundles/models.json'] = bytes(models);
  out['bundles/textures.bin'] = concat([len, header, ...blobs]);
  return out;
}

module.exports = { collectAssets, buildBundles, recipeBundle, concat };
