// Native entity model layers without Java: runs the client's own LayerDefinitions.createRoots() and
// LayerDefinition.bakeRoot() in the JS JVM and dumps the baked ModelParts in the same shape (and number
// formatting) as tools/port-1.19.4/ExtractLayers.java produced with a real JVM.
'use strict';
const { Jvm, JObj, Thrown } = require('./jvm');
const { Zip, serverLibraries, classpathOf } = require('./zip');
const { Mappings } = require('./mappings');

const NATIVES = [require('./natives/lang'), require('./natives/util'), require('./natives/stream'), require('./natives/libs')];

// Classes whose static initializers reach registries, rendering or the sound system. Layer definitions only
// call their static factory methods, never read these fields, so the initializers are skipped.
const INERT_NAMED = [
  'net.minecraft.client.renderer.RenderType', 'net.minecraft.client.renderer.RenderStateShard',
  'net.minecraft.client.renderer.entity.ItemRenderer', 'net.minecraft.world.item.Items', 'net.minecraft.world.level.block.Blocks',
  'net.minecraft.world.level.block.SoundType', 'net.minecraft.sounds.SoundEvents', 'net.minecraft.core.registries.BuiltInRegistries',
  'net.minecraft.client.renderer.Sheets', 'net.minecraft.client.resources.model.ModelBakery', 'net.minecraft.client.renderer.texture.TextureAtlas',
  'net.minecraft.client.renderer.blockentity.BeaconRenderer', 'net.minecraft.client.renderer.entity.EnderDragonRenderer',
  'net.minecraft.client.renderer.entity.GuardianRenderer', 'net.minecraft.client.renderer.entity.EndCrystalRenderer',
  'net.minecraft.client.renderer.blockentity.TheEndPortalRenderer', 'net.minecraft.client.renderer.blockentity.BellRenderer',
  'net.minecraft.client.renderer.blockentity.EnchantTableRenderer', 'net.minecraft.client.renderer.blockentity.ConduitRenderer',
  'net.minecraft.client.renderer.blockentity.LecternRenderer', 'net.minecraft.client.renderer.blockentity.BannerRenderer',
  'net.minecraft.client.renderer.blockentity.ShulkerBoxRenderer', 'net.minecraft.client.renderer.blockentity.SignRenderer',
  'net.minecraft.client.renderer.blockentity.HangingSignRenderer', 'net.minecraft.client.renderer.blockentity.DecoratedPotRenderer',
  'net.minecraft.client.renderer.entity.layers.WolfArmorLayer', 'net.minecraft.client.model.geom.ModelLayers',
  'net.minecraft.Util', 'net.minecraft.locale.Language', 'net.minecraft.network.chat.TranslatableComponent',
];

// Native replacements for the few helpers of skipped classes that model code calls (named owner, method, args)
const OVERRIDES = [
  ['net.minecraft.Util', 'make', ['java.util.function.Supplier'], (jvm, s) => jvm.call(s, 'get()Ljava/lang/Object;')],
  ['net.minecraft.Util', 'make', ['java.lang.Object', 'java.util.function.Consumer'], (jvm, o, c) => { jvm.call(c, 'accept(Ljava/lang/Object;)V', o); return o; }],
];

function createJvm({ client, server, mappingsText, inflateRaw, log = () => {}, extraInert = [] }) {
  const clientZip = client instanceof Zip ? client : new Zip(client, inflateRaw);
  const serverZip = server instanceof Zip ? server : new Zip(server, inflateRaw);
  const map = new Mappings(mappingsText);
  const libs = serverLibraries(serverZip, inflateRaw);
  const jvm = new Jvm({
    classpath: classpathOf([clientZip, ...libs]),
    natives: NATIVES,
    inert: [...INERT_NAMED, ...extraInert, 'com/mojang/logging/LogUtils', 'org/slf4j/LoggerFactory', 'org/slf4j/MarkerFactory', 'org/apache/logging/log4j/LogManager'].filter((n) => n !== 'net.minecraft.client.model.geom.ModelLayers').map((n) => map.cls(n)),
    log,
  });
  for (const [owner, name, args, fn] of OVERRIDES) {
    const sig = map.method(owner, name, args);
    if (!sig) continue;
    fn.isStatic = true;
    jvm.def(map.cls(owner), { methods: { [sig]: fn } });
  }
  jvm.autoStub = (n) => /^(java|javax|jdk|sun)\//.test(n);
  jvm.readResource = (name) => clientZip.read(name.replace(/^\//, ''));
  jvm.mappings = map;
  return jvm;
}

// read an instance field declared by class k (or, without k, the nearest class declaring that name)
function getField(jvm, o, name, k) {
  for (k = k || o.cls; k; k = k.superclass) {
    const key = k.name + '.' + name;
    if (key in o.f) return o.f[key];
    const f = k.file && k.file.fields.find((x) => x.name === name && !(x.access & 8));
    if (f) return f.desc === 'J' ? 0n : f.desc[0] === 'L' || f.desc[0] === '[' ? null : 0;
  }
  throw new Error('no field ' + name + ' on ' + o.cls.name);
}

// field by its Mojang name, resolved per class up the hierarchy like the Java extractors' reflection
function namedField(jvm, o, name) {
  const map = jvm.mappings;
  for (let k = o.cls; k; k = k.superclass) {
    const n = map.named.get(k.name.replace(/\//g, '.'));
    const obf = n && map.field(n, name);
    if (obf) return getField(jvm, o, obf, k);
  }
  return getField(jvm, o, name);
}

const javaError = (jvm, e) => {
  if (!(e instanceof Thrown)) return e;
  const err = new Error('JVM: ' + jvm.describe(e) + (jvm.stubbed ? '\nstubbed: ' + [...jvm.stubbed].join(' ') : ''));
  err.jsStack = e.obj.jsStack;
  return err;
};

function extractLayers(opts) {
  const jvm = createJvm(opts);
  const map = jvm.mappings;
  const named = (o) => map.named.get(o.cls.name.replace(/\//g, '.')) || o.cls.name.replace(/\//g, '.');
  const F = (o, name) => namedField(jvm, o, name);
  const fl = (v) => Number(jvm.javaFloatString(v));
  const num = (v) => (typeof v === 'number' ? v : v && v.v !== undefined ? v.v : Number(v));
  try {
    const LD = 'net.minecraft.client.model.geom.LayerDefinitions';
    const roots = jvm.callStatic(map.cls(LD), map.method(LD, 'createRoots'));
    const bakeSig = map.method('net.minecraft.client.model.geom.builders.LayerDefinition', 'bakeRoot');
    const out = {};
    // ModelPart scale fields arrived in 1.19; earlier dumps have no "s"
    const hasScale = !!map.field('net.minecraft.client.model.geom.ModelPart', 'xScale');
    for (const e of jvm.mapEntriesOf(roots)) {
      const [key, def] = e;
      const root = jvm.call(def, bakeSig);
      const parts = [], ids = new Map();
      const part = (p) => {
        if (ids.has(p)) return ids.get(p);
        const id = parts.length; ids.set(p, id);
        const r = { tw: 1, th: 1 };
        parts.push(r);
        r.p = ['x', 'y', 'z'].map((k) => fl(F(p, k)));
        r.r = ['xRot', 'yRot', 'zRot'].map((k) => fl(F(p, k)));
        if (hasScale) r.s = ['xScale', 'yScale', 'zScale'].map((k) => fl(F(p, k)));
        r.mirror = false;
        r.show = !!F(p, 'visible');
        r.boxes = jvm.toJsArray(F(p, 'cubes')).map((cube) => {
          const quads = [];
          for (const poly of F(cube, 'polygons').a) {
            const nrm = F(poly, 'normal'), normal = ['x', 'y', 'z'].map((k) => fl(F(nrm, k)));
            for (const vert of F(poly, 'vertices').a) {
              const pos = F(vert, 'pos');
              quads.push(...['x', 'y', 'z'].map((k) => fl(F(pos, k))), fl(F(vert, 'u')), fl(F(vert, 'v')), ...normal);
            }
          }
          const x = F(cube, 'minX'), y = F(cube, 'minY'), z = F(cube, 'minZ');
          return [0, 0, x, y, z, F(cube, 'maxX') - x, F(cube, 'maxY') - y, F(cube, 'maxZ') - z, 0, false, quads];
        });
        const children = {}, order = [];
        for (const [k, v] of jvm.mapEntriesOf(F(p, 'children'))) { const i = part(v); children[jvm.str(k)] = i; order.push(i); }
        r.children = order;
        r.namedChildren = children;
        return id;
      };
      const index = part(root);
      out[jvm.str(key)] = { parts, root: index };
    }
    void num; void named; void JObj;
    if (opts.onStubbed && jvm.stubbed) opts.onStubbed([...jvm.stubbed]);
    return out;
  } catch (e) {
    throw javaError(jvm, e);
  }
}

module.exports = { extractLayers, createJvm, getField, namedField, javaError, INERT_NAMED };
