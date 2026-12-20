// Read-only ZIP/JAR reader over a Uint8Array. Works in Node and browsers: the raw-DEFLATE inflater is
// injected (zlib.inflateRawSync in Node, pako.inflateRaw / DecompressionStream-backed sync shim in browsers).
'use strict';

class Zip {
  constructor(bytes, inflateRaw) {
    this.bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.inflateRaw = inflateRaw;
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    this.entries = new Map();
    this._central();
  }
  _central() {
    const b = this.bytes, v = this.view;
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('not a zip archive');
    let count = v.getUint16(eocd + 10, true), off = v.getUint32(eocd + 16, true);
    // ZIP64 end of central directory
    if (off === 0xffffffff || count === 0xffff) {
      const loc = eocd - 20;
      if (loc >= 0 && v.getUint32(loc, true) === 0x07064b50) {
        const z = Number(v.getBigUint64(loc + 8, true));
        count = Number(v.getBigUint64(z + 32, true)); off = Number(v.getBigUint64(z + 48, true));
      }
    }
    const dec = new TextDecoder();
    for (let i = 0; i < count; i++) {
      if (v.getUint32(off, true) !== 0x02014b50) break;
      const method = v.getUint16(off + 10, true);
      const compSize = v.getUint32(off + 20, true), size = v.getUint32(off + 24, true);
      const nameLen = v.getUint16(off + 28, true), extraLen = v.getUint16(off + 30, true), commentLen = v.getUint16(off + 32, true);
      const localOff = v.getUint32(off + 42, true);
      const name = dec.decode(b.subarray(off + 46, off + 46 + nameLen));
      this.entries.set(name, { method, compSize, size, localOff });
      off += 46 + nameLen + extraLen + commentLen;
    }
  }
  has(name) { return this.entries.has(name); }
  names() { return [...this.entries.keys()]; }
  read(name) {
    const e = this.entries.get(name);
    if (!e) return null;
    const v = this.view;
    const start = e.localOff + 30 + v.getUint16(e.localOff + 26, true) + v.getUint16(e.localOff + 28, true);
    const raw = this.bytes.subarray(start, start + e.compSize);
    if (e.method === 0) return raw;
    if (e.method === 8) { const out = this.inflateRaw(raw); return out instanceof Uint8Array ? out : new Uint8Array(out); }
    throw new Error('unsupported zip method ' + e.method + ' for ' + name);
  }
  text(name) { const b = this.read(name); return b ? new TextDecoder().decode(b) : null; }
}

// Class path over the client jar plus the server jar's libraries: 1.18+ servers bundle library jars under
// META-INF/libraries (and the game under META-INF/versions); older servers are fat jars with libraries shaded in.
function serverLibraries(server, inflateRaw) {
  const jars = [];
  for (const name of server.names()) {
    if (/^META-INF\/libraries\/.+\.jar$/.test(name)) jars.push(new Zip(server.read(name), inflateRaw));
  }
  return jars.length ? jars : [server];
}

function classpathOf(zips) {
  return zips.map((z) => (internalName) => z.read(internalName + '.class'));
}

module.exports = { Zip, serverLibraries, classpathOf };
