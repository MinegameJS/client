// Mojang ProGuard mappings (client.txt): named <-> obfuscated classes, fields and methods.
'use strict';

const PRIM = { void: 'V', boolean: 'Z', byte: 'B', char: 'C', short: 'S', int: 'I', long: 'J', float: 'F', double: 'D' };

class Mappings {
  constructor(text) {
    this.classes = new Map(); // named (dots) -> obf (dots)
    this.named = new Map(); // obf -> named
    this.fields = new Map(); // named class -> Map(field name -> obf)
    this.methods = new Map(); // named class -> Map('name(named,arg,types)' -> obf)
    let owner = null;
    for (const line of text.split('\n')) {
      if (!line || line[0] === '#') continue;
      if (line[0] !== ' ') {
        const m = /^(\S+) -> (\S+):$/.exec(line);
        if (!m) continue;
        owner = m[1];
        this.classes.set(m[1], m[2]); this.named.set(m[2], m[1]);
        continue;
      }
      if (!owner) continue;
      const m = /^\s+(?:\d+:\d+:)*(\S+) ([^ (]+)(\(([^)]*)\))?(?::\d+:\d+)* -> (\S+)$/.exec(line);
      if (!m) continue;
      const [, type, name, isMethod, args, obf] = m;
      if (isMethod) {
        let map = this.methods.get(owner); if (!map) this.methods.set(owner, (map = new Map()));
        map.set(name + '(' + args + ')', { obf, ret: type, args: args ? args.split(',') : [] });
      } else {
        let map = this.fields.get(owner); if (!map) this.fields.set(owner, (map = new Map()));
        map.set(name, { obf, type });
      }
    }
  }
  cls(named) { return (this.classes.get(named) || named).replace(/\./g, '/'); }
  typeDesc(t) {
    let dims = '';
    while (t.endsWith('[]')) { dims += '['; t = t.slice(0, -2); }
    return dims + (PRIM[t] || 'L' + this.cls(t) + ';');
  }
  // obfuscated 'name(desc)' for a named method; args are named Java types ('int', 'net.minecraft.core.Direction')
  method(owner, name, args = []) {
    const e = (this.methods.get(owner) || new Map()).get(name + '(' + args.join(',') + ')');
    if (!e) return null;
    return e.obf + '(' + e.args.map((a) => this.typeDesc(a)).join('') + ')' + this.typeDesc(e.ret);
  }
  field(owner, name) { const e = (this.fields.get(owner) || new Map()).get(name); return e ? e.obf : null; }
}

module.exports = { Mappings };
