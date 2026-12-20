// Java class file parser for the build-time JVM (lib/jvm). Works on Uint8Array in Node and in browsers.
// Keeps everything the interpreter needs: the full constant pool (method handles, invokedynamic, longs as
// BigInt), fields with ConstantValue, methods with code/exception tables, and BootstrapMethods.
'use strict';

const T = { UTF8: 1, INT: 3, FLOAT: 4, LONG: 5, DOUBLE: 6, CLASS: 7, STRING: 8, FIELD: 9, METHOD: 10, IMETHOD: 11,
  NAMETYPE: 12, MHANDLE: 15, MTYPE: 16, DYNAMIC: 17, INDY: 18, MODULE: 19, PACKAGE: 20 };

// Java "modified UTF-8": 0xC0 0x80 for NUL, supplementary characters as two 3-byte surrogates
function decodeMutf8(b, start, end) {
  let s = '', i = start;
  while (i < end) {
    const x = b[i++];
    if (x < 0x80) { s += String.fromCharCode(x); continue; }
    if ((x & 0xe0) === 0xc0) { s += String.fromCharCode(((x & 0x1f) << 6) | (b[i++] & 0x3f)); continue; }
    const y = b[i++], z = b[i++];
    s += String.fromCharCode(((x & 0x0f) << 12) | ((y & 0x3f) << 6) | (z & 0x3f));
  }
  return s;
}

function parseClass(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 0;
  const u1 = () => b[o++];
  const u2 = () => { const v = dv.getUint16(o); o += 2; return v; };
  const u4 = () => { const v = dv.getUint32(o); o += 4; return v; };
  if (u4() !== 0xcafebabe) throw new Error('not a class file');
  const minor = u2(), major = u2();
  const n = u2();
  const cp = new Array(n);
  for (let i = 1; i < n; i++) {
    const tag = u1();
    switch (tag) {
      case T.UTF8: { const len = u2(); cp[i] = { tag, value: decodeMutf8(b, o, o + len) }; o += len; break; }
      case T.INT: cp[i] = { tag, value: dv.getInt32(o) }; o += 4; break;
      case T.FLOAT: cp[i] = { tag, value: dv.getFloat32(o) }; o += 4; break;
      case T.LONG: cp[i] = { tag, value: dv.getBigInt64(o) }; o += 8; i++; break;
      case T.DOUBLE: cp[i] = { tag, value: dv.getFloat64(o) }; o += 8; i++; break;
      case T.CLASS: case T.STRING: case T.MTYPE: case T.MODULE: case T.PACKAGE: cp[i] = { tag, ref: u2() }; break;
      case T.FIELD: case T.METHOD: case T.IMETHOD: case T.NAMETYPE: case T.DYNAMIC: case T.INDY: cp[i] = { tag, a: u2(), b: u2() }; break;
      case T.MHANDLE: cp[i] = { tag, kind: u1(), ref: u2() }; break;
      default: throw new Error('bad constant tag ' + tag + ' at ' + i);
    }
  }
  const utf = (i) => cp[i].value;
  const clsName = (i) => utf(cp[i].ref);
  const access = u2();
  const name = clsName(u2());
  const sup = u2();
  const superName = sup ? clsName(sup) : null;
  const interfaces = [];
  for (let i = u2(); i > 0; i--) interfaces.push(clsName(u2()));
  const readAttrs = () => {
    const attrs = {};
    for (let i = u2(); i > 0; i--) {
      const an = utf(u2()), len = u4();
      attrs[an] = { start: o, end: o + len };
      o += len;
    }
    return attrs;
  };
  const members = () => {
    const out = [];
    for (let i = u2(); i > 0; i--) {
      const acc = u2(), nm = utf(u2()), desc = utf(u2());
      out.push({ access: acc, name: nm, desc, attrs: readAttrs() });
    }
    return out;
  };
  const fields = members();
  const methods = members();
  const classAttrs = readAttrs();

  for (const f of fields) {
    const cv = f.attrs.ConstantValue;
    if (cv) f.constantValue = dv.getUint16(cv.start);
  }
  for (const m of methods) {
    const c = m.attrs.Code;
    if (!c) continue;
    let p = c.start;
    m.maxStack = dv.getUint16(p); m.maxLocals = dv.getUint16(p + 2);
    const len = dv.getUint32(p + 4); p += 8;
    m.code = b.subarray(p, p + len); m.codeView = new DataView(b.buffer, b.byteOffset + p, len); p += len;
    const handlers = [];
    for (let k = dv.getUint16(p), q = p + 2; k > 0; k--, q += 8) {
      const ct = dv.getUint16(q + 6);
      handlers.push({ start: dv.getUint16(q), end: dv.getUint16(q + 2), handler: dv.getUint16(q + 4), type: ct ? clsName(ct) : null });
    }
    m.handlers = handlers;
  }
  const bootstrap = [];
  if (classAttrs.BootstrapMethods) {
    let p = classAttrs.BootstrapMethods.start;
    for (let k = dv.getUint16(p), q = p + 2; k > 0; k--) {
      const ref = dv.getUint16(q), argc = dv.getUint16(q + 2), args = [];
      for (let j = 0; j < argc; j++) args.push(dv.getUint16(q + 4 + j * 2));
      bootstrap.push({ ref, args });
      q += 4 + argc * 2;
    }
  }
  const sourceFile = classAttrs.SourceFile ? utf(dv.getUint16(classAttrs.SourceFile.start)) : null;
  return { major, minor, name, superName, interfaces, access, fields, methods, cp, bootstrap, sourceFile, utf, clsName };
}

// Method descriptor -> { args: ['F', 'I', 'Lx;', '[I', ...], ret }
function parseDesc(desc) {
  const args = [];
  let i = 1;
  while (desc[i] !== ')') {
    let j = i;
    while (desc[j] === '[') j++;
    if (desc[j] === 'L') j = desc.indexOf(';', j);
    args.push(desc.slice(i, j + 1));
    i = j + 1;
  }
  return { args, ret: desc.slice(i + 1) };
}

module.exports = { parseClass, parseDesc, decodeMutf8, CP: T };
