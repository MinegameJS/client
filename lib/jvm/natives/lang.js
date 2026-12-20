// java.lang (and java.lang.invoke bootstraps) for the build-time JVM.
'use strict';
const { JObj, JArray, Thrown, parseDesc } = require('../jvm');

const f32 = Math.fround;
const fbuf = new DataView(new ArrayBuffer(8));
const floatBits = (v) => { fbuf.setFloat32(0, v); return fbuf.getInt32(0); };
const doubleBits = (v) => { fbuf.setFloat64(0, v); return fbuf.getBigInt64(0); };

// Java's Float/Double.toString (JDK 19+: shortest digits that round-trip, then Java's layout rules)
function javaDigits(v, float) {
  if (v !== v) return 'NaN';
  if (v === Infinity) return 'Infinity';
  if (v === -Infinity) return '-Infinity';
  if (v === 0) return 1 / v < 0 ? '-0.0' : '0.0';
  let digits, exp;
  if (float) {
    for (let p = 1; p <= 9; p++) {
      const s = v.toExponential(p - 1);
      if (f32(Number(s)) === v) { [digits, exp] = s.split('e'); break; }
    }
  } else [digits, exp] = v.toExponential().split('e');
  const neg = digits[0] === '-';
  let d = digits.replace('-', '').replace('.', '');
  d = d.replace(/0+$/, '') || '0';
  const e = Number(exp);
  const abs = Math.abs(v);
  let out;
  if (abs >= 1e-3 && abs < 1e7) {
    if (e >= 0) {
      const intPart = d.slice(0, e + 1).padEnd(e + 1, '0');
      const frac = d.slice(e + 1) || '0';
      out = intPart + '.' + frac;
    } else out = '0.' + '0'.repeat(-e - 1) + d;
  } else out = d[0] + '.' + (d.slice(1) || '0') + 'E' + e;
  return (neg ? '-' : '') + out;
}

function install(jvm) {
  const def = (n, s) => jvm.def(n, s);
  const S = (fn) => { fn.isStatic = true; return fn; };
  const str = (v) => jvm.str(v);

  // ---- helpers on the JVM ----------------------------------------------------------------------------------
  jvm.str = (v) => {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'string') return v;
    return jvm.call(v, 'toString()Ljava/lang/String;');
  };
  jvm.jequals = (a, b) => {
    if (a === b) return true;
    if (a === null || b === null) return false;
    if (typeof a === 'string') return false;
    return !!jvm.call(a, 'equals(Ljava/lang/Object;)Z', b);
  };
  jvm.jhash = (a) => {
    if (a === null) return 0;
    if (typeof a === 'string') return jvm.stringHash(a);
    return jvm.call(a, 'hashCode()I');
  };
  jvm.box = (desc, v) => {
    switch (desc) {
      case 'I': return jvm.callStatic('java/lang/Integer', 'valueOf(I)Ljava/lang/Integer;', v);
      case 'J': return jvm.callStatic('java/lang/Long', 'valueOf(J)Ljava/lang/Long;', v);
      case 'F': return jvm.callStatic('java/lang/Float', 'valueOf(F)Ljava/lang/Float;', v);
      case 'D': return jvm.callStatic('java/lang/Double', 'valueOf(D)Ljava/lang/Double;', v);
      case 'Z': return jvm.callStatic('java/lang/Boolean', 'valueOf(Z)Ljava/lang/Boolean;', v);
      case 'C': return jvm.callStatic('java/lang/Character', 'valueOf(C)Ljava/lang/Character;', v);
      case 'S': return jvm.callStatic('java/lang/Short', 'valueOf(S)Ljava/lang/Short;', v);
      case 'B': return jvm.callStatic('java/lang/Byte', 'valueOf(B)Ljava/lang/Byte;', v);
      default: return v;
    }
  };
  jvm.unbox = (o, desc) => {
    if (o === null) throw jvm.makeThrown('java/lang/NullPointerException', 'unboxing null');
    const v = o.v;
    switch (desc) {
      case 'J': return typeof v === 'bigint' ? v : BigInt(Math.trunc(v));
      case 'F': return f32(typeof v === 'bigint' ? Number(v) : v);
      case 'D': return typeof v === 'bigint' ? Number(v) : v;
      case 'I': case 'S': case 'B': case 'C': case 'Z': return typeof v === 'bigint' ? Number(BigInt.asIntN(32, v)) : v;
      default: return o;
    }
  };
  jvm.javaFloatString = (v) => javaDigits(v, true);
  jvm.javaDoubleString = (v) => javaDigits(v, false);
  jvm.jstrings = (arr) => arr.a.map((s) => s);
  jvm.stringArray = (list) => { const a = jvm.newArray('Ljava/lang/String;', list.length); list.forEach((s, i) => { a.a[i] = s; }); return a; };

  // ---- Object ----------------------------------------------------------------------------------------------
  def('java/lang/Object', {
    super: null,
    methods: {
      '<init>()V': () => undefined,
      'hashCode()I': (j, self) => jvm.identityHash(self),
      'equals(Ljava/lang/Object;)Z': (j, self, o) => (self === o ? 1 : 0),
      'toString()Ljava/lang/String;': (j, self) => jvm.classOf(self).javaName + '@' + (jvm.call(self, 'hashCode()I') >>> 0).toString(16),
      'getClass()Ljava/lang/Class;': (j, self) => jvm.classObject(jvm.classOf(self)),
      'clone()Ljava/lang/Object;': (j, self) => {
        if (self instanceof JArray) return new JArray(self.cls, self.a.slice());
        if (!jvm.isInstance(self, 'java/lang/Cloneable')) throw jvm.makeThrown('java/lang/CloneNotSupportedException', jvm.classOf(self).javaName);
        const o = new JObj(self.cls); Object.assign(o.f, self.f);
        for (const k of Object.keys(self)) if (k !== 'cls' && k !== 'f') o[k] = cloneNative(self[k]);
        return o;
      },
      'notify()V': () => undefined, 'notifyAll()V': () => undefined, 'wait()V': () => undefined, 'wait(J)V': () => undefined,
      'finalize()V': () => undefined,
    },
  });
  const cloneNative = (v) => (Array.isArray(v) ? v.slice() : v instanceof Map ? new Map(v) : v instanceof Set ? new Set(v) : v);

  for (const n of ['java/lang/Cloneable', 'java/io/Serializable', 'java/lang/Runnable', 'java/lang/AutoCloseable', 'java/io/Closeable',
    'java/lang/Comparable', 'java/lang/CharSequence', 'java/lang/Iterable', 'java/lang/reflect/Type', 'java/lang/constant/Constable',
    'java/lang/constant/ConstantDesc', 'java/lang/reflect/AnnotatedElement', 'java/lang/reflect/GenericDeclaration', 'java/lang/Appendable',
    'java/lang/invoke/TypeDescriptor', 'java/lang/invoke/TypeDescriptor$OfField']) def(n, { interface: true, methods: {} });
  def('java/lang/Iterable', { interface: true, methods: {
    'forEach(Ljava/util/function/Consumer;)V': (j, self, fn) => { const it = jvm.call(self, 'iterator()Ljava/util/Iterator;'); while (jvm.call(it, 'hasNext()Z')) jvm.call(fn, 'accept(Ljava/lang/Object;)V', jvm.call(it, 'next()Ljava/lang/Object;')); },
    'spliterator()Ljava/util/Spliterator;': (j, self) => jvm.makeSpliterator(self),
  } });
  def('java/lang/Comparable', { interface: true, methods: {} });

  // ---- String ----------------------------------------------------------------------------------------------
  const charsOf = (arr, off = 0, n = arr.a.length - off) => { let s = ''; for (let i = off; i < off + n; i++) s += String.fromCharCode(arr.a[i]); return s; };
  jvm.natString = {
    construct(j, desc, a) {
      switch (desc) {
        case '()V': return '';
        case '(Ljava/lang/String;)V': return a[0];
        case '([C)V': return charsOf(a[0]);
        case '([CII)V': return charsOf(a[0], a[1], a[2]);
        case '([B)V': case '([BLjava/nio/charset/Charset;)V': case '([BLjava/lang/String;)V': return new TextDecoder().decode(Uint8Array.from(a[0].a, (x) => x & 255));
        case '([BII)V': case '([BIILjava/nio/charset/Charset;)V': return new TextDecoder().decode(Uint8Array.from(a[0].a.slice(a[1], a[1] + a[2]), (x) => x & 255));
        case '(Ljava/lang/StringBuilder;)V': case '(Ljava/lang/StringBuffer;)V': return a[0].sb;
        default: throw new Error('String constructor ' + desc);
      }
    },
  };
  const cmp = (a, b) => { const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) { const d = a.charCodeAt(i) - b.charCodeAt(i); if (d) return d; } return a.length - b.length; };
  const lower = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const upper = (s) => s.replace(/[a-z]/g, (c) => c.toUpperCase());
  def('java/lang/String', {
    interfaces: ['java/io/Serializable', 'java/lang/Comparable', 'java/lang/CharSequence', 'java/lang/constant/Constable', 'java/lang/constant/ConstantDesc'],
    statics: {},
    methods: {
      'length()I': (j, s) => s.length,
      'isEmpty()Z': (j, s) => (s.length === 0 ? 1 : 0),
      'isBlank()Z': (j, s) => (s.trim().length === 0 ? 1 : 0),
      'charAt(I)C': (j, s, i) => { if (i < 0 || i >= s.length) throw jvm.makeThrown('java/lang/StringIndexOutOfBoundsException', 'index ' + i + ', length ' + s.length); return s.charCodeAt(i); },
      'codePointAt(I)I': (j, s, i) => s.codePointAt(i),
      'equals(Ljava/lang/Object;)Z': (j, s, o) => (s === o ? 1 : 0),
      'equalsIgnoreCase(Ljava/lang/String;)Z': (j, s, o) => (o !== null && lower(s) === lower(o) ? 1 : 0),
      'hashCode()I': (j, s) => jvm.stringHash(s),
      'toString()Ljava/lang/String;': (j, s) => s,
      'intern()Ljava/lang/String;': (j, s) => s,
      'compareTo(Ljava/lang/String;)I': (j, s, o) => cmp(s, o),
      'compareTo(Ljava/lang/Object;)I': (j, s, o) => cmp(s, o),
      'compareToIgnoreCase(Ljava/lang/String;)I': (j, s, o) => cmp(lower(upper(s)), lower(upper(o))),
      'substring(I)Ljava/lang/String;': (j, s, a) => { if (a < 0 || a > s.length) throw jvm.makeThrown('java/lang/StringIndexOutOfBoundsException', 'begin ' + a); return s.slice(a); },
      'substring(II)Ljava/lang/String;': (j, s, a, b) => { if (a < 0 || b > s.length || a > b) throw jvm.makeThrown('java/lang/StringIndexOutOfBoundsException', 'begin ' + a + ', end ' + b + ', length ' + s.length); return s.slice(a, b); },
      'subSequence(II)Ljava/lang/CharSequence;': (j, s, a, b) => s.slice(a, b),
      'indexOf(I)I': (j, s, c) => s.indexOf(String.fromCodePoint(c)),
      'indexOf(II)I': (j, s, c, from) => s.indexOf(String.fromCodePoint(c), Math.max(0, from)),
      'indexOf(Ljava/lang/String;)I': (j, s, t) => s.indexOf(t),
      'indexOf(Ljava/lang/String;I)I': (j, s, t, from) => s.indexOf(t, Math.max(0, from)),
      'lastIndexOf(I)I': (j, s, c) => s.lastIndexOf(String.fromCodePoint(c)),
      'lastIndexOf(Ljava/lang/String;)I': (j, s, t) => s.lastIndexOf(t),
      'lastIndexOf(II)I': (j, s, c, from) => (from < 0 ? -1 : s.lastIndexOf(String.fromCodePoint(c), from)),
      'contains(Ljava/lang/CharSequence;)Z': (j, s, t) => (s.includes(str(t)) ? 1 : 0),
      'startsWith(Ljava/lang/String;)Z': (j, s, t) => (s.startsWith(t) ? 1 : 0),
      'startsWith(Ljava/lang/String;I)Z': (j, s, t, i) => (i >= 0 && s.startsWith(t, i) ? 1 : 0),
      'endsWith(Ljava/lang/String;)Z': (j, s, t) => (s.endsWith(t) ? 1 : 0),
      'concat(Ljava/lang/String;)Ljava/lang/String;': (j, s, t) => s + t,
      'toLowerCase()Ljava/lang/String;': (j, s) => s.toLowerCase(),
      'toUpperCase()Ljava/lang/String;': (j, s) => s.toUpperCase(),
      'toLowerCase(Ljava/util/Locale;)Ljava/lang/String;': (j, s) => s.toLowerCase(),
      'toUpperCase(Ljava/util/Locale;)Ljava/lang/String;': (j, s) => s.toUpperCase(),
      'trim()Ljava/lang/String;': (j, s) => s.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, ''),
      'strip()Ljava/lang/String;': (j, s) => s.trim(),
      'replace(CC)Ljava/lang/String;': (j, s, a, b) => s.split(String.fromCharCode(a)).join(String.fromCharCode(b)),
      'replace(Ljava/lang/CharSequence;Ljava/lang/CharSequence;)Ljava/lang/String;': (j, s, a, b) => s.split(str(a)).join(str(b)),
      'replaceAll(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;': (j, s, a, b) => s.replace(new RegExp(a, 'g'), b.replace(/\$(\d)/g, '$$$1')),
      'replaceFirst(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;': (j, s, a, b) => s.replace(new RegExp(a), b),
      'matches(Ljava/lang/String;)Z': (j, s, re) => (new RegExp('^(?:' + re + ')$').test(s) ? 1 : 0),
      'split(Ljava/lang/String;)[Ljava/lang/String;': (j, s, re) => { const parts = s.split(new RegExp(re)); while (parts.length > 1 && parts[parts.length - 1] === '') parts.pop(); return jvm.stringArray(parts); },
      'split(Ljava/lang/String;I)[Ljava/lang/String;': (j, s, re, lim) => { let parts = s.split(new RegExp(re)); if (lim > 0 && parts.length > lim) parts = [...parts.slice(0, lim - 1), s.split(new RegExp(re)).slice(lim - 1).join(re)]; if (lim === 0) while (parts.length > 1 && parts[parts.length - 1] === '') parts.pop(); return jvm.stringArray(parts); },
      'toCharArray()[C': (j, s) => { const a = jvm.newArray('C', s.length); for (let i = 0; i < s.length; i++) a.a[i] = s.charCodeAt(i); return a; },
      'chars()Ljava/util/stream/IntStream;': (j, s) => jvm.intStreamOf([...s].map((c) => c.charCodeAt(0))),
      'getBytes()[B': (j, s) => { const b = new TextEncoder().encode(s); const a = jvm.newArray('B', b.length); a.a.set(Int8Array.from(b, (x) => (x << 24) >> 24)); return a; },
      'getBytes(Ljava/nio/charset/Charset;)[B': (j, s) => { const b = new TextEncoder().encode(s); const a = jvm.newArray('B', b.length); a.a.set(Int8Array.from(b, (x) => (x << 24) >> 24)); return a; },
      'repeat(I)Ljava/lang/String;': (j, s, n) => s.repeat(n),
      'formatted([Ljava/lang/Object;)Ljava/lang/String;': (j, s, args) => jvm.format(s, args.a),
      'describeConstable()Ljava/util/Optional;': (j, s) => jvm.optional(s),
      'valueOf(Ljava/lang/Object;)Ljava/lang/String;': S((j, o) => str(o)),
      'valueOf(I)Ljava/lang/String;': S((j, v) => String(v)),
      'valueOf(J)Ljava/lang/String;': S((j, v) => String(v)),
      'valueOf(F)Ljava/lang/String;': S((j, v) => javaDigits(v, true)),
      'valueOf(D)Ljava/lang/String;': S((j, v) => javaDigits(v, false)),
      'valueOf(Z)Ljava/lang/String;': S((j, v) => (v ? 'true' : 'false')),
      'valueOf(C)Ljava/lang/String;': S((j, v) => String.fromCharCode(v)),
      'valueOf([C)Ljava/lang/String;': S((j, a) => charsOf(a)),
      'copyValueOf([C)Ljava/lang/String;': S((j, a) => charsOf(a)),
      'format(Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/String;': S((j, f, args) => jvm.format(f, args.a)),
      'format(Ljava/util/Locale;Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/String;': S((j, l, f, args) => jvm.format(f, args.a)),
      'join(Ljava/lang/CharSequence;[Ljava/lang/CharSequence;)Ljava/lang/String;': S((j, sep, arr) => arr.a.map(str).join(str(sep))),
      'join(Ljava/lang/CharSequence;Ljava/lang/Iterable;)Ljava/lang/String;': S((j, sep, it) => jvm.toJsArray(it).map(str).join(str(sep))),
    },
  });

  // Minimal java.util.Formatter: %s %d %f %.Nf %x %n %% with flags/width
  jvm.format = (f, args) => {
    let ai = 0;
    return f.replace(/%(\d+\$)?([-#+ 0,(]*)(\d+)?(\.\d+)?([a-zA-Z%])/g, (all, pos, flags, width, prec, conv) => {
      if (conv === '%') return '%';
      if (conv === 'n') return '\n';
      const v = pos ? args[Number(pos.slice(0, -1)) - 1] : args[ai++];
      let out;
      switch (conv) {
        case 's': case 'S': out = str(v); if (prec) out = out.slice(0, Number(prec.slice(1))); if (conv === 'S') out = out.toUpperCase(); break;
        case 'd': out = String(v && v.v !== undefined ? v.v : v); if (flags.includes(',')) out = out.replace(/\B(?=(\d{3})+(?!\d))/g, ','); break;
        case 'f': out = Number(v.v).toFixed(prec ? Number(prec.slice(1)) : 6); break;
        case 'x': case 'X': { const n = v.v; out = (typeof n === 'bigint' ? BigInt.asUintN(64, n) : n >>> 0).toString(16); if (conv === 'X') out = out.toUpperCase(); break; }
        case 'c': out = String.fromCharCode(v.v); break;
        case 'b': out = v === null ? 'false' : v.v !== undefined ? (v.v ? 'true' : 'false') : 'true'; break;
        default: out = str(v);
      }
      if (width && out.length < Number(width)) out = flags.includes('-') ? out.padEnd(Number(width)) : out.padStart(Number(width), flags.includes('0') ? '0' : ' ');
      return out;
    });
  };

  // ---- StringBuilder / StringBuffer ------------------------------------------------------------------------
  const sbMethods = (name) => {
    const ret = 'L' + name + ';';
    const m = {
      '<init>()V': (j, self) => { self.sb = ''; },
      '<init>(I)V': (j, self) => { self.sb = ''; },
      '<init>(Ljava/lang/String;)V': (j, self, s) => { self.sb = s; },
      '<init>(Ljava/lang/CharSequence;)V': (j, self, s) => { self.sb = str(s); },
      'toString()Ljava/lang/String;': (j, self) => self.sb,
      'length()I': (j, self) => self.sb.length,
      'charAt(I)C': (j, self, i) => self.sb.charCodeAt(i),
      ['setLength(I)V']: (j, self, n) => { self.sb = n <= self.sb.length ? self.sb.slice(0, n) : self.sb + '\0'.repeat(n - self.sb.length); },
      ['setCharAt(IC)V']: (j, self, i, c) => { self.sb = self.sb.slice(0, i) + String.fromCharCode(c) + self.sb.slice(i + 1); },
      ['reverse()' + ret]: (j, self) => { self.sb = [...self.sb].reverse().join(''); return self; },
      ['insert(ILjava/lang/String;)' + ret]: (j, self, i, s) => { self.sb = self.sb.slice(0, i) + str(s) + self.sb.slice(i); return self; },
      ['insert(IC)' + ret]: (j, self, i, c) => { self.sb = self.sb.slice(0, i) + String.fromCharCode(c) + self.sb.slice(i); return self; },
      ['deleteCharAt(I)' + ret]: (j, self, i) => { self.sb = self.sb.slice(0, i) + self.sb.slice(i + 1); return self; },
      ['delete(II)' + ret]: (j, self, a, b) => { self.sb = self.sb.slice(0, a) + self.sb.slice(Math.min(b, self.sb.length)); return self; },
      ['replace(IILjava/lang/String;)' + ret]: (j, self, a, b, s) => { self.sb = self.sb.slice(0, a) + s + self.sb.slice(Math.min(b, self.sb.length)); return self; },
      'indexOf(Ljava/lang/String;)I': (j, self, s) => self.sb.indexOf(s),
      'lastIndexOf(Ljava/lang/String;)I': (j, self, s) => self.sb.lastIndexOf(s),
      'substring(I)Ljava/lang/String;': (j, self, a) => self.sb.slice(a),
      'substring(II)Ljava/lang/String;': (j, self, a, b) => self.sb.slice(a, b),
      'isEmpty()Z': (j, self) => (self.sb.length ? 0 : 1),
      'capacity()I': (j, self) => self.sb.length + 16,
      'ensureCapacity(I)V': () => undefined,
      'chars()Ljava/util/stream/IntStream;': (j, self) => jvm.intStreamOf([...self.sb].map((c) => c.charCodeAt(0))),
    };
    const app = {
      'Ljava/lang/String;': (v) => (v === null ? 'null' : v), 'Ljava/lang/Object;': str, 'Ljava/lang/CharSequence;': str,
      'Ljava/lang/StringBuffer;': str, 'Ljava/lang/StringBuilder;': str,
      I: String, J: String, F: (v) => javaDigits(v, true), D: (v) => javaDigits(v, false), Z: (v) => (v ? 'true' : 'false'), C: (v) => String.fromCharCode(v),
      '[C': (a) => charsOf(a),
    };
    for (const [d, conv] of Object.entries(app)) m['append(' + d + ')' + ret] = (j, self, v) => { self.sb += conv(v); return self; };
    m['append(Ljava/lang/CharSequence;II)' + ret] = (j, self, v, a, b) => { self.sb += str(v).slice(a, b); return self; };
    m['append([CII)' + ret] = (j, self, v, a, n) => { self.sb += charsOf(v, a, n); return self; };
    m['appendCodePoint(I)' + ret] = (j, self, c) => { self.sb += String.fromCodePoint(c); return self; };
    return m;
  };
  def('java/lang/AbstractStringBuilder', { abstract: true, interfaces: ['java/lang/Appendable', 'java/lang/CharSequence'], methods: {} });
  def('java/lang/StringBuilder', { super: 'java/lang/AbstractStringBuilder', interfaces: ['java/io/Serializable', 'java/lang/Comparable', 'java/lang/CharSequence'], methods: sbMethods('java/lang/StringBuilder') });
  def('java/lang/StringBuffer', { super: 'java/lang/AbstractStringBuilder', interfaces: ['java/io/Serializable', 'java/lang/Comparable', 'java/lang/CharSequence'], methods: sbMethods('java/lang/StringBuffer') });
  def('java/lang/CharSequence', { interface: true, methods: {
    'chars()Ljava/util/stream/IntStream;': (j, s) => jvm.intStreamOf([...str(s)].map((c) => c.charCodeAt(0))),
    'isEmpty()Z': (j, s) => (jvm.call(s, 'length()I') === 0 ? 1 : 0),
  } });

  // ---- boxes -----------------------------------------------------------------------------------------------
  def('java/lang/Number', { abstract: true, interfaces: ['java/io/Serializable'], methods: {
    'intValue()I': (j, o) => (typeof o.v === 'bigint' ? Number(BigInt.asIntN(32, o.v)) : Math.trunc(o.v) | 0),
    'longValue()J': (j, o) => (typeof o.v === 'bigint' ? o.v : BigInt(Math.trunc(o.v))),
    'floatValue()F': (j, o) => f32(Number(o.v)),
    'doubleValue()D': (j, o) => Number(o.v),
    'shortValue()S': (j, o) => (Number(o.v) << 16) >> 16,
    'byteValue()B': (j, o) => (Number(o.v) << 24) >> 24,
  } });
  const boxCache = new Map();
  const mkBox = (cls, v) => { const o = new JObj(jvm.cls(cls)); o.v = v; return o; };
  const cached = (cls, v, lo, hi) => {
    if (v >= lo && v <= hi) {
      const k = cls + v;
      let o = boxCache.get(k);
      if (!o) { o = mkBox(cls, v); boxCache.set(k, o); }
      return o;
    }
    return mkBox(cls, v);
  };
  const parseIntJava = (s, radix = 10) => {
    if (s === null) throw jvm.makeThrown('java/lang/NumberFormatException', 'Cannot parse null string');
    const re = radix === 10 ? /^[+-]?\d+$/ : radix === 16 ? /^[+-]?[0-9a-fA-F]+$/ : radix === 2 ? /^[+-]?[01]+$/ : radix === 8 ? /^[+-]?[0-7]+$/ : /^[+-]?[0-9a-zA-Z]+$/;
    if (!re.test(s)) throw jvm.makeThrown('java/lang/NumberFormatException', 'For input string: "' + s + '"');
    const v = parseInt(s, radix);
    if (v > 2147483647 || v < -2147483648) throw jvm.makeThrown('java/lang/NumberFormatException', 'For input string: "' + s + '"');
    return v;
  };
  const intLike = (cls, prim, lo, hi, cacheLo, cacheHi) => ({
    super: 'java/lang/Number', interfaces: ['java/lang/Comparable', 'java/lang/constant/Constable'],
    statics: { MIN_VALUE: lo, MAX_VALUE: hi },
    methods: {
      ['<init>(' + prim + ')V']: (j, self, v) => { self.v = v; },
      ['valueOf(' + prim + ')L' + cls + ';']: S((j, v) => cached(cls, v, cacheLo, cacheHi)),
      ['valueOf(Ljava/lang/String;)L' + cls + ';']: S((j, s) => cached(cls, parseIntJava(s), cacheLo, cacheHi)),
      ['hashCode()I']: (j, self) => self.v,
      ['hashCode(' + prim + ')I']: S((j, v) => v),
      'equals(Ljava/lang/Object;)Z': (j, self, o) => (o instanceof JObj && o.cls === self.cls && o.v === self.v ? 1 : 0),
      'toString()Ljava/lang/String;': (j, self) => (prim === 'C' ? String.fromCharCode(self.v) : prim === 'Z' ? (self.v ? 'true' : 'false') : String(self.v)),
      ['compareTo(L' + cls + ';)I']: (j, self, o) => (self.v < o.v ? -1 : self.v > o.v ? 1 : 0),
      'compareTo(Ljava/lang/Object;)I': (j, self, o) => (self.v < o.v ? -1 : self.v > o.v ? 1 : 0),
      ['compare(' + prim + prim + ')I']: S((j, a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      [(prim === 'I' ? 'intValue' : prim === 'S' ? 'shortValue' : prim === 'B' ? 'byteValue' : 'charValue') + '()' + prim]: (j, self) => self.v,
    },
  });
  def('java/lang/Integer', intLike('java/lang/Integer', 'I', -2147483648, 2147483647, -128, 127));
  def('java/lang/Integer', { methods: {
    'parseInt(Ljava/lang/String;)I': S((j, s) => parseIntJava(s)),
    'parseInt(Ljava/lang/String;I)I': S((j, s, r) => parseIntJava(s, r)),
    'toString(I)Ljava/lang/String;': S((j, v) => String(v)),
    'toString(II)Ljava/lang/String;': S((j, v, r) => v.toString(r)),
    'toHexString(I)Ljava/lang/String;': S((j, v) => (v >>> 0).toString(16)),
    'toBinaryString(I)Ljava/lang/String;': S((j, v) => (v >>> 0).toString(2)),
    'toOctalString(I)Ljava/lang/String;': S((j, v) => (v >>> 0).toString(8)),
    'max(II)I': S((j, a, b) => Math.max(a, b)), 'min(II)I': S((j, a, b) => Math.min(a, b)), 'sum(II)I': S((j, a, b) => (a + b) | 0),
    'signum(I)I': S((j, v) => Math.sign(v)), 'abs(I)I': S((j, v) => Math.abs(v) | 0),
    'bitCount(I)I': S((j, v) => { v >>>= 0; let n = 0; while (v) { n += v & 1; v >>>= 1; } return n; }),
    'numberOfLeadingZeros(I)I': S((j, v) => Math.clz32(v)),
    'numberOfTrailingZeros(I)I': S((j, v) => (v === 0 ? 32 : 31 - Math.clz32(v & -v))),
    'highestOneBit(I)I': S((j, v) => (v === 0 ? 0 : (0x80000000 >>> Math.clz32(v)) | 0)),
    'lowestOneBit(I)I': S((j, v) => v & -v),
    'reverse(I)I': S((j, v) => { let r = 0; for (let i = 0; i < 32; i++) { r = (r << 1) | (v & 1); v >>>= 1; } return r | 0; }),
    'reverseBytes(I)I': S((j, v) => (((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | (v >>> 24)) | 0),
    'rotateLeft(II)I': S((j, v, d) => ((v << d) | (v >>> (32 - d))) | 0),
    'rotateRight(II)I': S((j, v, d) => ((v >>> d) | (v << (32 - d))) | 0),
    'divideUnsigned(II)I': S((j, a, b) => ((a >>> 0) / (b >>> 0)) | 0),
    'remainderUnsigned(II)I': S((j, a, b) => ((a >>> 0) % (b >>> 0)) | 0),
    'compareUnsigned(II)I': S((j, a, b) => ((a >>> 0) < (b >>> 0) ? -1 : (a >>> 0) > (b >>> 0) ? 1 : 0)),
    'toUnsignedLong(I)J': S((j, v) => BigInt(v >>> 0)),
    'decode(Ljava/lang/String;)Ljava/lang/Integer;': S((j, s) => cached('java/lang/Integer', /^[-+]?0x/i.test(s) ? parseInt(s, 16) : /^[-+]?#/.test(s) ? parseInt(s.replace('#', ''), 16) : parseIntJava(s), -128, 127)),
  } });
  def('java/lang/Short', intLike('java/lang/Short', 'S', -32768, 32767, -128, 127));
  def('java/lang/Byte', intLike('java/lang/Byte', 'B', -128, 127, -128, 127));
  def('java/lang/Character', intLike('java/lang/Character', 'C', 0, 65535, 0, 127));
  def('java/lang/Character', { methods: {
    'isDigit(C)Z': S((j, c) => (/\d/u.test(String.fromCharCode(c)) ? 1 : 0)),
    'isDigit(I)Z': S((j, c) => (/\d/u.test(String.fromCodePoint(c)) ? 1 : 0)),
    'isLetter(C)Z': S((j, c) => (/\p{L}/u.test(String.fromCharCode(c)) ? 1 : 0)),
    'isLetterOrDigit(C)Z': S((j, c) => (/[\p{L}\p{Nd}]/u.test(String.fromCharCode(c)) ? 1 : 0)),
    'isWhitespace(C)Z': S((j, c) => (/[\t\n\v\f\r\x1c-\x1f ]/.test(String.fromCharCode(c)) ? 1 : 0)),
    'isUpperCase(C)Z': S((j, c) => (/\p{Lu}/u.test(String.fromCharCode(c)) ? 1 : 0)),
    'isLowerCase(C)Z': S((j, c) => (/\p{Ll}/u.test(String.fromCharCode(c)) ? 1 : 0)),
    'toUpperCase(C)C': S((j, c) => String.fromCharCode(c).toUpperCase().charCodeAt(0)),
    'toLowerCase(C)C': S((j, c) => String.fromCharCode(c).toLowerCase().charCodeAt(0)),
    'toString(C)Ljava/lang/String;': S((j, c) => String.fromCharCode(c)),
    'digit(CI)I': S((j, c, r) => { const v = parseInt(String.fromCharCode(c), r); return Number.isNaN(v) ? -1 : v; }),
    'forDigit(II)C': S((j, d, r) => d.toString(r).charCodeAt(0)),
    'charCount(I)I': S((j, c) => (c >= 0x10000 ? 2 : 1)),
    'isHighSurrogate(C)Z': S((j, c) => (c >= 0xd800 && c <= 0xdbff ? 1 : 0)),
    'isLowSurrogate(C)Z': S((j, c) => (c >= 0xdc00 && c <= 0xdfff ? 1 : 0)),
  } });
  def('java/lang/Boolean', {
    interfaces: ['java/io/Serializable', 'java/lang/Comparable', 'java/lang/constant/Constable'],
    clinit: (j, c) => { c.staticValues.TRUE = mkBox('java/lang/Boolean', 1); c.staticValues.FALSE = mkBox('java/lang/Boolean', 0); },
    methods: {
      '<init>(Z)V': (j, self, v) => { self.v = v; },
      'valueOf(Z)Ljava/lang/Boolean;': S((j, v) => jvm.cls('java/lang/Boolean').staticValues[v ? 'TRUE' : 'FALSE']),
      'valueOf(Ljava/lang/String;)Ljava/lang/Boolean;': S((j, s) => jvm.cls('java/lang/Boolean').staticValues[s !== null && s.toLowerCase() === 'true' ? 'TRUE' : 'FALSE']),
      'parseBoolean(Ljava/lang/String;)Z': S((j, s) => (s !== null && s.toLowerCase() === 'true' ? 1 : 0)),
      'booleanValue()Z': (j, self) => self.v,
      'hashCode()I': (j, self) => (self.v ? 1231 : 1237),
      'hashCode(Z)I': S((j, v) => (v ? 1231 : 1237)),
      'equals(Ljava/lang/Object;)Z': (j, self, o) => (o instanceof JObj && o.cls === self.cls && o.v === self.v ? 1 : 0),
      'toString()Ljava/lang/String;': (j, self) => (self.v ? 'true' : 'false'),
      'toString(Z)Ljava/lang/String;': S((j, v) => (v ? 'true' : 'false')),
      'compare(ZZ)I': S((j, a, b) => a - b),
      'compareTo(Ljava/lang/Boolean;)I': (j, self, o) => self.v - o.v,
      'logicalAnd(ZZ)Z': S((j, a, b) => a & b), 'logicalOr(ZZ)Z': S((j, a, b) => a | b), 'logicalXor(ZZ)Z': S((j, a, b) => a ^ b),
    },
  });
  def('java/lang/Long', {
    super: 'java/lang/Number', interfaces: ['java/lang/Comparable', 'java/lang/constant/Constable'],
    statics: { MIN_VALUE: -9223372036854775808n, MAX_VALUE: 9223372036854775807n },
    methods: {
      '<init>(J)V': (j, self, v) => { self.v = v; },
      'valueOf(J)Ljava/lang/Long;': S((j, v) => (v >= -128n && v <= 127n ? cached('java/lang/Long', v, -128n, 127n) : mkBox('java/lang/Long', v))),
      'longValue()J': (j, self) => self.v,
      'hashCode()I': (j, self) => Number(BigInt.asIntN(32, self.v ^ (BigInt.asUintN(64, self.v) >> 32n))),
      'hashCode(J)I': S((j, v) => Number(BigInt.asIntN(32, v ^ (BigInt.asUintN(64, v) >> 32n)))),
      'equals(Ljava/lang/Object;)Z': (j, self, o) => (o instanceof JObj && o.cls === self.cls && o.v === self.v ? 1 : 0),
      'toString()Ljava/lang/String;': (j, self) => String(self.v),
      'toString(J)Ljava/lang/String;': S((j, v) => String(v)),
      'toHexString(J)Ljava/lang/String;': S((j, v) => BigInt.asUintN(64, v).toString(16)),
      'parseLong(Ljava/lang/String;)J': S((j, s) => { if (!/^[+-]?\d+$/.test(s)) throw jvm.makeThrown('java/lang/NumberFormatException', 'For input string: "' + s + '"'); return BigInt.asIntN(64, BigInt(s)); }),
      'parseLong(Ljava/lang/String;I)J': S((j, s, r) => BigInt.asIntN(64, BigInt((r === 16 ? '0x' : r === 2 ? '0b' : r === 8 ? '0o' : '') + s))),
      'valueOf(Ljava/lang/String;)Ljava/lang/Long;': S((j, s) => mkBox('java/lang/Long', BigInt.asIntN(64, BigInt(s)))),
      'compare(JJ)I': S((j, a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      'compareTo(Ljava/lang/Long;)I': (j, self, o) => (self.v < o.v ? -1 : self.v > o.v ? 1 : 0),
      'compareTo(Ljava/lang/Object;)I': (j, self, o) => (self.v < o.v ? -1 : self.v > o.v ? 1 : 0),
      'max(JJ)J': S((j, a, b) => (a > b ? a : b)), 'min(JJ)J': S((j, a, b) => (a < b ? a : b)), 'sum(JJ)J': S((j, a, b) => BigInt.asIntN(64, a + b)),
      'signum(J)I': S((j, v) => (v > 0n ? 1 : v < 0n ? -1 : 0)),
      'abs(J)J': S((j, v) => BigInt.asIntN(64, v < 0n ? -v : v)),
      'numberOfLeadingZeros(J)I': S((j, v) => { const u = BigInt.asUintN(64, v); return u === 0n ? 64 : 64 - u.toString(2).length; }),
      'numberOfTrailingZeros(J)I': S((j, v) => { let u = BigInt.asUintN(64, v); if (u === 0n) return 64; let n = 0; while (!(u & 1n)) { u >>= 1n; n++; } return n; }),
      'bitCount(J)I': S((j, v) => [...BigInt.asUintN(64, v).toString(2)].filter((x) => x === '1').length),
      'rotateLeft(JI)J': S((j, v, d) => { const u = BigInt.asUintN(64, v), s = BigInt(d & 63); return BigInt.asIntN(64, (u << s) | (u >> ((64n - s) & 63n))); }),
      'rotateRight(JI)J': S((j, v, d) => { const u = BigInt.asUintN(64, v), s = BigInt(d & 63); return BigInt.asIntN(64, (u >> s) | (u << ((64n - s) & 63n))); }),
      'highestOneBit(J)J': S((j, v) => { const u = BigInt.asUintN(64, v); return u === 0n ? 0n : BigInt.asIntN(64, 1n << BigInt(u.toString(2).length - 1)); }),
      'reverse(J)J': S((j, v) => BigInt.asIntN(64, BigInt('0b' + BigInt.asUintN(64, v).toString(2).padStart(64, '0').split('').reverse().join('')))),
    },
  });
  const floatLike = (cls, prim, wide) => ({
    super: 'java/lang/Number', interfaces: ['java/lang/Comparable', 'java/lang/constant/Constable'],
    statics: wide ? { NaN: NaN, POSITIVE_INFINITY: Infinity, NEGATIVE_INFINITY: -Infinity, MAX_VALUE: Number.MAX_VALUE, MIN_VALUE: Number.MIN_VALUE, MIN_NORMAL: 2.2250738585072014e-308 }
      : { NaN: NaN, POSITIVE_INFINITY: Infinity, NEGATIVE_INFINITY: -Infinity, MAX_VALUE: f32(3.4028234663852886e38), MIN_VALUE: f32(1.401298464324817e-45), MIN_NORMAL: f32(1.1754943508222875e-38) },
    methods: {
      ['<init>(' + prim + ')V']: (j, self, v) => { self.v = v; },
      ['valueOf(' + prim + ')L' + cls + ';']: S((j, v) => mkBox(cls, v)),
      ['valueOf(Ljava/lang/String;)L' + cls + ';']: S((j, s) => mkBox(cls, wide ? Number(s) : f32(Number(s)))),
      ['parse' + (wide ? 'Double' : 'Float') + '(Ljava/lang/String;)' + prim]: S((j, s) => { const v = Number(String(s).trim().replace(/[fFdD]$/, '')); if (Number.isNaN(v) && !/NaN/.test(s)) throw jvm.makeThrown('java/lang/NumberFormatException', 'For input string: "' + s + '"'); return wide ? v : f32(v); }),
      'hashCode()I': (j, self) => (wide ? Number(BigInt.asIntN(32, doubleBits(self.v) ^ (BigInt.asUintN(64, doubleBits(self.v)) >> 32n))) : floatBits(self.v)),
      ['hashCode(' + prim + ')I']: S((j, v) => (wide ? Number(BigInt.asIntN(32, doubleBits(v) ^ (BigInt.asUintN(64, doubleBits(v)) >> 32n))) : floatBits(v))),
      'equals(Ljava/lang/Object;)Z': (j, self, o) => (o instanceof JObj && o.cls === self.cls && (wide ? doubleBits(o.v) === doubleBits(self.v) : floatBits(o.v) === floatBits(self.v)) ? 1 : 0),
      'toString()Ljava/lang/String;': (j, self) => javaDigits(self.v, !wide),
      ['toString(' + prim + ')Ljava/lang/String;']: S((j, v) => javaDigits(v, !wide)),
      ['isNaN(' + prim + ')Z']: S((j, v) => (v !== v ? 1 : 0)),
      'isNaN()Z': (j, self) => (self.v !== self.v ? 1 : 0),
      ['isInfinite(' + prim + ')Z']: S((j, v) => (v === Infinity || v === -Infinity ? 1 : 0)),
      ['isFinite(' + prim + ')Z']: S((j, v) => (Number.isFinite(v) ? 1 : 0)),
      ['compare(' + prim + prim + ')I']: S((j, a, b) => fcompare(a, b, wide)),
      ['compareTo(L' + cls + ';)I']: (j, self, o) => fcompare(self.v, o.v, wide),
      'compareTo(Ljava/lang/Object;)I': (j, self, o) => fcompare(self.v, o.v, wide),
      ['max(' + prim + prim + ')' + prim]: S((j, a, b) => Math.max(a, b)),
      ['min(' + prim + prim + ')' + prim]: S((j, a, b) => Math.min(a, b)),
      ['sum(' + prim + prim + ')' + prim]: S((j, a, b) => (wide ? a + b : f32(a + b))),
      ...(wide ? {
        'doubleToLongBits(D)J': S((j, v) => (v !== v ? 0x7ff8000000000000n : doubleBits(v))),
        'doubleToRawLongBits(D)J': S((j, v) => doubleBits(v)),
        'longBitsToDouble(J)D': S((j, v) => { fbuf.setBigInt64(0, v); return fbuf.getFloat64(0); }),
      } : {
        'floatToIntBits(F)I': S((j, v) => (v !== v ? 0x7fc00000 : floatBits(v))),
        'floatToRawIntBits(F)I': S((j, v) => floatBits(v)),
        'intBitsToFloat(I)F': S((j, v) => { fbuf.setInt32(0, v); return fbuf.getFloat32(0); }),
      }),
    },
  });
  const fcompare = (a, b, wide) => {
    if (a < b) return -1;
    if (a > b) return 1;
    const ab = wide ? doubleBits(a) : BigInt(floatBits(a)), bb = wide ? doubleBits(b) : BigInt(floatBits(b));
    if (a !== a || b !== b) return a !== a ? (b !== b ? 0 : 1) : -1;
    return ab === bb ? 0 : ab < bb ? -1 : 1;
  };
  def('java/lang/Float', floatLike('java/lang/Float', 'F', false));
  def('java/lang/Double', floatLike('java/lang/Double', 'D', true));
  def('java/lang/Void', { methods: {} });

  // ---- Math ------------------------------------------------------------------------------------------------
  const mathMethods = {};
  for (const [n, fn] of Object.entries({ sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, exp: Math.exp, log: Math.log, log10: Math.log10, sqrt: Math.sqrt, cbrt: Math.cbrt, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, expm1: Math.expm1, log1p: Math.log1p })) mathMethods[n + '(D)D'] = S((j, v) => fn(v));
  Object.assign(mathMethods, {
    'atan2(DD)D': S((j, a, b) => Math.atan2(a, b)), 'pow(DD)D': S((j, a, b) => Math.pow(a, b)), 'hypot(DD)D': S((j, a, b) => Math.hypot(a, b)),
    'floor(D)D': S((j, v) => Math.floor(v)), 'ceil(D)D': S((j, v) => Math.ceil(v)), 'rint(D)D': S((j, v) => { const r = Math.round(v); return Math.abs(v % 1) === 0.5 ? 2 * Math.round(v / 2) : r; }),
    'round(F)I': S((j, v) => (v !== v ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.floor(f32(v + 0.5)))))),
    'round(D)J': S((j, v) => (v !== v ? 0n : BigInt(Math.max(-9223372036854775808, Math.min(9223372036854775807, Math.floor(v + 0.5)))))),
    'abs(I)I': S((j, v) => Math.abs(v) | 0), 'abs(J)J': S((j, v) => BigInt.asIntN(64, v < 0n ? -v : v)), 'abs(F)F': S((j, v) => Math.abs(v)), 'abs(D)D': S((j, v) => Math.abs(v)),
    'max(II)I': S((j, a, b) => Math.max(a, b)), 'max(JJ)J': S((j, a, b) => (a > b ? a : b)), 'max(FF)F': S((j, a, b) => Math.max(a, b)), 'max(DD)D': S((j, a, b) => Math.max(a, b)),
    'min(II)I': S((j, a, b) => Math.min(a, b)), 'min(JJ)J': S((j, a, b) => (a < b ? a : b)), 'min(FF)F': S((j, a, b) => Math.min(a, b)), 'min(DD)D': S((j, a, b) => Math.min(a, b)),
    'signum(F)F': S((j, v) => Math.sign(v)), 'signum(D)D': S((j, v) => Math.sign(v)),
    'toRadians(D)D': S((j, v) => v / 180 * Math.PI), 'toDegrees(D)D': S((j, v) => v * 180 / Math.PI),
    'random()D': S(() => Math.random()),
    'floorDiv(II)I': S((j, a, b) => Math.floor(a / b) | 0), 'floorMod(II)I': S((j, a, b) => ((a % b) + b) % b),
    'floorDiv(JJ)J': S((j, a, b) => { const q = a / b; return (a % b !== 0n && ((a < 0n) !== (b < 0n))) ? q - 1n : q; }),
    'floorMod(JJ)J': S((j, a, b) => ((a % b) + b) % b),
    'floorMod(JI)I': S((j, a, b) => Number(((a % BigInt(b)) + BigInt(b)) % BigInt(b))),
    'addExact(II)I': S((j, a, b) => { const r = a + b; if (r > 2147483647 || r < -2147483648) throw jvm.makeThrown('java/lang/ArithmeticException', 'integer overflow'); return r; }),
    'multiplyExact(II)I': S((j, a, b) => { const r = a * b; if (r > 2147483647 || r < -2147483648) throw jvm.makeThrown('java/lang/ArithmeticException', 'integer overflow'); return r; }),
    'toIntExact(J)I': S((j, v) => { if (v > 2147483647n || v < -2147483648n) throw jvm.makeThrown('java/lang/ArithmeticException', 'integer overflow'); return Number(v); }),
    'fma(FFF)F': S((j, a, b, c) => f32(a * b + c)), 'fma(DDD)D': S((j, a, b, c) => a * b + c),
    'ulp(F)F': S((j, v) => { const b = floatBits(Math.abs(v)); fbuf.setInt32(0, b + 1); return f32(fbuf.getFloat32(0) - Math.abs(v)); }),
    'clamp(JII)I': S((j, v, lo, hi) => Number(v < BigInt(lo) ? BigInt(lo) : v > BigInt(hi) ? BigInt(hi) : v)),
    'clamp(FFF)F': S((j, v, lo, hi) => Math.min(hi, Math.max(lo, v))),
    'clamp(DDD)D': S((j, v, lo, hi) => Math.min(hi, Math.max(lo, v))),
  });
  def('java/lang/Math', { statics: { PI: Math.PI, E: Math.E }, methods: mathMethods });
  def('java/lang/StrictMath', { statics: { PI: Math.PI, E: Math.E }, methods: mathMethods });

  // ---- System / Runtime / Thread ---------------------------------------------------------------------------
  const t0 = Date.now();
  def('java/lang/System', {
    clinit: (j, c) => { c.staticValues.out = jvm.printStream((s) => jvm.log(s)); c.staticValues.err = jvm.printStream((s) => jvm.log(s)); c.staticValues.in = null; },
    methods: {
      'arraycopy(Ljava/lang/Object;ILjava/lang/Object;II)V': S((j, src, sp, dst, dp, n) => {
        if (src === null || dst === null) throw jvm.makeThrown('java/lang/NullPointerException', 'arraycopy');
        if (sp < 0 || dp < 0 || n < 0 || sp + n > src.a.length || dp + n > dst.a.length) throw jvm.makeThrown('java/lang/ArrayIndexOutOfBoundsException', 'arraycopy: last source index ' + (sp + n) + ' out of bounds for length ' + src.a.length);
        if (src === dst) { const tmp = src.a.slice(sp, sp + n); for (let i = 0; i < n; i++) dst.a[dp + i] = tmp[i]; }
        else for (let i = 0; i < n; i++) dst.a[dp + i] = src.a[sp + i];
      }),
      'identityHashCode(Ljava/lang/Object;)I': S((j, o) => (o === null ? 0 : jvm.identityHash(o))),
      'currentTimeMillis()J': S(() => BigInt(Date.now())),
      'nanoTime()J': S(() => BigInt(Math.round((Date.now() - t0) * 1e6))),
      'getProperty(Ljava/lang/String;)Ljava/lang/String;': S((j, k) => jvm.properties[k] ?? null),
      'getProperty(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;': S((j, k, d) => jvm.properties[k] ?? d),
      'setProperty(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;': S((j, k, v) => { const o = jvm.properties[k] ?? null; jvm.properties[k] = v; return o; }),
      'getenv(Ljava/lang/String;)Ljava/lang/String;': S(() => null),
      'lineSeparator()Ljava/lang/String;': S(() => '\n'),
      'exit(I)V': S((j, c) => { throw new Error('System.exit(' + c + ')'); }),
      'gc()V': S(() => undefined),
      'getSecurityManager()Ljava/lang/SecurityManager;': S(() => null),
      'getLogger(Ljava/lang/String;)Ljava/lang/System$Logger;': S(() => jvm.loggerObject()),
    },
  });
  jvm.properties = { 'java.version': '21.0.2', 'java.specification.version': '21', 'os.name': 'Linux', 'os.arch': 'amd64', 'file.separator': '/', 'path.separator': ':', 'line.separator': '\n', 'user.dir': '/', 'java.io.tmpdir': '/tmp', 'file.encoding': 'UTF-8', 'java.vm.name': 'MinecraftJS build JVM', 'user.home': '/' };
  def('java/lang/Runtime', { methods: {
    'getRuntime()Ljava/lang/Runtime;': S(() => { const c = jvm.cls('java/lang/Runtime'); return c.instance || (c.instance = new JObj(c)); }),
    'availableProcessors()I': () => 1,
    'maxMemory()J': () => 2147483648n, 'totalMemory()J': () => 1073741824n, 'freeMemory()J': () => 536870912n,
    'addShutdownHook(Ljava/lang/Thread;)V': () => undefined,
    'version()Ljava/lang/Runtime$Version;': S(() => null),
  } });
  def('java/lang/Thread', { interfaces: ['java/lang/Runnable'], methods: {
    '<init>()V': (j, self) => { self.f.name = 'Thread'; },
    '<init>(Ljava/lang/Runnable;)V': (j, self, r) => { self.f.target = r; self.f.name = 'Thread'; },
    '<init>(Ljava/lang/Runnable;Ljava/lang/String;)V': (j, self, r, n) => { self.f.target = r; self.f.name = n; },
    '<init>(Ljava/lang/String;)V': (j, self, n) => { self.f.name = n; },
    'currentThread()Ljava/lang/Thread;': S(() => { const c = jvm.cls('java/lang/Thread'); if (!c.main) { c.main = new JObj(c); c.main.f.name = 'main'; } return c.main; }),
    'getName()Ljava/lang/String;': (j, self) => self.f.name,
    'setName(Ljava/lang/String;)V': (j, self, n) => { self.f.name = n; },
    'setDaemon(Z)V': () => undefined, 'setPriority(I)V': () => undefined,
    'setUncaughtExceptionHandler(Ljava/lang/Thread$UncaughtExceptionHandler;)V': () => undefined,
    'start()V': (j, self) => { if (self.f.target) jvm.call(self.f.target, 'run()V'); else jvm.call(self, 'run()V'); },
    'run()V': (j, self) => { if (self.f.target) jvm.call(self.f.target, 'run()V'); },
    'interrupt()V': () => undefined, 'isInterrupted()Z': () => 0, 'interrupted()Z': S(() => 0),
    'getContextClassLoader()Ljava/lang/ClassLoader;': () => jvm.classLoaderObject(),
    'getId()J': () => 1n, 'threadId()J': () => 1n,
    'sleep(J)V': S(() => undefined), 'yield()V': S(() => undefined), 'onSpinWait()V': S(() => undefined),
    'getStackTrace()[Ljava/lang/StackTraceElement;': () => jvm.newArray('Ljava/lang/StackTraceElement;', 0),
    'isAlive()Z': () => 0, 'join()V': () => undefined,
  } });
  def('java/lang/ThreadLocal', { methods: {
    '<init>()V': (j, self) => { self.set = false; },
    'withInitial(Ljava/util/function/Supplier;)Ljava/lang/ThreadLocal;': S((j, sup) => { const o = jvm.newObject('java/lang/ThreadLocal'); o.supplier = sup; o.set = false; return o; }),
    'get()Ljava/lang/Object;': (j, self) => {
      if (!self.set) { self.value = self.supplier ? jvm.call(self.supplier, 'get()Ljava/lang/Object;') : jvm.call(self, 'initialValue()Ljava/lang/Object;'); self.set = true; }
      return self.value;
    },
    'initialValue()Ljava/lang/Object;': () => null,
    'set(Ljava/lang/Object;)V': (j, self, v) => { self.value = v; self.set = true; },
    'remove()V': (j, self) => { self.set = false; },
  } });
  def('java/lang/ClassLoader', { abstract: true, methods: {
    'getSystemClassLoader()Ljava/lang/ClassLoader;': S(() => jvm.classLoaderObject()),
    'getResourceAsStream(Ljava/lang/String;)Ljava/io/InputStream;': (j, self, n) => jvm.resourceStream(n),
    'getResource(Ljava/lang/String;)Ljava/net/URL;': () => null,
    'loadClass(Ljava/lang/String;)Ljava/lang/Class;': (j, self, n) => jvm.classObject(jvm.loadOrThrow(n.replace(/\./g, '/'))),
    'getPlatformClassLoader()Ljava/lang/ClassLoader;': S(() => jvm.classLoaderObject()),
  } });
  jvm.classLoaderObject = () => { const c = jvm.cls('java/lang/ClassLoader'); return c.instance || (c.instance = new JObj(c)); };
  jvm.resourceStream = (name) => {
    const n = name.replace(/^\//, '');
    const bytes = jvm.readResource ? jvm.readResource(n) : null;
    return bytes ? jvm.byteStream(bytes) : null;
  };
  def('java/lang/SecurityManager', { methods: {} });
  def('java/lang/StackTraceElement', { methods: {} });
  def('java/lang/StackWalker', { methods: {
    'getInstance()Ljava/lang/StackWalker;': S(() => jvm.newObject('java/lang/StackWalker')),
    'getInstance(Ljava/lang/StackWalker$Option;)Ljava/lang/StackWalker;': S(() => jvm.newObject('java/lang/StackWalker')),
    'getCallerClass()Ljava/lang/Class;': () => jvm.classObject(jvm.cls('java/lang/Object')),
  } });

  // ---- Class -----------------------------------------------------------------------------------------------
  const PRIM = { Z: 'boolean', B: 'byte', C: 'char', S: 'short', I: 'int', J: 'long', F: 'float', D: 'double', V: 'void' };
  const primClasses = new Map();
  jvm.primitiveClass = (d) => {
    let o = primClasses.get(d);
    if (!o) { const rt = { name: PRIM[d], javaName: PRIM[d], primitive: d, isArray: false, interfaces: [], superclass: null, methods: new Map(), byName: new Map(), vcache: new Map(), file: null, native: null, state: 2 }; o = new JObj(jvm.cls('java/lang/Class')); o.rt = rt; primClasses.set(d, o); }
    return o;
  };
  for (const [box, d] of [['java/lang/Integer', 'I'], ['java/lang/Long', 'J'], ['java/lang/Float', 'F'], ['java/lang/Double', 'D'], ['java/lang/Boolean', 'Z'], ['java/lang/Character', 'C'], ['java/lang/Short', 'S'], ['java/lang/Byte', 'B'], ['java/lang/Void', 'V']]) {
    jvm.def(box, { clinit: (j, c) => { c.staticValues.TYPE = jvm.primitiveClass(d); } });
  }
  const simpleName = (rt) => {
    if (rt.primitive) return rt.name;
    if (rt.isArray) return simpleName(jvm.classFromDesc(rt.elem).rt) + '[]';
    const n = rt.name.slice(rt.name.lastIndexOf('/') + 1);
    const i = n.lastIndexOf('$');
    return i >= 0 ? n.slice(i + 1).replace(/^\d+/, '') : n;
  };
  jvm.classFromDesc = (d) => (d.length === 1 ? jvm.primitiveClass(d) : jvm.classObject(jvm.loadOrThrow(d[0] === 'L' ? d.slice(1, -1) : d)));
  const enumConstants = (rt) => {
    if (rt.enumValues) return rt.enumValues;
    jvm.init(rt);
    const values = rt.methods.get('values()[L' + rt.name + ';');
    rt.enumValues = values ? jvm.invoke(values, []).a.slice() : [];
    return rt.enumValues;
  };
  jvm.enumConstants = enumConstants;
  def('java/lang/Class', { interfaces: ['java/io/Serializable', 'java/lang/reflect/GenericDeclaration', 'java/lang/reflect/Type', 'java/lang/reflect/AnnotatedElement'], methods: {
    'getName()Ljava/lang/String;': (j, self) => (self.rt.isArray ? self.rt.name.replace(/\//g, '.') : self.rt.javaName),
    'getTypeName()Ljava/lang/String;': (j, self) => self.rt.javaName,
    'getSimpleName()Ljava/lang/String;': (j, self) => simpleName(self.rt),
    'getCanonicalName()Ljava/lang/String;': (j, self) => self.rt.javaName.replace(/\$/g, '.'),
    'getPackageName()Ljava/lang/String;': (j, self) => { const n = self.rt.javaName; return n.includes('.') ? n.slice(0, n.lastIndexOf('.')) : ''; },
    'toString()Ljava/lang/String;': (j, self) => (self.rt.primitive ? self.rt.name : (self.rt.isInterface ? 'interface ' : 'class ') + self.rt.javaName),
    'hashCode()I': (j, self) => jvm.identityHash(self),
    'isInstance(Ljava/lang/Object;)Z': (j, self, o) => (o !== null && !self.rt.primitive && jvm.isAssignable(jvm.classOf(o), self.rt) ? 1 : 0),
    'isAssignableFrom(Ljava/lang/Class;)Z': (j, self, o) => (self.rt.primitive || o.rt.primitive ? (self === o ? 1 : 0) : jvm.isAssignable(o.rt, self.rt) ? 1 : 0),
    'cast(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, o) => { if (o !== null && !jvm.isAssignable(jvm.classOf(o), self.rt)) throw jvm.makeThrown('java/lang/ClassCastException', 'Cannot cast ' + jvm.classOf(o).javaName + ' to ' + self.rt.javaName); return o; },
    'isInterface()Z': (j, self) => (self.rt.isInterface ? 1 : 0),
    'isArray()Z': (j, self) => (self.rt.isArray ? 1 : 0),
    'isPrimitive()Z': (j, self) => (self.rt.primitive ? 1 : 0),
    'isEnum()Z': (j, self) => (self.rt.superclass && self.rt.superclass.name === 'java/lang/Enum' ? 1 : 0),
    'isRecord()Z': (j, self) => (self.rt.superclass && self.rt.superclass.name === 'java/lang/Record' ? 1 : 0),
    'isAnonymousClass()Z': (j, self) => (/\$\d+$/.test(self.rt.name) ? 1 : 0),
    'isSynthetic()Z': () => 0, 'isHidden()Z': (j, self) => (self.rt.lambda ? 1 : 0),
    'isAnnotationPresent(Ljava/lang/Class;)Z': () => 0,
    'getAnnotation(Ljava/lang/Class;)Ljava/lang/annotation/Annotation;': () => null,
    'getModifiers()I': (j, self) => self.rt.access & 0xffff,
    'getComponentType()Ljava/lang/Class;': (j, self) => (self.rt.isArray ? jvm.classFromDesc(self.rt.elem) : null),
    'componentType()Ljava/lang/Class;': (j, self) => (self.rt.isArray ? jvm.classFromDesc(self.rt.elem) : null),
    'arrayType()Ljava/lang/Class;': (j, self) => jvm.classObject(jvm.arrayClass('[' + (self.rt.primitive || (self.rt.isArray ? self.rt.name : 'L' + self.rt.name + ';')))),
    'getSuperclass()Ljava/lang/Class;': (j, self) => (self.rt.superclass && !self.rt.isInterface ? jvm.classObject(self.rt.superclass) : null),
    'getInterfaces()[Ljava/lang/Class;': (j, self) => { const a = jvm.newArray('Ljava/lang/Class;', self.rt.interfaces.length); self.rt.interfaces.forEach((i, k) => { a.a[k] = jvm.classObject(i); }); return a; },
    'getEnumConstants()[Ljava/lang/Object;': (j, self) => { const vals = enumConstants(self.rt); const a = jvm.newArray('L' + self.rt.name + ';', vals.length); vals.forEach((v, k) => { a.a[k] = v; }); return a; },
    'desiredAssertionStatus()Z': () => 0,
    'getClassLoader()Ljava/lang/ClassLoader;': () => jvm.classLoaderObject(),
    'getResourceAsStream(Ljava/lang/String;)Ljava/io/InputStream;': (j, self, n) => jvm.resourceStream(n.startsWith('/') ? n : self.rt.name.slice(0, self.rt.name.lastIndexOf('/') + 1) + n),
    'getResource(Ljava/lang/String;)Ljava/net/URL;': () => null,
    'forName(Ljava/lang/String;)Ljava/lang/Class;': S((j, n) => { const c = jvm.cls(n.replace(/\./g, '/')); if (!c) throw jvm.makeThrown('java/lang/ClassNotFoundException', n); jvm.init(c); return jvm.classObject(c); }),
    'forName(Ljava/lang/String;ZLjava/lang/ClassLoader;)Ljava/lang/Class;': S((j, n, init) => { const c = jvm.cls(n.replace(/\./g, '/')); if (!c) throw jvm.makeThrown('java/lang/ClassNotFoundException', n); if (init) jvm.init(c); return jvm.classObject(c); }),
    'getEnclosingClass()Ljava/lang/Class;': (j, self) => { const i = self.rt.name.lastIndexOf('$'); return i > 0 ? jvm.classObject(jvm.loadOrThrow(self.rt.name.slice(0, i))) : null; },
    'getDeclaringClass()Ljava/lang/Class;': (j, self) => { const i = self.rt.name.lastIndexOf('$'); return i > 0 ? jvm.classObject(jvm.loadOrThrow(self.rt.name.slice(0, i))) : null; },
    'getGenericSuperclass()Ljava/lang/reflect/Type;': (j, self) => (self.rt.superclass ? jvm.classObject(self.rt.superclass) : null),
    'describeConstable()Ljava/util/Optional;': (j, self) => jvm.optional(self),
    'getTypeParameters()[Ljava/lang/reflect/TypeVariable;': () => jvm.newArray('Ljava/lang/reflect/TypeVariable;', 0),
  } });

  // ---- Enum / Record ---------------------------------------------------------------------------------------
  def('java/lang/Enum', { abstract: true, interfaces: ['java/lang/Comparable', 'java/io/Serializable', 'java/lang/constant/Constable'], methods: {
    '<init>(Ljava/lang/String;I)V': (j, self, n, o) => { self.f['java/lang/Enum.name'] = n; self.f['java/lang/Enum.ordinal'] = o; },
    'name()Ljava/lang/String;': (j, self) => self.f['java/lang/Enum.name'],
    'ordinal()I': (j, self) => self.f['java/lang/Enum.ordinal'],
    'toString()Ljava/lang/String;': (j, self) => self.f['java/lang/Enum.name'],
    'hashCode()I': (j, self) => jvm.identityHash(self),
    'equals(Ljava/lang/Object;)Z': (j, self, o) => (self === o ? 1 : 0),
    'compareTo(Ljava/lang/Enum;)I': (j, self, o) => self.f['java/lang/Enum.ordinal'] - o.f['java/lang/Enum.ordinal'],
    'compareTo(Ljava/lang/Object;)I': (j, self, o) => self.f['java/lang/Enum.ordinal'] - o.f['java/lang/Enum.ordinal'],
    'getDeclaringClass()Ljava/lang/Class;': (j, self) => { let c = self.cls; while (c.superclass && c.superclass.name !== 'java/lang/Enum') c = c.superclass; return jvm.classObject(c); },
    'valueOf(Ljava/lang/Class;Ljava/lang/String;)Ljava/lang/Enum;': S((j, cls, n) => {
      if (n === null) throw jvm.makeThrown('java/lang/NullPointerException', 'Name is null');
      const v = enumConstants(cls.rt).find((e) => e.f['java/lang/Enum.name'] === n);
      if (!v) throw jvm.makeThrown('java/lang/IllegalArgumentException', 'No enum constant ' + cls.rt.javaName + '.' + n);
      return v;
    }),
    'describeConstable()Ljava/util/Optional;': (j, self) => jvm.optional(self),
  } });
  def('java/lang/Record', { abstract: true, methods: { '<init>()V': () => undefined } });

  // ---- Throwable and the standard exceptions ---------------------------------------------------------------
  def('java/lang/Throwable', { interfaces: ['java/io/Serializable'], methods: {
    '<init>()V': (j, self) => { self.f.message = null; self.f.cause = null; },
    '<init>(Ljava/lang/String;)V': (j, self, m) => { self.f.message = m; self.f.cause = null; },
    '<init>(Ljava/lang/String;Ljava/lang/Throwable;)V': (j, self, m, c) => { self.f.message = m; self.f.cause = c; },
    '<init>(Ljava/lang/Throwable;)V': (j, self, c) => { self.f.message = c === null ? null : jvm.str(c); self.f.cause = c; },
    '<init>(Ljava/lang/String;Ljava/lang/Throwable;ZZ)V': (j, self, m, c) => { self.f.message = m; self.f.cause = c; },
    'getMessage()Ljava/lang/String;': (j, self) => self.f.message ?? null,
    'getLocalizedMessage()Ljava/lang/String;': (j, self) => jvm.call(self, 'getMessage()Ljava/lang/String;'),
    'getCause()Ljava/lang/Throwable;': (j, self) => self.f.cause ?? null,
    'initCause(Ljava/lang/Throwable;)Ljava/lang/Throwable;': (j, self, c) => { self.f.cause = c; return self; },
    'toString()Ljava/lang/String;': (j, self) => { const m = jvm.call(self, 'getLocalizedMessage()Ljava/lang/String;'); return jvm.classOf(self).javaName + (m !== null ? ': ' + m : ''); },
    'printStackTrace()V': (j, self) => jvm.log(jvm.describe(self)),
    'fillInStackTrace()Ljava/lang/Throwable;': (j, self) => self,
    'getStackTrace()[Ljava/lang/StackTraceElement;': () => jvm.newArray('Ljava/lang/StackTraceElement;', 0),
    'setStackTrace([Ljava/lang/StackTraceElement;)V': () => undefined,
    'addSuppressed(Ljava/lang/Throwable;)V': () => undefined,
    'getSuppressed()[Ljava/lang/Throwable;': () => jvm.newArray('Ljava/lang/Throwable;', 0),
  } });
  const hierarchy = {
    'java/lang/Exception': 'java/lang/Throwable', 'java/lang/Error': 'java/lang/Throwable',
    'java/lang/RuntimeException': 'java/lang/Exception', 'java/lang/ReflectiveOperationException': 'java/lang/Exception',
    'java/lang/ClassNotFoundException': 'java/lang/ReflectiveOperationException', 'java/lang/NoSuchMethodException': 'java/lang/ReflectiveOperationException',
    'java/lang/NoSuchFieldException': 'java/lang/ReflectiveOperationException', 'java/lang/InstantiationException': 'java/lang/ReflectiveOperationException',
    'java/lang/IllegalAccessException': 'java/lang/ReflectiveOperationException', 'java/lang/reflect/InvocationTargetException': 'java/lang/ReflectiveOperationException',
    'java/lang/CloneNotSupportedException': 'java/lang/Exception', 'java/lang/InterruptedException': 'java/lang/Exception',
    'java/io/IOException': 'java/lang/Exception', 'java/io/FileNotFoundException': 'java/io/IOException', 'java/io/UncheckedIOException': 'java/lang/RuntimeException',
    'java/io/EOFException': 'java/io/IOException', 'java/util/concurrent/ExecutionException': 'java/lang/Exception', 'java/util/concurrent/TimeoutException': 'java/lang/Exception',
    'java/lang/ArithmeticException': 'java/lang/RuntimeException', 'java/lang/ArrayStoreException': 'java/lang/RuntimeException',
    'java/lang/ClassCastException': 'java/lang/RuntimeException', 'java/lang/IllegalArgumentException': 'java/lang/RuntimeException',
    'java/lang/NumberFormatException': 'java/lang/IllegalArgumentException', 'java/lang/IllegalStateException': 'java/lang/RuntimeException',
    'java/lang/IndexOutOfBoundsException': 'java/lang/RuntimeException', 'java/lang/ArrayIndexOutOfBoundsException': 'java/lang/IndexOutOfBoundsException',
    'java/lang/StringIndexOutOfBoundsException': 'java/lang/IndexOutOfBoundsException', 'java/lang/NegativeArraySizeException': 'java/lang/RuntimeException',
    'java/lang/NullPointerException': 'java/lang/RuntimeException', 'java/lang/UnsupportedOperationException': 'java/lang/RuntimeException',
    'java/lang/SecurityException': 'java/lang/RuntimeException', 'java/util/NoSuchElementException': 'java/lang/RuntimeException',
    'java/util/ConcurrentModificationException': 'java/lang/RuntimeException', 'java/util/MissingResourceException': 'java/lang/RuntimeException',
    'java/lang/EnumConstantNotPresentException': 'java/lang/RuntimeException', 'java/util/concurrent/CompletionException': 'java/lang/RuntimeException',
    'java/util/concurrent/CancellationException': 'java/lang/IllegalStateException', 'java/lang/invoke/WrongMethodTypeException': 'java/lang/RuntimeException',
    'java/util/IllformedLocaleException': 'java/lang/RuntimeException', 'java/util/regex/PatternSyntaxException': 'java/lang/IllegalArgumentException',
    'java/lang/LinkageError': 'java/lang/Error', 'java/lang/ExceptionInInitializerError': 'java/lang/LinkageError',
    'java/lang/NoClassDefFoundError': 'java/lang/LinkageError', 'java/lang/IncompatibleClassChangeError': 'java/lang/LinkageError',
    'java/lang/NoSuchMethodError': 'java/lang/IncompatibleClassChangeError', 'java/lang/NoSuchFieldError': 'java/lang/IncompatibleClassChangeError',
    'java/lang/AbstractMethodError': 'java/lang/IncompatibleClassChangeError', 'java/lang/InstantiationError': 'java/lang/IncompatibleClassChangeError',
    'java/lang/UnsatisfiedLinkError': 'java/lang/LinkageError', 'java/lang/BootstrapMethodError': 'java/lang/LinkageError',
    'java/lang/VerifyError': 'java/lang/LinkageError', 'java/lang/AssertionError': 'java/lang/Error',
    'java/lang/VirtualMachineError': 'java/lang/Error', 'java/lang/StackOverflowError': 'java/lang/VirtualMachineError',
    'java/lang/OutOfMemoryError': 'java/lang/VirtualMachineError', 'java/lang/InternalError': 'java/lang/VirtualMachineError',
    'java/lang/MatchException': 'java/lang/RuntimeException',
  };
  for (const [n, sup] of Object.entries(hierarchy)) def(n, { super: sup, methods: {
    '<init>()V': (j, self) => { self.f.message = null; self.f.cause = null; },
    '<init>(Ljava/lang/String;)V': (j, self, m) => { self.f.message = m; self.f.cause = null; },
    '<init>(Ljava/lang/String;Ljava/lang/Throwable;)V': (j, self, m, c) => { self.f.message = m; self.f.cause = c; },
    '<init>(Ljava/lang/Throwable;)V': (j, self, c) => { self.f.message = c === null ? null : jvm.str(c); self.f.cause = c; },
    '<init>(Ljava/lang/Object;)V': (j, self, m) => { self.f.message = jvm.str(m); self.f.cause = null; },
    '<init>(I)V': (j, self, i) => { self.f.message = 'Index out of range: ' + i; self.f.cause = null; },
  } });

  // ---- Objects ---------------------------------------------------------------------------------------------
  def('java/util/Objects', { methods: {
    'equals(Ljava/lang/Object;Ljava/lang/Object;)Z': S((j, a, b) => (jvm.jequals(a, b) ? 1 : 0)),
    'hashCode(Ljava/lang/Object;)I': S((j, a) => jvm.jhash(a)),
    'hash([Ljava/lang/Object;)I': S((j, arr) => { let h = 1; for (const v of arr.a) h = (Math.imul(31, h) + jvm.jhash(v)) | 0; return h; }),
    'toString(Ljava/lang/Object;)Ljava/lang/String;': S((j, a) => str(a)),
    'toString(Ljava/lang/Object;Ljava/lang/String;)Ljava/lang/String;': S((j, a, d) => (a === null ? d : str(a))),
    'isNull(Ljava/lang/Object;)Z': S((j, a) => (a === null ? 1 : 0)),
    'nonNull(Ljava/lang/Object;)Z': S((j, a) => (a !== null ? 1 : 0)),
    'requireNonNull(Ljava/lang/Object;)Ljava/lang/Object;': S((j, a) => { if (a === null) throw jvm.makeThrown('java/lang/NullPointerException', null); return a; }),
    'requireNonNull(Ljava/lang/Object;Ljava/lang/String;)Ljava/lang/Object;': S((j, a, m) => { if (a === null) throw jvm.makeThrown('java/lang/NullPointerException', m); return a; }),
    'requireNonNull(Ljava/lang/Object;Ljava/util/function/Supplier;)Ljava/lang/Object;': S((j, a, m) => { if (a === null) throw jvm.makeThrown('java/lang/NullPointerException', jvm.call(m, 'get()Ljava/lang/Object;')); return a; }),
    'requireNonNullElse(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;': S((j, a, d) => (a !== null ? a : d)),
    'requireNonNullElseGet(Ljava/lang/Object;Ljava/util/function/Supplier;)Ljava/lang/Object;': S((j, a, d) => (a !== null ? a : jvm.call(d, 'get()Ljava/lang/Object;'))),
    'checkIndex(II)I': S((j, i, n) => { if (i < 0 || i >= n) throw jvm.makeThrown('java/lang/IndexOutOfBoundsException', 'Index ' + i + ' out of bounds for length ' + n); return i; }),
    'compare(Ljava/lang/Object;Ljava/lang/Object;Ljava/util/Comparator;)I': S((j, a, b, c) => (a === b ? 0 : jvm.call(c, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', a, b))),
  } });

  // ---- java.lang.invoke bootstraps -------------------------------------------------------------------------
  jvm.bootstraps = {};
  // Call a method handle constant with JS args (one per Java argument)
  jvm.invokeHandle = (mh, args) => {
    switch (mh.kind) {
      case 1: { const o = args[0]; const key = jvm.fieldSlot(null, { owner: mh.owner, name: mh.name, desc: mh.desc }); const v = o.f[key]; return v === undefined ? (mh.desc === 'J' ? 0n : mh.desc.length === 1 ? 0 : null) : v; } // getField
      case 2: { const c = jvm.init(jvm.loadOrThrow(mh.owner)); return jvm._staticHolder({ owner: mh.owner, name: mh.name, desc: mh.desc }).staticValues[mh.name]; } // getStatic
      case 5: case 9: return jvm.call(args[0], mh.name + mh.desc, ...args.slice(1)); // virtual / interface
      case 6: { return jvm.callStatic(mh.owner, mh.name + mh.desc, ...args); } // static
      case 7: { const m = jvm.findMethod(jvm.loadOrThrow(mh.owner), mh.name + mh.desc); return jvm.invoke(m, args); } // special
      case 8: return jvm.construct(mh.owner, mh.desc, ...args); // newInvokeSpecial
      default: throw new Error('method handle kind ' + mh.kind);
    }
  };
  // Adapt a value between descriptor types (boxing/unboxing/widening) like LambdaMetafactory does
  const adapt = (v, from, to) => {
    if (from === to) return v;
    const fp = from.length === 1, tp = to.length === 1;
    if (fp && !tp) return to === 'V' ? undefined : jvm.box(from, v);
    if (!fp && tp) {
      if (to === 'V') return undefined;
      const unboxDesc = { 'Ljava/lang/Integer;': 'I', 'Ljava/lang/Long;': 'J', 'Ljava/lang/Float;': 'F', 'Ljava/lang/Double;': 'D', 'Ljava/lang/Boolean;': 'Z', 'Ljava/lang/Character;': 'C', 'Ljava/lang/Short;': 'S', 'Ljava/lang/Byte;': 'B' }[from];
      return jvm.unbox(v, to === 'V' ? unboxDesc : to);
    }
    if (fp && tp) {
      if (to === 'V') return undefined;
      if (to === 'J') return typeof v === 'bigint' ? v : BigInt(v);
      if (from === 'J') return to === 'F' ? f32(Number(v)) : Number(v);
      if (to === 'F') return f32(v);
      return v;
    }
    return v;
  };
  jvm.adapt = adapt;
  let lambdaCounter = 0;
  const metafactory = (jvm, caller, name, desc, bargs) => {
    const iface = parseDesc(desc).ret.slice(1, -1);
    const samType = bargs[0].methodType, impl = bargs[1], instType = bargs[2].methodType;
    const extraIfaces = [];
    const extraSams = [];
    if (bargs.length > 3) {
      const flags = bargs[3];
      let k = 4;
      if (flags & 2) { const n = bargs[k++]; for (let i = 0; i < n; i++) extraIfaces.push(bargs[k++].rt.name); }
      if (flags & 4) { const n = bargs[k++]; for (let i = 0; i < n; i++) extraSams.push(bargs[k++].methodType); }
    }
    const capDesc = parseDesc(desc).args;
    const inst = parseDesc(instType);
    const implDesc = parseDesc(impl.desc);
    const implArgs = (impl.kind === 5 || impl.kind === 9 || impl.kind === 7 ? ['L' + impl.owner + ';'] : []).concat(implDesc.args);
    const implRet = impl.kind === 8 ? 'L' + impl.owner + ';' : implDesc.ret;
    const rt = jvm.syntheticClass(caller.name + '$$Lambda$' + (++lambdaCounter), [iface, ...extraIfaces]);
    rt.lambda = true;
    const call = (captured, args, samDesc) => {
      const sam = parseDesc(samDesc);
      const all = captured.slice();
      for (let i = 0; i < args.length; i++) all.push(adapt(args[i], sam.args[i], inst.args[i] || sam.args[i]));
      const conv = all.map((v, i) => adapt(v, i < capDesc.length ? capDesc[i] : (inst.args[i - capDesc.length] || 'Ljava/lang/Object;'), implArgs[i] || 'Ljava/lang/Object;'));
      const r = jvm.invokeHandle(impl, conv);
      return adapt(r, implRet, sam.ret);
    };
    const samDescs = [samType, ...extraSams];
    rt.lambdaTarget = (sig) => {
      const p = sig.indexOf('(');
      if (sig.slice(0, p) !== name) return null;
      const sd = samDescs.find((d) => d === sig.slice(p)) || samType;
      return { cls: rt, name, desc: sig.slice(p), access: 1, file: null, native: (j, self, ...args) => call(self.captured, args, sd) };
    };
    return (captured) => { const o = new JObj(rt); o.captured = captured; return o; };
  };
  jvm.bootstraps['java/lang/invoke/LambdaMetafactory.metafactory'] = metafactory;
  jvm.bootstraps['java/lang/invoke/LambdaMetafactory.altMetafactory'] = metafactory;
  jvm.syntheticClass = (name, ifaces) => {
    const rt = new (jvm.cls('java/lang/Object').constructor)(jvm, name);
    rt.superclass = jvm.cls('java/lang/Object');
    rt.interfaces = ifaces.map((n) => jvm.loadOrThrow(n));
    rt.state = 2; rt.access = 0x1011;
    jvm.classes.set(name, rt);
    return rt;
  };
  const concatValue = (v, d) => {
    switch (d) {
      case 'I': case 'S': case 'B': case 'J': return String(v);
      case 'F': return javaDigits(v, true);
      case 'D': return javaDigits(v, false);
      case 'C': return String.fromCharCode(v);
      case 'Z': return v ? 'true' : 'false';
      default: return str(v);
    }
  };
  jvm.bootstraps['java/lang/invoke/StringConcatFactory.makeConcatWithConstants'] = (jvm, caller, name, desc, bargs) => {
    const recipe = bargs[0], consts = bargs.slice(1), types = parseDesc(desc).args;
    return (args) => {
      let out = '', ai = 0, ci = 0;
      for (const ch of recipe) {
        if (ch === '\u0001') { out += concatValue(args[ai], types[ai]); ai++; }
        else if (ch === '\u0002') out += str(consts[ci++]);
        else out += ch;
      }
      return out;
    };
  };
  jvm.bootstraps['java/lang/invoke/StringConcatFactory.makeConcat'] = (jvm, caller, name, desc) => {
    const types = parseDesc(desc).args;
    return (args) => args.map((v, i) => concatValue(v, types[i])).join('');
  };
  jvm.bootstraps['java/lang/runtime/ObjectMethods.bootstrap'] = (jvm, caller, name, desc, bargs) => {
    const recordCls = bargs[0].rt, names = bargs[1] ? bargs[1].split(';').filter(Boolean) : [], getters = bargs.slice(2);
    const get = (o) => getters.map((g) => jvm.invokeHandle(g, [o]));
    const hashOf = (v, d) => {
      if (d.length !== 1) return jvm.jhash(v);
      switch (d) {
        case 'Z': return v ? 1231 : 1237;
        case 'F': return floatBits(v);
        case 'D': { const b = doubleBits(v); return Number(BigInt.asIntN(32, b ^ (BigInt.asUintN(64, b) >> 32n))); }
        case 'J': return Number(BigInt.asIntN(32, v ^ (BigInt.asUintN(64, v) >> 32n)));
        default: return v;
      }
    };
    if (name === 'toString') return ([o]) => simpleName(recordCls) + '[' + get(o).map((v, i) => names[i] + '=' + concatValue(v, getters[i].desc)).join(', ') + ']';
    if (name === 'hashCode') return ([o]) => { let h = 0; get(o).forEach((v, i) => { h = (Math.imul(h, 31) + hashOf(v, getters[i].desc)) | 0; }); return h; };
    if (name === 'equals') return ([a, b]) => {
      if (a === b) return 1;
      if (b === null || !(b instanceof JObj) || b.cls !== a.cls) return 0;
      const x = get(a), y = get(b);
      return x.every((v, i) => (getters[i].desc.length === 1 ? (getters[i].desc === 'F' ? floatBits(v) === floatBits(y[i]) : getters[i].desc === 'D' ? doubleBits(v) === doubleBits(y[i]) : v === y[i]) : jvm.jequals(v, y[i]))) ? 1 : 0;
    };
    throw new Error('ObjectMethods ' + name);
  };
  // switch on patterns / enums (Java 21)
  const labelMatches = (v, label) => {
    if (label instanceof JObj && label.rt) return jvm.isInstance(v, label.rt);
    if (typeof label === 'string') return v === label;
    if (typeof label === 'number') return v instanceof JObj && v.v === label;
    if (label && label.enumName) return v instanceof JObj && v.f['java/lang/Enum.name'] === label.enumName;
    return false;
  };
  jvm.bootstraps['java/lang/runtime/SwitchBootstraps.typeSwitch'] = (jvm, caller, name, desc, labels) => ([v, restart]) => {
    if (v === null) return -1;
    for (let i = restart; i < labels.length; i++) if (labelMatches(v, labels[i])) return i;
    return labels.length;
  };
  jvm.bootstraps['java/lang/runtime/SwitchBootstraps.enumSwitch'] = (jvm, caller, name, desc, labels) => ([v, restart]) => {
    if (v === null) return -1;
    for (let i = restart; i < labels.length; i++) {
      const l = labels[i];
      if (typeof l === 'string' ? v.f['java/lang/Enum.name'] === l : labelMatches(v, l)) return i;
    }
    return labels.length;
  };

  def('java/lang/invoke/MethodHandles', { methods: {
    'lookup()Ljava/lang/invoke/MethodHandles$Lookup;': S(() => jvm.newObject('java/lang/invoke/MethodHandles$Lookup')),
  } });
  def('java/lang/invoke/MethodHandles$Lookup', { methods: {} });
  def('java/lang/annotation/Annotation', { interface: true, methods: {} });
  def('java/lang/System$Logger', { interface: true, methods: { log: () => undefined, isLoggable: () => 0 } });
  jvm.loggerObject = () => jvm.newObject('java/lang/System$Logger');
}

module.exports = install;
module.exports.javaDigits = javaDigits;
