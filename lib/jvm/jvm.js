// Build-time Java virtual machine. Executes the Minecraft jar's own bytecode (model/layer builders, baking,
// Direction, ...) so the build never needs a Java installation, in Node or in a browser. java.base and the few
// library classes the game code reaches (Guava, fastutil, JOML, slf4j) are implemented in JS (lib/jvm/natives).
//
// Value representation: int/short/byte/char/boolean -> JS number (int32), float -> Math.fround number,
// double -> number, long -> BigInt (int64), java.lang.String -> JS string, other objects -> JObj, arrays -> JArray.
// Longs and doubles take two slots on the operand stack and in locals (value, then TOP), exactly like the JVM,
// so dup2/pop2/dup2_x1 need no special cases.
'use strict';
const { parseClass, parseDesc } = require('./classfile');

const TOP = Symbol('top');
const f32 = Math.fround;
const I64 = (v) => BigInt.asIntN(64, v);
const isWide = (d) => d === 'J' || d === 'D';

class JObj { constructor(cls) { this.cls = cls; this.f = Object.create(null); } }
class JArray { constructor(cls, a) { this.cls = cls; this.a = a; } }
// A Java exception travelling through JS frames
class Thrown { constructor(obj) { this.obj = obj; } }

function defaultFor(desc) {
  switch (desc.charCodeAt(0)) {
    case 74: return 0n; // J
    case 76: case 91: return null; // L [
    default: return 0;
  }
}

function newPrimArray(desc, n) {
  switch (desc) {
    case 'Z': case 'B': return new Int8Array(n);
    case 'C': return new Uint16Array(n);
    case 'S': return new Int16Array(n);
    case 'I': return new Int32Array(n);
    case 'F': return new Float32Array(n);
    case 'D': return new Float64Array(n);
    case 'J': return new BigInt64Array(n);
    default: return new Array(n).fill(null);
  }
}

const ATYPE = { 4: 'Z', 5: 'C', 6: 'F', 7: 'D', 8: 'B', 9: 'S', 10: 'I', 11: 'J' };

// Float/double -> int/long like the JVM (NaN 0, saturating)
const toInt = (v) => (v !== v ? 0 : v >= 2147483647 ? 2147483647 : v <= -2147483648 ? -2147483648 : Math.trunc(v) | 0);
const toLong = (v) => (v !== v ? 0n : v >= 9223372036854775807 ? 9223372036854775807n : v <= -9223372036854775808 ? -9223372036854775808n : BigInt(Math.trunc(v)));

class RtClass {
  constructor(jvm, name) {
    this.jvm = jvm; this.name = name;
    this.superclass = null; this.interfaces = [];
    this.file = null; this.native = null;
    this.methods = new Map(); // 'name(desc)' -> method
    this.byName = new Map(); // name -> [method] (native wildcard and lambda lookup)
    this.staticValues = Object.create(null);
    this.state = 0; // 0 new, 1 initializing, 2 initialized, 3 failed
    this.isInterface = false; this.isArray = false; this.elem = null; this.access = 0;
    this.vcache = new Map();
    this.classObject = null;
    this.instanceFieldDescs = null;
  }
  get javaName() { return this.name.replace(/\//g, '.'); }
}

class Jvm {
  // classpath: array of functions (internalName) -> Uint8Array|null
  // natives: array of native modules (see natives/*.js); inert: names whose <clinit> never runs
  constructor({ classpath = [], natives = [], inert = [], log = () => {}, maxSteps = Infinity } = {}) {
    this.classpath = classpath;
    this.classes = new Map();
    this.nativeDefs = new Map();
    this.inert = new Set(inert);
    this.log = log;
    this.steps = 0; this.maxSteps = maxSteps;
    this.identity = new WeakMap(); this.nextIdentity = 0x2f3a1c;
    this.indyCache = new Map();
    this.strings = new Map();
    for (const mod of natives) mod(this);
  }

  // ---- native class registration -------------------------------------------------------------------------
  // def(name, { super, interfaces, abstract, interface, methods: { 'name(desc)': fn(jvm, self?, ...args) | 'name': fn },
  //   statics: {field: value}, clinit(jvm, cls) })
  def(name, spec) {
    const prev = this.nativeDefs.get(name);
    if (prev) {
      Object.assign(prev.methods, spec.methods || {}); Object.assign(prev.statics, spec.statics || {});
      for (const k of ['super', 'interfaces', 'interface', 'abstract', 'clinit', 'fields']) if (spec[k] !== undefined) prev[k] = spec[k];
      return;
    }
    this.nativeDefs.set(name, { methods: {}, statics: {}, ...spec, methods: { ...(spec.methods || {}) }, statics: { ...(spec.statics || {}) } });
  }

  readClassBytes(name) {
    for (const src of this.classpath) { const b = src(name); if (b) return b; }
    return null;
  }

  // ---- loading ---------------------------------------------------------------------------------------------
  cls(name) {
    let c = this.classes.get(name);
    if (c) return c;
    if (name[0] === '[') return this.arrayClass(name);
    c = new RtClass(this, name);
    const bytes = this.readClassBytes(name);
    const nat = this.nativeDefs.get(name);
    if (bytes) {
      this.classes.set(name, c);
      const file = parseClass(bytes);
      c.file = file; c.access = file.access; c.isInterface = !!(file.access & 0x0200);
      if (file.superName) c.superclass = this.cls(file.superName);
      c.interfaces = file.interfaces.map((n) => this.cls(n));
      for (const m of file.methods) {
        const meth = { cls: c, name: m.name, desc: m.desc, access: m.access, file: m, native: null, argSlots: 0 };
        this._prepMethod(meth);
        c.methods.set(m.name + m.desc, meth);
        if (!c.byName.has(m.name)) c.byName.set(m.name, []);
        c.byName.get(m.name).push(meth);
      }
      // a jar class may still get native overrides (e.g. methods touching OpenGL)
      if (nat) this._addNativeMethods(c, nat);
      c.native = nat || null;
      return c;
    }
    if (!nat) return this.autoStub && this.autoStub(name) ? this._stubClass(c) : null;
    this.classes.set(name, c);
    c.native = nat;
    c.isInterface = !!nat.interface;
    c.access = (nat.interface ? 0x0600 : 0) | (nat.abstract ? 0x0400 : 0) | 1;
    const sup = nat.super === undefined ? (name === 'java/lang/Object' || nat.interface ? null : 'java/lang/Object') : nat.super;
    if (sup) c.superclass = this.cls(sup) || this._missing(sup);
    c.interfaces = (nat.interfaces || []).map((n) => this.cls(n) || this._missing(n));
    this._addNativeMethods(c, nat);
    return c;
  }

  // Placeholder for a JDK class the build never really uses (codec plumbing, time formatting...): every method
  // returns a default, or another placeholder for JDK reference types. Recorded in jvm.stubbed.
  _stubClass(c) {
    this.classes.set(c.name, c);
    (this.stubbed || (this.stubbed = new Set())).add(c.name);
    c.superclass = this.cls('java/lang/Object');
    c.access = 1;
    c.stubFallback = (sig) => {
      const p = sig.indexOf('(');
      const desc = sig.slice(p);
      const meth = { cls: c, name: sig.slice(0, p), desc, access: 1, file: null, native: null, argSlots: 0 };
      this._prepMethod(meth);
      const ret = meth.ret;
      meth.native = (jvm, ...args) => {
        if (meth.name === '<init>' || ret === 'V') return undefined;
        if (ret === 'J') return 0n;
        if (ret[0] !== 'L') return ret[0] === '[' ? jvm.newArray(ret.slice(1), 0) : 0;
        const rn = ret.slice(1, -1);
        if (rn === 'java/lang/String') return '';
        const rc = jvm.cls(rn);
        return rc && rc.stubFallback ? new JObj(rc) : null;
      };
      meth.stubStatic = true;
      return meth;
    };
    c.lambdaTarget = (sig) => { const m = c.stubFallback(sig); m.native = ((f) => (jvm, self, ...a) => f(jvm, ...a))(m.native); return m; };
    c.staticValues = new Proxy(Object.create(null), { get: (t, k) => (k in t ? t[k] : typeof k === 'string' ? this._stubStatic(c, k) : undefined) });
    c.state = 2;
    return c;
  }
  _stubStatic(c) { return new JObj(c); }

  _missing(name) { throw this.makeThrown('java/lang/NoClassDefFoundError', name); }

  _addNativeMethods(c, nat) {
    for (const [key, fn] of Object.entries(nat.methods)) {
      const p = key.indexOf('(');
      const name = p < 0 ? key : key.slice(0, p), desc = p < 0 ? null : key.slice(p);
      const meth = { cls: c, name, desc, access: 1 | (fn.isStatic ? 8 : 0), file: null, native: fn, argSlots: 0 };
      if (desc) c.methods.set(key, meth);
      const list = c.byName.get(name) || [];
      // native definitions take precedence over bytecode of the same signature
      c.byName.set(name, [meth, ...list.filter((m) => m.desc !== desc)]);
    }
  }

  _prepMethod(meth) {
    const d = parseDesc(meth.desc);
    meth.args = d.args; meth.ret = d.ret;
    let slots = meth.access & 0x0008 ? 0 : 1;
    for (const a of d.args) slots += isWide(a) ? 2 : 1;
    meth.argSlots = slots;
  }

  arrayClass(name) {
    let c = this.classes.get(name);
    if (c) return c;
    c = new RtClass(this, name);
    c.isArray = true; c.elem = name.slice(1); c.state = 2;
    c.superclass = this.cls('java/lang/Object');
    c.interfaces = ['java/lang/Cloneable', 'java/io/Serializable'].map((n) => this.cls(n)).filter(Boolean);
    this.classes.set(name, c);
    return c;
  }

  loadOrThrow(name) {
    const c = this.cls(name);
    if (!c) throw this.makeThrown('java/lang/NoClassDefFoundError', name);
    return c;
  }

  // ---- initialization --------------------------------------------------------------------------------------
  init(c) {
    if (c.state === 2 || c.state === 1) return c;
    if (c.state === 3) throw this.makeThrown('java/lang/NoClassDefFoundError', 'Could not initialize class ' + c.javaName);
    c.state = 1;
    try {
      if (c.superclass && !c.isInterface) this.init(c.superclass);
      if (c.file) {
        for (const f of c.file.fields) {
          if (!(f.access & 0x0008)) continue;
          c.staticValues[f.name] = f.constantValue ? this._constValue(c, f.constantValue) : defaultFor(f.desc);
        }
      }
      if (c.native) {
        Object.assign(c.staticValues, c.native.statics);
        if (c.native.clinit) c.native.clinit(this, c);
      }
      if (c.file && !this.inert.has(c.name)) {
        const clinit = c.methods.get('<clinit>()V');
        if (clinit && clinit.file) this.invoke(clinit, []);
      }
      c.state = 2;
    } catch (e) {
      c.state = 3;
      if (e instanceof Thrown && !this.isInstance(e.obj, 'java/lang/Error')) {
        const err = this.newObject('java/lang/ExceptionInInitializerError');
        err.f.message = null; err.f.cause = e.obj;
        throw new Thrown(err);
      }
      throw e;
    }
    return c;
  }

  // ---- objects ---------------------------------------------------------------------------------------------
  newObject(name) { return new JObj(typeof name === 'string' ? this.loadOrThrow(name) : name); }

  classOf(v) {
    if (v instanceof JObj || v instanceof JArray) return v.cls;
    if (typeof v === 'string') return this.cls('java/lang/String');
    throw new Error('not a reference: ' + String(v));
  }

  isAssignable(from, to) {
    if (from === to) return true;
    if (to.name === 'java/lang/Object') return true;
    if (from.isArray) {
      if (to.isArray) {
        const a = from.elem, b = to.elem;
        if (a.length === 1 || b.length === 1) return a === b;
        return this.isAssignable(this.cls(a[0] === '[' ? a : a.slice(1, -1)), this.cls(b[0] === '[' ? b : b.slice(1, -1)));
      }
      return to.name === 'java/lang/Cloneable' || to.name === 'java/io/Serializable';
    }
    for (let c = from; c; c = c.superclass) {
      if (c === to) return true;
      for (const i of c.interfaces) if (this.isAssignable(i, to)) return true;
    }
    return false;
  }

  isInstance(v, name) {
    if (v == null) return false;
    const to = typeof name === 'string' ? this.cls(name) : name;
    return !!to && this.isAssignable(this.classOf(v), to);
  }

  identityHash(v) {
    if (typeof v === 'string') return this.stringHash(v);
    let h = this.identity.get(v);
    if (h === undefined) {
      // xorshift sequence: deterministic, spread like HotSpot's identity hashes
      let x = this.nextIdentity; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.nextIdentity = x | 0;
      h = (x >>> 1) & 0x7fffffff;
      this.identity.set(v, h);
    }
    return h;
  }

  stringHash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return h; }

  newArray(desc, n) {
    if (n < 0) throw this.makeThrown('java/lang/NegativeArraySizeException', String(n));
    return new JArray(this.arrayClass('[' + desc), newPrimArray(desc, n));
  }

  // ---- calling into Java -----------------------------------------------------------------------------------
  // jvm.call(obj, 'name(desc)', ...args): virtual dispatch; jvm.callStatic('cls', 'name(desc)', ...args)
  call(self, sig, ...args) {
    if (self == null) throw this.makeThrown('java/lang/NullPointerException', 'call ' + sig);
    const m = this.virtualMethod(this.classOf(self), sig);
    if (!m) throw this.makeThrown('java/lang/AbstractMethodError', this.classOf(self).javaName + '.' + sig);
    return this.invoke(m, [self, ...args]);
  }

  callStatic(owner, sig, ...args) {
    const c = this.init(this.loadOrThrow(owner));
    const m = this.findMethod(c, sig);
    if (!m) throw this.makeThrown('java/lang/NoSuchMethodError', owner + '.' + sig);
    return this.invoke(m, args);
  }

  construct(owner, sig, ...args) {
    const c = this.init(this.loadOrThrow(owner));
    const o = new JObj(c);
    const m = this.findMethod(c, '<init>' + sig);
    if (!m) throw this.makeThrown('java/lang/NoSuchMethodError', owner + '.<init>' + sig);
    const r = this.invoke(m, [o, ...args]);
    return r instanceof JObj || typeof r === 'string' ? r : o;
  }

  findMethod(c, sig) {
    if (c.stubFallback) return c.stubFallback(sig);
    for (let k = c; k; k = k.superclass) {
      const m = k.methods.get(sig) || this._wild(k, sig);
      if (m) return m;
    }
    return this._interfaceMethod(c, sig);
  }

  _wild(c, sig) {
    const p = sig.indexOf('(');
    const list = c.byName.get(sig.slice(0, p));
    if (!list) return null;
    for (const m of list) if (m.desc === null) return m;
    return null;
  }

  _interfaceMethod(c, sig) {
    const seen = new Set(), queue = [];
    for (let k = c; k; k = k.superclass) queue.push(...k.interfaces);
    let abstractFound = null;
    while (queue.length) {
      const i = queue.shift();
      if (seen.has(i)) continue;
      seen.add(i);
      const m = i.methods.get(sig) || this._wild(i, sig);
      if (m) { if (m.native || (m.file && m.file.code)) return m; abstractFound = abstractFound || m; }
      queue.push(...i.interfaces);
    }
    return abstractFound;
  }

  virtualMethod(c, sig) {
    let m = c.vcache.get(sig);
    if (m !== undefined) return m;
    m = null;
    for (let k = c; k && !m; k = k.superclass) {
      const x = k.methods.get(sig) || this._wild(k, sig);
      if (x && !(x.access & 0x0008) && (x.native || (x.file && x.file.code) || k === c)) m = x.native || x.file.code ? x : null;
    }
    if (!m) { const d = this._interfaceMethod(c, sig); if (d && (d.native || (d.file && d.file.code))) m = d; }
    if (!m && c.lambdaTarget) m = c.lambdaTarget(sig);
    c.vcache.set(sig, m);
    return m;
  }

  // Invoke a resolved method; args are JS values (longs as BigInt, one entry per argument, this first)
  invoke(m, args) {
    if (m.native) return m.native(this, ...args);
    if (!m.file || !m.file.code) {
      if (m.access & 0x0100) throw this.makeThrown('java/lang/UnsatisfiedLinkError', m.cls.javaName + '.' + m.name + m.desc);
      throw this.makeThrown('java/lang/AbstractMethodError', m.cls.javaName + '.' + m.name + m.desc);
    }
    const locals = new Array(m.file.maxLocals);
    let li = 0, ai = 0;
    if (!(m.access & 0x0008)) locals[li++] = args[ai++];
    for (const d of m.args) { locals[li++] = args[ai++]; if (isWide(d)) locals[li++] = TOP; }
    return this.exec(m, locals);
  }

  // ---- exceptions ------------------------------------------------------------------------------------------
  makeThrown(name, message) {
    const c = this.cls(name) || this.cls('java/lang/RuntimeException');
    if (c) this.init(c);
    const o = new JObj(c || this.cls('java/lang/Object'));
    o.f.message = message === undefined ? null : message; o.f.cause = null;
    o.jsStack = new Error(name + ': ' + message).stack;
    return new Thrown(o);
  }

  // human-readable frame (deobfuscated when mappings are attached)
  frameName(c, m) {
    const map = this.mappings;
    const cn = map ? map.named.get(c.javaName) || c.javaName : c.javaName;
    let mn = m.name;
    if (map && map.methods.has(cn)) for (const [k, v] of map.methods.get(cn)) if (v.obf === m.name) { mn = k.slice(0, k.indexOf('(')); break; }
    return cn + '.' + mn;
  }

  describe(t) {
    const parts = [];
    for (let o = t instanceof Thrown ? t.obj : t, n = 0; o && n < 8; o = o.f && o.f.cause, n++) {
      parts.push(o.cls.javaName + (o.f && o.f.message != null ? ': ' + o.f.message : '') + (o.frames ? '\n    at ' + o.frames.join('\n    at ') : o.trace ? ' @ ' + o.trace : ''));
    }
    return parts.join('\n  caused by ');
  }

  // ---- constants -------------------------------------------------------------------------------------------
  _constValue(c, i) {
    const e = c.file.cp[i];
    switch (e.tag) {
      case 3: return e.value;
      case 4: return f32(e.value);
      case 5: return e.value;
      case 6: return e.value;
      case 8: return this.intern(c.file.utf(e.ref));
      default: throw new Error('constant tag ' + e.tag);
    }
  }

  intern(s) { return s; }

  classObject(c) {
    if (!c.classObject) {
      const o = new JObj(this.loadOrThrow('java/lang/Class'));
      o.rt = c;
      c.classObject = o;
    }
    return c.classObject;
  }

  // Resolve a constant pool entry for ldc
  ldc(c, i) {
    const cache = c.ldcCache || (c.ldcCache = new Map());
    if (cache.has(i)) return cache.get(i);
    const e = c.file.cp[i];
    let v;
    switch (e.tag) {
      case 7: v = this.classObject(this.loadOrThrow(c.file.utf(e.ref))); break;
      case 16: v = { methodType: c.file.utf(e.ref) }; break;
      case 15: v = this.methodHandle(c, i); break;
      case 17: v = this.condy(c, i); break;
      default: v = this._constValue(c, i);
    }
    cache.set(i, v);
    return v;
  }

  methodHandle(c, i) {
    const e = c.file.cp[i], r = this.memberRef(c, e.ref);
    return { methodHandle: true, kind: e.kind, owner: r.owner, name: r.name, desc: r.desc, itf: c.file.cp[e.ref].tag === 11 };
  }

  memberRef(c, i) {
    const cache = c.refCache || (c.refCache = new Map());
    let r = cache.get(i);
    if (r) return r;
    const e = c.file.cp[i], nt = c.file.cp[e.b];
    r = { owner: c.file.clsName(e.a), name: c.file.utf(nt.a), desc: c.file.utf(nt.b), tag: e.tag };
    if (e.tag === 10 || e.tag === 11) { const d = parseDesc(r.desc); r.args = d.args; r.ret = d.ret; r.sig = r.name + r.desc; }
    cache.set(i, r);
    return r;
  }

  condy() { throw new Error('dynamic constants are not supported'); }

  // Field slot resolution: the declaring class's name keeps shadowed fields apart
  fieldSlot(c, r) {
    if (r.slot) return r.slot;
    const owner = this.loadOrThrow(r.owner);
    let decl = null;
    const search = (k) => {
      for (; k; k = k.superclass) {
        if (k.file && k.file.fields.some((f) => f.name === r.name && f.desc === r.desc)) return k;
        if (k.native && k.native.fields && k.native.fields.includes(r.name)) return k;
        for (const i of k.interfaces) { const x = search(i); if (x) return x; }
      }
      return null;
    };
    decl = search(owner) || owner;
    r.decl = decl;
    r.slot = decl.name + '.' + r.name;
    return r.slot;
  }

  // ---- invokedynamic ---------------------------------------------------------------------------------------
  indy(c, idx, args) {
    const key = c.name + '#' + idx;
    let site = this.indyCache.get(key);
    if (!site) {
      const e = c.file.cp[idx], nt = c.file.cp[e.b];
      const name = c.file.utf(nt.a), desc = c.file.utf(nt.b);
      const bsm = c.file.bootstrap[e.a];
      const mh = this.methodHandle(c, bsm.ref);
      const bargs = bsm.args.map((i) => this.ldc(c, i));
      const boot = this.bootstraps[mh.owner + '.' + mh.name];
      if (!boot) throw new Error('unsupported bootstrap ' + mh.owner + '.' + mh.name);
      site = boot(this, c, name, desc, bargs);
      this.indyCache.set(key, site);
    }
    return site(args);
  }

  // ---- the interpreter -------------------------------------------------------------------------------------
  exec(m, locals) {
    const c = m.cls, file = c.file, code = m.file.code, dv = m.file.codeView, handlers = m.file.handlers;
    const st = new Array(m.file.maxStack + 2);
    let sp = 0, pc = 0, start = 0;
    const jvm = this;
    for (;;) {
      try {
        for (;;) {
          start = pc;
          const op = code[pc++];
          switch (op) {
            case 0x00: break;
            case 0x01: st[sp++] = null; break;
            case 0x02: case 0x03: case 0x04: case 0x05: case 0x06: case 0x07: case 0x08: st[sp++] = op - 3; break;
            case 0x09: case 0x0a: st[sp++] = BigInt(op - 9); st[sp++] = TOP; break;
            case 0x0b: case 0x0c: case 0x0d: st[sp++] = op - 0x0b; break;
            case 0x0e: case 0x0f: st[sp++] = op - 0x0e; st[sp++] = TOP; break;
            case 0x10: st[sp++] = dv.getInt8(pc); pc += 1; break;
            case 0x11: st[sp++] = dv.getInt16(pc); pc += 2; break;
            case 0x12: st[sp++] = jvm.ldc(c, code[pc]); pc += 1; break;
            case 0x13: st[sp++] = jvm.ldc(c, dv.getUint16(pc)); pc += 2; break;
            case 0x14: st[sp++] = jvm._constValue(c, dv.getUint16(pc)); st[sp++] = TOP; pc += 2; break;
            case 0x15: case 0x17: case 0x19: st[sp++] = locals[code[pc++]]; break;
            case 0x16: case 0x18: st[sp++] = locals[code[pc++]]; st[sp++] = TOP; break;
            case 0x1a: case 0x1b: case 0x1c: case 0x1d: st[sp++] = locals[op - 0x1a]; break;
            case 0x1e: case 0x1f: case 0x20: case 0x21: st[sp++] = locals[op - 0x1e]; st[sp++] = TOP; break;
            case 0x22: case 0x23: case 0x24: case 0x25: st[sp++] = locals[op - 0x22]; break;
            case 0x26: case 0x27: case 0x28: case 0x29: st[sp++] = locals[op - 0x26]; st[sp++] = TOP; break;
            case 0x2a: case 0x2b: case 0x2c: case 0x2d: st[sp++] = locals[op - 0x2a]; break;
            case 0x2e: case 0x30: case 0x32: case 0x33: case 0x34: case 0x35: { // iaload faload aaload baload caload saload
              const i = st[--sp], arr = st[--sp];
              if (arr === null) throw jvm.makeThrown('java/lang/NullPointerException', 'array load');
              if (i < 0 || i >= arr.a.length) throw jvm.makeThrown('java/lang/ArrayIndexOutOfBoundsException', 'Index ' + i + ' out of bounds for length ' + arr.a.length);
              st[sp++] = arr.a[i]; break;
            }
            case 0x2f: case 0x31: { // laload daload
              const i = st[--sp], arr = st[--sp];
              if (arr === null) throw jvm.makeThrown('java/lang/NullPointerException', 'array load');
              if (i < 0 || i >= arr.a.length) throw jvm.makeThrown('java/lang/ArrayIndexOutOfBoundsException', 'Index ' + i + ' out of bounds for length ' + arr.a.length);
              st[sp++] = arr.a[i]; st[sp++] = TOP; break;
            }
            case 0x36: case 0x38: case 0x3a: locals[code[pc++]] = st[--sp]; break;
            case 0x37: case 0x39: { const i = code[pc++]; sp--; locals[i] = st[--sp]; locals[i + 1] = TOP; break; }
            case 0x3b: case 0x3c: case 0x3d: case 0x3e: locals[op - 0x3b] = st[--sp]; break;
            case 0x3f: case 0x40: case 0x41: case 0x42: sp--; locals[op - 0x3f] = st[--sp]; locals[op - 0x3f + 1] = TOP; break;
            case 0x43: case 0x44: case 0x45: case 0x46: locals[op - 0x43] = st[--sp]; break;
            case 0x47: case 0x48: case 0x49: case 0x4a: sp--; locals[op - 0x47] = st[--sp]; locals[op - 0x47 + 1] = TOP; break;
            case 0x4b: case 0x4c: case 0x4d: case 0x4e: locals[op - 0x4b] = st[--sp]; break;
            case 0x4f: case 0x51: case 0x53: case 0x54: case 0x55: case 0x56: { // iastore fastore aastore bastore castore sastore
              const v = st[--sp], i = st[--sp], arr = st[--sp];
              if (arr === null) throw jvm.makeThrown('java/lang/NullPointerException', 'array store');
              if (i < 0 || i >= arr.a.length) throw jvm.makeThrown('java/lang/ArrayIndexOutOfBoundsException', 'Index ' + i + ' out of bounds for length ' + arr.a.length);
              if (op === 0x53 && v !== null && !jvm.isAssignable(jvm.classOf(v), jvm._elemClass(arr.cls))) throw jvm.makeThrown('java/lang/ArrayStoreException', jvm.classOf(v).javaName);
              arr.a[i] = v; break;
            }
            case 0x50: case 0x52: { // lastore dastore
              sp--; const v = st[--sp], i = st[--sp], arr = st[--sp];
              if (arr === null) throw jvm.makeThrown('java/lang/NullPointerException', 'array store');
              if (i < 0 || i >= arr.a.length) throw jvm.makeThrown('java/lang/ArrayIndexOutOfBoundsException', 'Index ' + i + ' out of bounds for length ' + arr.a.length);
              arr.a[i] = v; break;
            }
            case 0x57: sp--; break;
            case 0x58: sp -= 2; break;
            case 0x59: st[sp] = st[sp - 1]; sp++; break;
            case 0x5a: { const a = st[sp - 1], b = st[sp - 2]; st[sp - 2] = a; st[sp - 1] = b; st[sp++] = a; break; }
            case 0x5b: { const a = st[sp - 1], b = st[sp - 2], d = st[sp - 3]; st[sp - 3] = a; st[sp - 2] = d; st[sp - 1] = b; st[sp++] = a; break; }
            case 0x5c: { st[sp] = st[sp - 2]; st[sp + 1] = st[sp - 1]; sp += 2; break; }
            case 0x5d: { const a = st[sp - 1], b = st[sp - 2], d = st[sp - 3]; st[sp - 3] = b; st[sp - 2] = a; st[sp - 1] = d; st[sp] = b; st[sp + 1] = a; sp += 2; break; }
            case 0x5e: { const a = st[sp - 1], b = st[sp - 2], d = st[sp - 3], e = st[sp - 4]; st[sp - 4] = b; st[sp - 3] = a; st[sp - 2] = e; st[sp - 1] = d; st[sp] = b; st[sp + 1] = a; sp += 2; break; }
            case 0x5f: { const a = st[sp - 1]; st[sp - 1] = st[sp - 2]; st[sp - 2] = a; break; }
            // int
            case 0x60: { const b = st[--sp]; st[sp - 1] = (st[sp - 1] + b) | 0; break; }
            case 0x64: { const b = st[--sp]; st[sp - 1] = (st[sp - 1] - b) | 0; break; }
            case 0x68: { const b = st[--sp]; st[sp - 1] = Math.imul(st[sp - 1], b); break; }
            case 0x6c: { const b = st[--sp]; if (b === 0) throw jvm.makeThrown('java/lang/ArithmeticException', '/ by zero'); st[sp - 1] = (st[sp - 1] / b) | 0; break; }
            case 0x70: { const b = st[--sp]; if (b === 0) throw jvm.makeThrown('java/lang/ArithmeticException', '/ by zero'); st[sp - 1] = (st[sp - 1] % b) | 0; break; }
            case 0x74: st[sp - 1] = (-st[sp - 1]) | 0; break;
            case 0x78: { const b = st[--sp]; st[sp - 1] = st[sp - 1] << (b & 31); break; }
            case 0x7a: { const b = st[--sp]; st[sp - 1] = st[sp - 1] >> (b & 31); break; }
            case 0x7c: { const b = st[--sp]; st[sp - 1] = (st[sp - 1] >>> (b & 31)) | 0; break; }
            case 0x7e: { const b = st[--sp]; st[sp - 1] &= b; break; }
            case 0x80: { const b = st[--sp]; st[sp - 1] |= b; break; }
            case 0x82: { const b = st[--sp]; st[sp - 1] ^= b; break; }
            // long (value at sp-2, TOP at sp-1)
            case 0x61: { sp--; const b = st[--sp]; st[sp - 2] = I64(st[sp - 2] + b); break; }
            case 0x65: { sp--; const b = st[--sp]; st[sp - 2] = I64(st[sp - 2] - b); break; }
            case 0x69: { sp--; const b = st[--sp]; st[sp - 2] = I64(st[sp - 2] * b); break; }
            case 0x6d: { sp--; const b = st[--sp]; if (b === 0n) throw jvm.makeThrown('java/lang/ArithmeticException', '/ by zero'); st[sp - 2] = I64(st[sp - 2] / b); break; }
            case 0x71: { sp--; const b = st[--sp]; if (b === 0n) throw jvm.makeThrown('java/lang/ArithmeticException', '/ by zero'); st[sp - 2] = I64(st[sp - 2] % b); break; }
            case 0x75: st[sp - 2] = I64(-st[sp - 2]); break;
            case 0x79: { const b = st[--sp]; st[sp - 2] = I64(st[sp - 2] << BigInt(b & 63)); break; }
            case 0x7b: { const b = st[--sp]; st[sp - 2] = st[sp - 2] >> BigInt(b & 63); break; }
            case 0x7d: { const b = st[--sp]; st[sp - 2] = I64(BigInt.asUintN(64, st[sp - 2]) >> BigInt(b & 63)); break; }
            case 0x7f: { sp--; const b = st[--sp]; st[sp - 2] &= b; break; }
            case 0x81: { sp--; const b = st[--sp]; st[sp - 2] |= b; break; }
            case 0x83: { sp--; const b = st[--sp]; st[sp - 2] ^= b; break; }
            // float
            case 0x62: { const b = st[--sp]; st[sp - 1] = f32(st[sp - 1] + b); break; }
            case 0x66: { const b = st[--sp]; st[sp - 1] = f32(st[sp - 1] - b); break; }
            case 0x6a: { const b = st[--sp]; st[sp - 1] = f32(st[sp - 1] * b); break; }
            case 0x6e: { const b = st[--sp]; st[sp - 1] = f32(st[sp - 1] / b); break; }
            case 0x72: { const b = st[--sp]; st[sp - 1] = f32(st[sp - 1] % b); break; }
            case 0x76: st[sp - 1] = -st[sp - 1]; break;
            // double
            case 0x63: { sp--; const b = st[--sp]; st[sp - 2] = st[sp - 2] + b; break; }
            case 0x67: { sp--; const b = st[--sp]; st[sp - 2] = st[sp - 2] - b; break; }
            case 0x6b: { sp--; const b = st[--sp]; st[sp - 2] = st[sp - 2] * b; break; }
            case 0x6f: { sp--; const b = st[--sp]; st[sp - 2] = st[sp - 2] / b; break; }
            case 0x73: { sp--; const b = st[--sp]; st[sp - 2] = st[sp - 2] % b; break; }
            case 0x77: st[sp - 2] = -st[sp - 2]; break;
            case 0x84: { const i = code[pc], k = dv.getInt8(pc + 1); pc += 2; locals[i] = (locals[i] + k) | 0; break; }
            // conversions
            case 0x85: st[sp - 1] = BigInt(st[sp - 1]); st[sp++] = TOP; break; // i2l
            case 0x86: st[sp - 1] = f32(st[sp - 1]); break; // i2f
            case 0x87: st[sp++] = TOP; break; // i2d
            case 0x88: sp--; st[sp - 1] = Number(BigInt.asIntN(32, st[sp - 1])); break; // l2i
            case 0x89: sp--; st[sp - 1] = f32(Number(st[sp - 1])); break; // l2f
            case 0x8a: st[sp - 2] = Number(st[sp - 2]); break; // l2d
            case 0x8b: st[sp - 1] = toInt(st[sp - 1]); break; // f2i
            case 0x8c: st[sp - 1] = toLong(st[sp - 1]); st[sp++] = TOP; break; // f2l
            case 0x8d: st[sp++] = TOP; break; // f2d
            case 0x8e: sp--; st[sp - 1] = toInt(st[sp - 1]); break; // d2i
            case 0x8f: st[sp - 2] = toLong(st[sp - 2]); break; // d2l
            case 0x90: sp--; st[sp - 1] = f32(st[sp - 1]); break; // d2f
            case 0x91: st[sp - 1] = (st[sp - 1] << 24) >> 24; break;
            case 0x92: st[sp - 1] = st[sp - 1] & 0xffff; break;
            case 0x93: st[sp - 1] = (st[sp - 1] << 16) >> 16; break;
            case 0x94: { sp--; const b = st[--sp]; sp--; const a = st[sp - 1]; st[sp - 1] = a > b ? 1 : a < b ? -1 : 0; break; } // lcmp
            case 0x95: case 0x96: { const b = st[--sp], a = st[sp - 1]; st[sp - 1] = a > b ? 1 : a < b ? -1 : a === b ? 0 : op === 0x96 ? 1 : -1; break; }
            case 0x97: case 0x98: { sp--; const b = st[--sp]; sp--; const a = st[sp - 1]; st[sp - 1] = a > b ? 1 : a < b ? -1 : a === b ? 0 : op === 0x98 ? 1 : -1; break; }
            case 0x99: { const o = dv.getInt16(pc); pc += 2; if (st[--sp] === 0) pc = start + o; break; }
            case 0x9a: { const o = dv.getInt16(pc); pc += 2; if (st[--sp] !== 0) pc = start + o; break; }
            case 0x9b: { const o = dv.getInt16(pc); pc += 2; if (st[--sp] < 0) pc = start + o; break; }
            case 0x9c: { const o = dv.getInt16(pc); pc += 2; if (st[--sp] >= 0) pc = start + o; break; }
            case 0x9d: { const o = dv.getInt16(pc); pc += 2; if (st[--sp] > 0) pc = start + o; break; }
            case 0x9e: { const o = dv.getInt16(pc); pc += 2; if (st[--sp] <= 0) pc = start + o; break; }
            case 0x9f: { const o = dv.getInt16(pc); pc += 2; const b = st[--sp], a = st[--sp]; if (a === b) pc = start + o; break; }
            case 0xa0: { const o = dv.getInt16(pc); pc += 2; const b = st[--sp], a = st[--sp]; if (a !== b) pc = start + o; break; }
            case 0xa1: { const o = dv.getInt16(pc); pc += 2; const b = st[--sp], a = st[--sp]; if (a < b) pc = start + o; break; }
            case 0xa2: { const o = dv.getInt16(pc); pc += 2; const b = st[--sp], a = st[--sp]; if (a >= b) pc = start + o; break; }
            case 0xa3: { const o = dv.getInt16(pc); pc += 2; const b = st[--sp], a = st[--sp]; if (a > b) pc = start + o; break; }
            case 0xa4: { const o = dv.getInt16(pc); pc += 2; const b = st[--sp], a = st[--sp]; if (a <= b) pc = start + o; break; }
            case 0xa5: { const o = dv.getInt16(pc); pc += 2; const b = st[--sp], a = st[--sp]; if (a === b) pc = start + o; break; }
            case 0xa6: { const o = dv.getInt16(pc); pc += 2; const b = st[--sp], a = st[--sp]; if (a !== b) pc = start + o; break; }
            case 0xa7: pc = start + dv.getInt16(pc); break;
            case 0xc8: pc = start + dv.getInt32(pc); break;
            case 0xaa: {
              pc = (pc + 3) & ~3;
              const def = dv.getInt32(pc), lo = dv.getInt32(pc + 4), hi = dv.getInt32(pc + 8), v = st[--sp];
              pc = v < lo || v > hi ? start + def : start + dv.getInt32(pc + 12 + (v - lo) * 4);
              break;
            }
            case 0xab: {
              pc = (pc + 3) & ~3;
              const def = dv.getInt32(pc), n = dv.getInt32(pc + 4), v = st[--sp];
              let target = start + def;
              for (let i = 0, q = pc + 8; i < n; i++, q += 8) if (dv.getInt32(q) === v) { target = start + dv.getInt32(q + 4); break; }
              pc = target;
              break;
            }
            case 0xac: case 0xae: case 0xb0: return st[sp - 1];
            case 0xad: case 0xaf: return st[sp - 2];
            case 0xb1: return undefined;
            case 0xb2: { // getstatic
              const r = jvm.memberRef(c, dv.getUint16(pc)); pc += 2;
              const holder = r.holder || jvm._staticHolder(r);
              const v = holder.staticValues[r.name];
              st[sp++] = v === undefined ? defaultFor(r.desc) : v;
              if (isWide(r.desc)) st[sp++] = TOP;
              break;
            }
            case 0xb3: { // putstatic
              const r = jvm.memberRef(c, dv.getUint16(pc)); pc += 2;
              const holder = r.holder || jvm._staticHolder(r);
              if (isWide(r.desc)) sp--;
              holder.staticValues[r.name] = st[--sp];
              break;
            }
            case 0xb4: { // getfield
              const r = jvm.memberRef(c, dv.getUint16(pc)); pc += 2;
              const o = st[--sp];
              if (o === null) throw jvm.makeThrown('java/lang/NullPointerException', 'Cannot read field "' + r.name + '"');
              const key = r.slot || jvm.fieldSlot(c, r);
              const v = o.f[key];
              st[sp++] = v === undefined ? defaultFor(r.desc) : v;
              if (isWide(r.desc)) st[sp++] = TOP;
              break;
            }
            case 0xb5: { // putfield
              const r = jvm.memberRef(c, dv.getUint16(pc)); pc += 2;
              if (isWide(r.desc)) sp--;
              const v = st[--sp], o = st[--sp];
              if (o === null) throw jvm.makeThrown('java/lang/NullPointerException', 'Cannot assign field "' + r.name + '"');
              o.f[r.slot || jvm.fieldSlot(c, r)] = v;
              break;
            }
            case 0xb6: case 0xb7: case 0xb8: case 0xb9: { // invoke*
              const r = jvm.memberRef(c, dv.getUint16(pc)); pc += op === 0xb9 ? 4 : 2;
              const n = r.args.length, args = new Array(n + (op === 0xb8 ? 0 : 1));
              for (let i = n - 1; i >= 0; i--) { if (isWide(r.args[i])) sp--; args[i + (op === 0xb8 ? 0 : 1)] = st[--sp]; }
              let target;
              if (op === 0xb8) {
                target = r.target || jvm._resolveStatic(r);
              } else {
                const self = st[--sp];
                args[0] = self;
                if (self === null) throw jvm.makeThrown('java/lang/NullPointerException', 'Cannot invoke "' + r.owner.replace(/\//g, '.') + '.' + r.name + '()"');
                if (op === 0xb7) target = r.target || jvm._resolveSpecial(c, r);
                else {
                  target = jvm.virtualMethod(jvm.classOf(self), r.sig);
                  if (!target) throw jvm.makeThrown('java/lang/AbstractMethodError', jvm.classOf(self).javaName + '.' + r.sig);
                }
              }
              let v;
              if (op === 0xb7 && r.name === '<init>' && r.owner === 'java/lang/String') {
                v = jvm._stringCtor(r.desc, args);
                const placeholder = args[0];
                for (let i = 0; i < sp; i++) if (st[i] === placeholder) st[i] = v;
                for (let i = 0; i < locals.length; i++) if (locals[i] === placeholder) locals[i] = v;
                break;
              }
              v = jvm.invoke(target, args);
              if (r.ret !== 'V') { st[sp++] = v; if (isWide(r.ret)) st[sp++] = TOP; }
              break;
            }
            case 0xba: { // invokedynamic
              const idx = dv.getUint16(pc); pc += 4;
              const e = file.cp[idx], nt = file.cp[e.b];
              const desc = file.utf(nt.b), d = c.indyDesc || (c.indyDesc = new Map());
              let pd = d.get(idx);
              if (!pd) { pd = parseDesc(desc); d.set(idx, pd); }
              const args = new Array(pd.args.length);
              for (let i = pd.args.length - 1; i >= 0; i--) { if (isWide(pd.args[i])) sp--; args[i] = st[--sp]; }
              const v = jvm.indy(c, idx, args);
              if (pd.ret !== 'V') { st[sp++] = v; if (isWide(pd.ret)) st[sp++] = TOP; }
              break;
            }
            case 0xbb: { // new
              const name = file.clsName(dv.getUint16(pc)); pc += 2;
              const k = jvm.init(jvm.loadOrThrow(name));
              if (k.access & 0x0600) throw jvm.makeThrown('java/lang/InstantiationError', k.javaName);
              st[sp++] = new JObj(k);
              break;
            }
            case 0xbc: { const t = ATYPE[code[pc++]]; st[sp - 1] = jvm.newArray(t, st[sp - 1]); break; }
            case 0xbd: {
              const name = file.clsName(dv.getUint16(pc)); pc += 2;
              st[sp - 1] = jvm.newArray(name[0] === '[' ? name : 'L' + name + ';', st[sp - 1]);
              break;
            }
            case 0xbe: { const a = st[sp - 1]; if (a === null) throw jvm.makeThrown('java/lang/NullPointerException', 'arraylength'); st[sp - 1] = a.a.length; break; }
            case 0xbf: { const t = st[--sp]; if (t === null) throw jvm.makeThrown('java/lang/NullPointerException', 'throw null'); throw new Thrown(t); }
            case 0xc0: { // checkcast
              const name = file.clsName(dv.getUint16(pc)); pc += 2;
              const v = st[sp - 1];
              if (v !== null && !jvm.isAssignable(jvm.classOf(v), jvm.loadOrThrow(name))) throw jvm.makeThrown('java/lang/ClassCastException', 'class ' + jvm.classOf(v).javaName + ' cannot be cast to class ' + name.replace(/\//g, '.'));
              break;
            }
            case 0xc1: { // instanceof
              const name = file.clsName(dv.getUint16(pc)); pc += 2;
              const v = st[sp - 1];
              st[sp - 1] = v !== null && jvm.isAssignable(jvm.classOf(v), jvm.loadOrThrow(name)) ? 1 : 0;
              break;
            }
            case 0xc2: case 0xc3: { const v = st[--sp]; if (v === null) throw jvm.makeThrown('java/lang/NullPointerException', 'monitor'); break; }
            case 0xc4: { // wide
              const op2 = code[pc], i = dv.getUint16(pc + 1);
              pc += 3;
              if (op2 === 0x84) { locals[i] = (locals[i] + dv.getInt16(pc)) | 0; pc += 2; }
              else if (op2 >= 0x15 && op2 <= 0x19) { st[sp++] = locals[i]; if (op2 === 0x16 || op2 === 0x18) st[sp++] = TOP; }
              else if (op2 >= 0x36 && op2 <= 0x3a) { if (op2 === 0x37 || op2 === 0x39) { sp--; locals[i] = st[--sp]; locals[i + 1] = TOP; } else locals[i] = st[--sp]; }
              else throw new Error('wide ' + op2);
              break;
            }
            case 0xc5: { // multianewarray
              const name = file.clsName(dv.getUint16(pc)), dims = code[pc + 2]; pc += 3;
              const sizes = new Array(dims);
              for (let i = dims - 1; i >= 0; i--) sizes[i] = st[--sp];
              const mk = (desc, j) => {
                const arr = jvm.newArray(desc.slice(1), sizes[j]);
                if (j + 1 < dims) for (let k = 0; k < sizes[j]; k++) arr.a[k] = mk(desc.slice(1), j + 1);
                return arr;
              };
              st[sp++] = mk(name, 0);
              break;
            }
            case 0xc6: { const o = dv.getInt16(pc); pc += 2; if (st[--sp] === null) pc = start + o; break; }
            case 0xc7: { const o = dv.getInt16(pc); pc += 2; if (st[--sp] !== null) pc = start + o; break; }
            default: throw new Error('opcode 0x' + op.toString(16) + ' in ' + c.name + '.' + m.name + m.desc + ' @' + start);
          }
        }
      } catch (e) {
        if (!(e instanceof Thrown)) {
          if (e instanceof RangeError && /call stack/.test(e.message)) e = jvm.makeThrown('java/lang/StackOverflowError', null);
          else { if (!e.jvmFrame) { e.jvmFrame = true; e.message += '\n  at ' + jvm.frameName(c, m) + m.desc + ' @' + start; } else if (e.message.length < 6000) e.message += '\n  at ' + jvm.frameName(c, m) + ' @' + start; throw e; }
        }
        let h = null;
        for (const x of handlers) {
          if (start >= x.start && start < x.end && (x.type === null || jvm.isInstance(e.obj, x.type))) { h = x; break; }
        }
        if (!h) {
          const fr = jvm.frameName(c, m) + ' @' + start;
          if (!e.obj.trace) e.obj.trace = fr;
          (e.obj.frames || (e.obj.frames = [])).length < 40 && e.obj.frames.push(fr);
          throw e;
        }
        sp = 0; st[sp++] = e.obj; pc = h.handler;
      }
    }
  }

  _elemClass(arrCls) { const e = arrCls.elem; return this.loadOrThrow(e[0] === '[' ? e : e[0] === 'L' ? e.slice(1, -1) : 'java/lang/Object'); }

  _staticHolder(r) {
    const owner = this.loadOrThrow(r.owner);
    let decl = null;
    const search = (k) => {
      for (; k; k = k.superclass) {
        if (k.file && k.file.fields.some((f) => f.name === r.name && f.desc === r.desc && (f.access & 0x0008))) return k;
        if (k.native && k.native.statics && r.name in k.native.statics) return k;
        for (const i of k.interfaces) { const x = search(i); if (x) return x; }
      }
      return null;
    };
    decl = search(owner) || owner;
    this.init(decl);
    if (decl.state === 2) r.holder = decl;
    return decl;
  }

  _resolveStatic(r) {
    const owner = this.init(this.loadOrThrow(r.owner));
    const m = this.findMethod(owner, r.sig);
    if (!m) throw this.makeThrown('java/lang/NoSuchMethodError', r.owner + '.' + r.sig);
    if (m.cls !== owner) this.init(m.cls);
    if (owner.state === 2 && m.cls.state === 2) r.target = m;
    return m;
  }

  _resolveSpecial(c, r) {
    const owner = this.loadOrThrow(r.owner);
    let m;
    if (r.name !== '<init>' && owner !== c && !owner.isInterface && this.isAssignable(c, owner)) {
      // super.m(): start at the named superclass
      m = this.findMethod(owner, r.sig);
    } else m = owner.methods.get(r.sig) || this.findMethod(owner, r.sig);
    if (!m) throw this.makeThrown('java/lang/NoSuchMethodError', r.owner + '.' + r.sig);
    r.target = m;
    return m;
  }

  _stringCtor(desc, args) {
    const s = this.natString;
    return s.construct(this, desc, args.slice(1));
  }
}

module.exports = { Jvm, JObj, JArray, Thrown, TOP, defaultFor, parseDesc };
