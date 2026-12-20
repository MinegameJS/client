// Pre-1.17 native entity models without Java: constructs each model class named in model-specs.json with the
// client's own bytecode and dumps the resulting ModelParts like tools/port-1.15.2/ExtractModels.java did.
'use strict';
const { createJvm, getField, namedField, javaError } = require('./extract-layers');

function extractModels(opts, specs) {
  const jvm = createJvm(opts);
  const map = jvm.mappings;
  const F = (o, name) => namedField(jvm, o, name);
  const fl = (v) => Number(jvm.javaFloatString(v));
  const boxed = (v) => (v && v.cls ? jvm.unbox(v, 'F') : v);
  const models = {}, errors = {};
  for (const [key, s] of Object.entries(specs)) {
    try {
      const owner = map.cls(s.class);
      const desc = s.descriptor.replace(/L([^;]+);/g, (m, n) => 'L' + map.cls(n.replace(/\//g, '.')) + ';');
      const types = [...desc.slice(1, desc.indexOf(')')).matchAll(/\[*(?:L[^;]+;|[ZBCSIJFD])/g)].map((m) => m[0]);
      const args = types.map((t, i) => {
        const j = s.args[i];
        if (j === null) return null;
        if (t === 'Z') return typeof j === 'boolean' ? (j ? 1 : 0) : j !== 0 ? 1 : 0;
        if (t === 'F') return Math.fround(j);
        if (t === 'J') return BigInt(j);
        return t === 'I' ? j | 0 : j;
      });
      const model = jvm.construct(owner, desc, ...args);
      const parts = [], ids = new Map();
      const part = (p) => {
        if (p === null) return null;
        if (ids.has(p)) return ids.get(p);
        const id = parts.length; ids.set(p, id);
        const r = {};
        parts.push(r);
        r.tw = fl(F(p, 'xTexSize')); r.th = fl(F(p, 'yTexSize'));
        r.p = ['x', 'y', 'z'].map((k) => fl(F(p, k)));
        r.r = ['xRot', 'yRot', 'zRot'].map((k) => fl(F(p, k)));
        r.mirror = !!F(p, 'mirror');
        r.show = !!F(p, 'visible');
        r.boxes = jvm.toJsArray(F(p, 'cubes')).map((cube) => {
          const quads = [];
          for (const poly of F(cube, 'polygons').a) {
            if (poly === null) continue;
            const nrm = F(poly, 'normal'), normal = ['x', 'y', 'z'].map((k) => fl(F(nrm, k)));
            for (const vert of F(poly, 'vertices').a) {
              const pos = F(vert, 'pos');
              quads.push(...['x', 'y', 'z'].map((k) => fl(F(pos, k))), fl(F(vert, 'u')), fl(F(vert, 'v')), ...normal);
            }
          }
          const x = F(cube, 'minX'), y = F(cube, 'minY'), z = F(cube, 'minZ');
          const f32 = Math.fround;
          return [0, 0, fl(x), fl(y), fl(z), fl(f32(F(cube, 'maxX') - x)), fl(f32(F(cube, 'maxY') - y)), fl(f32(F(cube, 'maxZ') - z)), 0, false, quads];
        });
        r.children = jvm.toJsArray(F(p, 'children')).map(part);
        return id;
      };
      const fields = [];
      for (const q of s.fields) {
        // the declared owner's field first (fields of the same Mojang name can exist at several levels)
        const declOwner = map.cls(q.owner);
        const obf = map.field(q.owner, q.name);
        let val;
        let k = model.cls;
        while (k && k.name !== declOwner) k = k.superclass;
        if (k && obf) val = getField(jvm, model, obf, k);
        else val = F(model, q.name);
        if (q.index !== undefined) val = jvm.call(val, 'get(I)Ljava/lang/Object;', q.index);
        if (q.children) for (const c of q.children) val = jvm.call(F(val, 'children'), 'get(I)Ljava/lang/Object;', c);
        if (val !== null && (val.list !== undefined || jvm.isInstance(val, 'java/lang/Iterable'))) fields.push(jvm.toJsArray(val).map(part));
        else if (val !== null && val.cls && val.cls.isArray) fields.push(Array.from(val.a).map(part));
        else fields.push(part(val));
      }
      const nums = [];
      try { nums.push(fl(boxed(F(model, 'yHeadOffset')))); nums.push(fl(boxed(F(model, 'zHeadOffset')))); } catch (e) { if (!/no field/.test(e.message)) throw e; }
      models[key] = { fields, parts, nums, nativeClass: s.class };
    } catch (e) {
      const err = javaError(jvm, e);
      errors[key] = err.message;
      if (opts.strict) throw err;
    }
  }
  return { models, errors };
}

module.exports = { extractModels };
