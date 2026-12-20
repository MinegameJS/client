// java.util collections, java.util.function, java.util.stream and Optional for the build-time JVM.
// HashMap/HashSet reproduce OpenJDK's bucket layout and resize splitting, so iteration order (which ends up in
// extracted data) matches HotSpot exactly.
'use strict';
const { JObj, JArray } = require('../jvm');

// ---- OpenJDK HashMap ---------------------------------------------------------------------------------------
const tableSizeFor = (c) => { let n = -1 >>> Math.clz32(c - 1); n = n < 0 ? 1 : n >= 1073741824 ? 1073741824 : n + 1; return c <= 1 ? 1 : n; };
class JHashMap {
  constructor(jvm, initialCapacity, linked) {
    this.jvm = jvm; this.table = null; this.size = 0; this.loadFactor = 0.75;
    this.threshold = initialCapacity === undefined ? 0 : tableSizeFor(Math.max(0, initialCapacity));
    this.linked = !!linked; this.head = null; this.tail = null; this.accessOrder = false;
  }
  static spread(jvm, k) { if (k === null) return 0; const h = jvm.jhash(k); return h ^ (h >>> 16); }
  eq(a, b) { return a === b || (a !== null && b !== null && typeof a !== 'string' && this.jvm.jequals(a, b)); }
  find(k) {
    if (!this.table) return null;
    const h = JHashMap.spread(this.jvm, k);
    for (let e = this.table[(this.table.length - 1) & h]; e; e = e.next) if (e.hash === h && this.eq(e.key, k)) return e;
    return null;
  }
  get(k) { const e = this.find(k); if (e && this.accessOrder) this._touch(e); return e ? e.value : undefined; }
  has(k) { return !!this.find(k); }
  put(k, v, onlyIfAbsent) {
    if (!this.table) this.resize();
    const h = JHashMap.spread(this.jvm, k), i = (this.table.length - 1) & h;
    let e = this.table[i], last = null;
    for (; e; last = e, e = e.next) {
      if (e.hash === h && this.eq(e.key, k)) {
        const old = e.value;
        if (!onlyIfAbsent || old === null) e.value = v;
        if (this.accessOrder) this._touch(e);
        return old;
      }
    }
    const n = { hash: h, key: k, value: v, next: null, before: null, after: null };
    if (last) last.next = n; else this.table[i] = n;
    if (this.linked) { if (this.tail) { this.tail.after = n; n.before = this.tail; } else this.head = n; this.tail = n; }
    if (++this.size > this.threshold) this.resize();
    return undefined;
  }
  _touch(e) {
    if (this.tail === e) return;
    this._unlinkOrder(e);
    e.before = this.tail; e.after = null; if (this.tail) this.tail.after = e; else this.head = e; this.tail = e;
  }
  _unlinkOrder(e) {
    if (e.before) e.before.after = e.after; else this.head = e.after;
    if (e.after) e.after.before = e.before; else this.tail = e.before;
  }
  remove(k) {
    if (!this.table) return undefined;
    const h = JHashMap.spread(this.jvm, k), i = (this.table.length - 1) & h;
    for (let e = this.table[i], p = null; e; p = e, e = e.next) {
      if (e.hash === h && this.eq(e.key, k)) {
        if (p) p.next = e.next; else this.table[i] = e.next;
        if (this.linked) this._unlinkOrder(e);
        this.size--;
        return e.value;
      }
    }
    return undefined;
  }
  clear() { if (this.table) this.table.fill(null); this.size = 0; this.head = this.tail = null; }
  resize() {
    const old = this.table, oldCap = old ? old.length : 0, oldThr = this.threshold;
    let newCap, newThr = 0;
    if (oldCap > 0) {
      if (oldCap >= 1073741824) { this.threshold = 2147483647; return; }
      newCap = oldCap << 1;
      if (newCap < 1073741824 && oldCap >= 16) newThr = oldThr << 1;
    } else if (oldThr > 0) newCap = oldThr;
    else { newCap = 16; newThr = 12; }
    if (newThr === 0) { const ft = Math.fround(newCap * 0.75); newThr = newCap < 1073741824 && ft < 1073741824 ? Math.trunc(ft) : 2147483647; }
    this.threshold = newThr;
    const t = new Array(newCap).fill(null);
    this.table = t;
    if (old) {
      for (let j = 0; j < oldCap; j++) {
        let e = old[j];
        if (!e) continue;
        if (!e.next) { t[e.hash & (newCap - 1)] = e; continue; }
        let loH = null, loT = null, hiH = null, hiT = null;
        for (let n; e; e = n) {
          n = e.next; e.next = null;
          if ((e.hash & oldCap) === 0) { if (loT) loT.next = e; else loH = e; loT = e; } else { if (hiT) hiT.next = e; else hiH = e; hiT = e; }
        }
        if (loH) t[j] = loH;
        if (hiH) t[j + oldCap] = hiH;
      }
    }
  }
  // putMapEntries sizing (HashMap(Map), putAll on an empty map)
  presize(s) {
    if (!this.table) {
      const ft = s / 0.75 + 1, t = ft < 1073741824 ? Math.trunc(ft) : 1073741824;
      if (t > this.threshold) this.threshold = tableSizeFor(t);
    } else { while (s > this.threshold && this.table.length < 1073741824) this.resize(); }
  }
  *entries() {
    if (this.linked) { for (let e = this.head; e; e = e.after) yield e; return; }
    if (!this.table) return;
    for (const b of this.table) for (let e = b; e; e = e.next) yield e;
  }
}

// TreeMap as a sorted array (binary search on the comparator)
class JTreeMap {
  constructor(jvm, comparator) { this.jvm = jvm; this.cmpObj = comparator; this.keys = []; this.vals = []; }
  cmp(a, b) {
    if (this.cmpObj) return this.jvm.call(this.cmpObj, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', a, b);
    if (a === null || b === null) throw this.jvm.makeThrown('java/lang/NullPointerException', 'TreeMap null key');
    return this.jvm.call(a, 'compareTo(Ljava/lang/Object;)I', b);
  }
  idx(k) { let lo = 0, hi = this.keys.length - 1; while (lo <= hi) { const mid = (lo + hi) >> 1, c = this.cmp(this.keys[mid], k); if (c < 0) lo = mid + 1; else if (c > 0) hi = mid - 1; else return mid; } return -(lo + 1); }
  get size() { return this.keys.length; }
  get(k) { const i = this.idx(k); return i >= 0 ? this.vals[i] : undefined; }
  has(k) { return this.idx(k) >= 0; }
  put(k, v, onlyIfAbsent) { const i = this.idx(k); if (i >= 0) { const o = this.vals[i]; if (!onlyIfAbsent || o === null) this.vals[i] = v; return o; } this.keys.splice(-i - 1, 0, k); this.vals.splice(-i - 1, 0, v); return undefined; }
  remove(k) { const i = this.idx(k); if (i < 0) return undefined; const o = this.vals[i]; this.keys.splice(i, 1); this.vals.splice(i, 1); return o; }
  clear() { this.keys = []; this.vals = []; }
  presize() {}
  *entries() { for (let i = 0; i < this.keys.length; i++) { const self = this, k = this.keys[i]; yield { key: k, get value() { return self.vals[self.idx(k)]; }, set value(v) { self.vals[self.idx(k)] = v; } }; } }
}

// Insertion-ordered map keyed by identity (IdentityHashMap, EnumMap ordering handled by caller)
class JIdentityMap {
  constructor(jvm, ordinalSort) { this.jvm = jvm; this.m = new Map(); this.ordinalSort = ordinalSort; }
  get size() { return this.m.size; }
  get(k) { const e = this.m.get(k); return e ? e.value : undefined; }
  has(k) { return this.m.has(k); }
  put(k, v, onlyIfAbsent) { const e = this.m.get(k); if (e) { const o = e.value; if (!onlyIfAbsent || o === null) e.value = v; return o; } this.m.set(k, { key: k, value: v }); return undefined; }
  remove(k) { const e = this.m.get(k); if (!e) return undefined; this.m.delete(k); return e.value; }
  clear() { this.m.clear(); }
  presize() {}
  *entries() {
    const list = [...this.m.values()];
    if (this.ordinalSort) list.sort((a, b) => a.key.f['java/lang/Enum.ordinal'] - b.key.f['java/lang/Enum.ordinal']);
    yield* list;
  }
}

function install(jvm) {
  const def = (n, s) => jvm.def(n, s);
  const S = (fn) => { fn.isStatic = true; return fn; };
  const OBJ = 'Ljava/lang/Object;';
  const str = (v) => jvm.str(v);

  // ---- JS-backed functional objects and iterators ----------------------------------------------------------
  const fnClasses = new Map();
  jvm.jsfn = (iface, fn) => {
    let rt = fnClasses.get(iface);
    if (!rt) {
      rt = jvm.syntheticClass('mcjs/fn/' + iface.replace(/\//g, '_'), [iface]);
      rt.lambdaTarget = (sig) => ({ cls: rt, name: sig.slice(0, sig.indexOf('(')), desc: sig.slice(sig.indexOf('(')), access: 1, file: null, native: (j, self, ...args) => self.jsfn(...args) });
      // only abstract methods route to the JS function; defaults (andThen, ...) stay real
      fnClasses.set(iface, rt);
    }
    const o = new JObj(rt); o.jsfn = fn; return o;
  };
  // Iterator over a JS generator/iterable
  def('mcjs/Iter', { interfaces: ['java/util/Iterator', 'java/util/ListIterator'], methods: {
    'hasNext()Z': (j, self) => { self._fill(); return self.peek.done ? 0 : 1; },
    'next()Ljava/lang/Object;': (j, self) => { self._fill(); if (self.peek.done) throw jvm.makeThrown('java/util/NoSuchElementException', null); const v = self.peek.value; self.last = v; self.peek = null; self.index++; return v; },
    'remove()V': (j, self) => { if (!self.removeFn) throw jvm.makeThrown('java/lang/UnsupportedOperationException', 'remove'); self.removeFn(self.last); self.index--; },
    'nextIndex()I': (j, self) => self.index,
    'previousIndex()I': (j, self) => self.index - 1,
    'forEachRemaining(Ljava/util/function/Consumer;)V': (j, self, fn) => { while (jvm.call(self, 'hasNext()Z')) jvm.call(fn, 'accept(Ljava/lang/Object;)V', jvm.call(self, 'next()Ljava/lang/Object;')); },
  } });
  jvm.iter = (iterable, removeFn) => {
    const o = jvm.newObject('mcjs/Iter');
    o.it = iterable[Symbol.iterator](); o.peek = null; o.index = 0; o.removeFn = removeFn || null;
    o._fill = function () { if (!this.peek) this.peek = this.it.next(); };
    return o;
  };
  // Java Iterable/array/collection -> JS array (snapshot)
  jvm.toJsArray = (v) => {
    if (v === null) throw jvm.makeThrown('java/lang/NullPointerException', 'collection');
    if (v instanceof JArray) return Array.from(v.a);
    if (v.list) return v.list.slice();
    if (v.map && v.map.entries && v.view === undefined) return [...v.map.entries()].map((e) => e.key);
    const out = [], it = jvm.call(v, 'iterator()Ljava/util/Iterator;');
    while (jvm.call(it, 'hasNext()Z')) out.push(jvm.call(it, 'next()Ljava/lang/Object;'));
    return out;
  };
  jvm.objectArray = (list, desc = OBJ) => { const a = jvm.newArray(desc, list.length); for (let i = 0; i < list.length; i++) a.a[i] = list[i]; return a; };

  // ---- interfaces with default methods ---------------------------------------------------------------------
  def('java/util/Iterator', { interface: true, methods: {
    'remove()V': () => { throw jvm.makeThrown('java/lang/UnsupportedOperationException', 'remove'); },
    'forEachRemaining(Ljava/util/function/Consumer;)V': (j, self, fn) => { while (jvm.call(self, 'hasNext()Z')) jvm.call(fn, 'accept(Ljava/lang/Object;)V', jvm.call(self, 'next()Ljava/lang/Object;')); },
  } });
  def('java/util/ListIterator', { interface: true, interfaces: ['java/util/Iterator'], methods: {} });
  def('java/util/RandomAccess', { interface: true, methods: {} });
  def('java/util/Collection', { interface: true, interfaces: ['java/lang/Iterable'], methods: {
    'stream()Ljava/util/stream/Stream;': (j, self) => jvm.streamOf(jvm.toJsArray(self)),
    'parallelStream()Ljava/util/stream/Stream;': (j, self) => jvm.streamOf(jvm.toJsArray(self)),
    'removeIf(Ljava/util/function/Predicate;)Z': (j, self, p) => {
      let removed = 0;
      const it = jvm.call(self, 'iterator()Ljava/util/Iterator;');
      while (jvm.call(it, 'hasNext()Z')) if (jvm.call(p, 'test(Ljava/lang/Object;)Z', jvm.call(it, 'next()Ljava/lang/Object;'))) { jvm.call(it, 'remove()V'); removed = 1; }
      return removed;
    },
    'toArray(Ljava/util/function/IntFunction;)[Ljava/lang/Object;': (j, self, gen) => { const items = jvm.toJsArray(self); const a = jvm.call(gen, 'apply(I)Ljava/lang/Object;', 0); return jvm.objectArray(items, a.cls.elem); },
  } });
  def('java/util/SequencedCollection', { interface: true, interfaces: ['java/util/Collection'], methods: {} });
  def('java/util/List', { interface: true, interfaces: ['java/util/SequencedCollection', 'java/util/Collection'], methods: {
    'sort(Ljava/util/Comparator;)V': (j, self, c) => {
      const items = jvm.toJsArray(self);
      jvm.sortJs(items, c);
      for (let i = 0; i < items.length; i++) jvm.call(self, 'set(ILjava/lang/Object;)Ljava/lang/Object;', i, items[i]);
    },
    'replaceAll(Ljava/util/function/UnaryOperator;)V': (j, self, op) => { const n = jvm.call(self, 'size()I'); for (let i = 0; i < n; i++) jvm.call(self, 'set(ILjava/lang/Object;)Ljava/lang/Object;', i, jvm.call(op, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', jvm.call(self, 'get(I)Ljava/lang/Object;', i))); },
    'getFirst()Ljava/lang/Object;': (j, self) => { if (jvm.call(self, 'isEmpty()Z')) throw jvm.makeThrown('java/util/NoSuchElementException', null); return jvm.call(self, 'get(I)Ljava/lang/Object;', 0); },
    'getLast()Ljava/lang/Object;': (j, self) => { const n = jvm.call(self, 'size()I'); if (!n) throw jvm.makeThrown('java/util/NoSuchElementException', null); return jvm.call(self, 'get(I)Ljava/lang/Object;', n - 1); },
    'reversed()Ljava/util/List;': (j, self) => immutableList(jvm.toJsArray(self).reverse()),
    'spliterator()Ljava/util/Spliterator;': (j, self) => jvm.makeSpliterator(self),
    'copyOf(Ljava/util/Collection;)Ljava/util/List;': S((j, c) => immutableList(nonNull(jvm.toJsArray(c)))),
    'of([Ljava/lang/Object;)Ljava/util/List;': S((j, a) => immutableList(nonNull(Array.from(a.a)))),
  } });
  for (let n = 0; n <= 10; n++) jvm.def('java/util/List', { methods: { ['of(' + OBJ.repeat(n) + ')Ljava/util/List;']: S((j, ...a) => immutableList(nonNull(a))) } });
  const nonNull = (a) => { if (a.some((x) => x === null)) throw jvm.makeThrown('java/lang/NullPointerException', null); return a; };
  def('java/util/Set', { interface: true, interfaces: ['java/util/Collection'], methods: {
    'copyOf(Ljava/util/Collection;)Ljava/util/Set;': S((j, c) => immutableSet(nonNull(jvm.toJsArray(c)), true)),
    'of([Ljava/lang/Object;)Ljava/util/Set;': S((j, a) => immutableSet(nonNull(Array.from(a.a)))),
    'spliterator()Ljava/util/Spliterator;': (j, self) => jvm.makeSpliterator(self),
  } });
  for (let n = 0; n <= 10; n++) jvm.def('java/util/Set', { methods: { ['of(' + OBJ.repeat(n) + ')Ljava/util/Set;']: S((j, ...a) => immutableSet(nonNull(a))) } });
  def('java/util/SequencedSet', { interface: true, interfaces: ['java/util/Set', 'java/util/SequencedCollection'], methods: {} });
  def('java/util/SortedSet', { interface: true, interfaces: ['java/util/Set'], methods: {} });
  def('java/util/NavigableSet', { interface: true, interfaces: ['java/util/SortedSet'], methods: {} });
  def('java/util/Queue', { interface: true, interfaces: ['java/util/Collection'], methods: {} });
  def('java/util/Deque', { interface: true, interfaces: ['java/util/Queue', 'java/util/SequencedCollection'], methods: {} });

  const mapDefaults = {
    'getOrDefault(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k, d) => {
      const v = jvm.call(self, 'get(Ljava/lang/Object;)Ljava/lang/Object;', k);
      return v !== null || jvm.call(self, 'containsKey(Ljava/lang/Object;)Z', k) ? v : d;
    },
    'putIfAbsent(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k, v) => {
      const o = jvm.call(self, 'get(Ljava/lang/Object;)Ljava/lang/Object;', k);
      if (o === null) jvm.call(self, 'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', k, v);
      return o;
    },
    'computeIfAbsent(Ljava/lang/Object;Ljava/util/function/Function;)Ljava/lang/Object;': (j, self, k, fn) => {
      let v = jvm.call(self, 'get(Ljava/lang/Object;)Ljava/lang/Object;', k);
      if (v === null) { v = jvm.call(fn, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', k); if (v !== null) jvm.call(self, 'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', k, v); }
      return v;
    },
    'computeIfPresent(Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;': (j, self, k, fn) => {
      const o = jvm.call(self, 'get(Ljava/lang/Object;)Ljava/lang/Object;', k);
      if (o === null) return null;
      const v = jvm.call(fn, 'apply(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', k, o);
      if (v === null) jvm.call(self, 'remove(Ljava/lang/Object;)Ljava/lang/Object;', k); else jvm.call(self, 'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', k, v);
      return v;
    },
    'compute(Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;': (j, self, k, fn) => {
      const o = jvm.call(self, 'get(Ljava/lang/Object;)Ljava/lang/Object;', k);
      const v = jvm.call(fn, 'apply(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', k, o);
      if (v === null) { if (o !== null || jvm.call(self, 'containsKey(Ljava/lang/Object;)Z', k)) jvm.call(self, 'remove(Ljava/lang/Object;)Ljava/lang/Object;', k); }
      else jvm.call(self, 'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', k, v);
      return v;
    },
    'merge(Ljava/lang/Object;Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;': (j, self, k, v, fn) => {
      const o = jvm.call(self, 'get(Ljava/lang/Object;)Ljava/lang/Object;', k);
      const n = o === null ? v : jvm.call(fn, 'apply(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', o, v);
      if (n === null) jvm.call(self, 'remove(Ljava/lang/Object;)Ljava/lang/Object;', k); else jvm.call(self, 'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', k, n);
      return n;
    },
    'forEach(Ljava/util/function/BiConsumer;)V': (j, self, fn) => {
      for (const e of jvm.toJsArray(jvm.call(self, 'entrySet()Ljava/util/Set;'))) jvm.call(fn, 'accept(Ljava/lang/Object;Ljava/lang/Object;)V', jvm.call(e, 'getKey()Ljava/lang/Object;'), jvm.call(e, 'getValue()Ljava/lang/Object;'));
    },
    'replaceAll(Ljava/util/function/BiFunction;)V': (j, self, fn) => {
      for (const e of jvm.toJsArray(jvm.call(self, 'entrySet()Ljava/util/Set;'))) jvm.call(e, 'setValue(Ljava/lang/Object;)Ljava/lang/Object;', jvm.call(fn, 'apply(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', jvm.call(e, 'getKey()Ljava/lang/Object;'), jvm.call(e, 'getValue()Ljava/lang/Object;')));
    },
    'remove(Ljava/lang/Object;Ljava/lang/Object;)Z': (j, self, k, v) => {
      if (jvm.call(self, 'containsKey(Ljava/lang/Object;)Z', k) && jvm.jequals(jvm.call(self, 'get(Ljava/lang/Object;)Ljava/lang/Object;', k), v)) { jvm.call(self, 'remove(Ljava/lang/Object;)Ljava/lang/Object;', k); return 1; }
      return 0;
    },
    'replace(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k, v) => (jvm.call(self, 'containsKey(Ljava/lang/Object;)Z', k) ? jvm.call(self, 'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', k, v) : null),
  };
  def('java/util/Map', { interface: true, methods: {
    ...mapDefaults,
    'of()Ljava/util/Map;': S(() => immutableMap([])),
    'ofEntries([Ljava/util/Map$Entry;)Ljava/util/Map;': S((j, a) => immutableMap(Array.from(a.a).map((e) => [jvm.call(e, 'getKey()Ljava/lang/Object;'), jvm.call(e, 'getValue()Ljava/lang/Object;')]))),
    'entry(Ljava/lang/Object;Ljava/lang/Object;)Ljava/util/Map$Entry;': S((j, k, v) => entry(k, v, false)),
    'copyOf(Ljava/util/Map;)Ljava/util/Map;': S((j, m) => immutableMap(jvm.toJsArray(jvm.call(m, 'entrySet()Ljava/util/Set;')).map((e) => [jvm.call(e, 'getKey()Ljava/lang/Object;'), jvm.call(e, 'getValue()Ljava/lang/Object;')]))),
  } });
  for (let n = 1; n <= 10; n++) jvm.def('java/util/Map', { methods: { ['of(' + OBJ.repeat(2 * n) + ')Ljava/util/Map;']: S((j, ...a) => { const pairs = []; for (let i = 0; i < a.length; i += 2) pairs.push([a[i], a[i + 1]]); return immutableMap(pairs); }) } });
  def('java/util/SequencedMap', { interface: true, interfaces: ['java/util/Map'], methods: {} });
  def('java/util/SortedMap', { interface: true, interfaces: ['java/util/SequencedMap', 'java/util/Map'], methods: {} });
  def('java/util/NavigableMap', { interface: true, interfaces: ['java/util/SortedMap'], methods: {} });
  def('java/util/concurrent/ConcurrentMap', { interface: true, interfaces: ['java/util/Map'], methods: {} });
  def('java/util/Map$Entry', { interface: true, methods: {
    'comparingByKey()Ljava/util/Comparator;': S(() => jvm.jsfn('java/util/Comparator', (a, b) => jvm.call(jvm.call(a, 'getKey()Ljava/lang/Object;'), 'compareTo(Ljava/lang/Object;)I', jvm.call(b, 'getKey()Ljava/lang/Object;')))),
    'comparingByValue()Ljava/util/Comparator;': S(() => jvm.jsfn('java/util/Comparator', (a, b) => jvm.call(jvm.call(a, 'getValue()Ljava/lang/Object;'), 'compareTo(Ljava/lang/Object;)I', jvm.call(b, 'getValue()Ljava/lang/Object;')))),
    'comparingByKey(Ljava/util/Comparator;)Ljava/util/Comparator;': S((j, c) => jvm.jsfn('java/util/Comparator', (a, b) => jvm.call(c, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', jvm.call(a, 'getKey()Ljava/lang/Object;'), jvm.call(b, 'getKey()Ljava/lang/Object;')))),
    'comparingByValue(Ljava/util/Comparator;)Ljava/util/Comparator;': S((j, c) => jvm.jsfn('java/util/Comparator', (a, b) => jvm.call(c, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', jvm.call(a, 'getValue()Ljava/lang/Object;'), jvm.call(b, 'getValue()Ljava/lang/Object;')))),
  } });

  // ---- entries ---------------------------------------------------------------------------------------------
  const entryMethods = {
    'getKey()Ljava/lang/Object;': (j, self) => self.e.key,
    'getValue()Ljava/lang/Object;': (j, self) => self.e.value,
    'setValue(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, v) => { if (self.ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); const o = self.e.value; self.e.value = v; return o; },
    'hashCode()I': (j, self) => jvm.jhash(self.e.key) ^ jvm.jhash(self.e.value),
    'equals(Ljava/lang/Object;)Z': (j, self, o) => (o !== null && jvm.isInstance(o, 'java/util/Map$Entry') && jvm.jequals(self.e.key, jvm.call(o, 'getKey()Ljava/lang/Object;')) && jvm.jequals(self.e.value, jvm.call(o, 'getValue()Ljava/lang/Object;')) ? 1 : 0),
    'toString()Ljava/lang/String;': (j, self) => str(self.e.key) + '=' + str(self.e.value),
  };
  def('java/util/AbstractMap$SimpleEntry', { interfaces: ['java/util/Map$Entry', 'java/io/Serializable'], methods: {
    ...entryMethods,
    '<init>(Ljava/lang/Object;Ljava/lang/Object;)V': (j, self, k, v) => { self.e = { key: k, value: v }; },
    '<init>(Ljava/util/Map$Entry;)V': (j, self, e) => { self.e = { key: jvm.call(e, 'getKey()Ljava/lang/Object;'), value: jvm.call(e, 'getValue()Ljava/lang/Object;') }; },
  } });
  def('java/util/AbstractMap$SimpleImmutableEntry', { interfaces: ['java/util/Map$Entry', 'java/io/Serializable'], methods: {
    ...entryMethods,
    '<init>(Ljava/lang/Object;Ljava/lang/Object;)V': (j, self, k, v) => { self.e = { key: k, value: v }; self.ro = true; },
  } });
  const entry = (k, v, ro, live) => { const o = jvm.newObject(ro ? 'java/util/AbstractMap$SimpleImmutableEntry' : 'java/util/AbstractMap$SimpleEntry'); o.e = live || { key: k, value: v }; o.ro = ro; return o; };
  jvm.mapEntry = entry;

  // ---- abstract skeletons (for bytecode subclasses) --------------------------------------------------------
  const collectionToString = (items) => '[' + items.map(str).join(', ') + ']';
  def('java/util/AbstractCollection', { abstract: true, interfaces: ['java/util/Collection'], methods: {
    '<init>()V': () => undefined,
    'isEmpty()Z': (j, self) => (jvm.call(self, 'size()I') === 0 ? 1 : 0),
    'contains(Ljava/lang/Object;)Z': (j, self, o) => (jvm.toJsArray(self).some((x) => jvm.jequals(o, x)) ? 1 : 0),
    'containsAll(Ljava/util/Collection;)Z': (j, self, c) => (jvm.toJsArray(c).every((x) => jvm.call(self, 'contains(Ljava/lang/Object;)Z', x)) ? 1 : 0),
    'addAll(Ljava/util/Collection;)Z': (j, self, c) => { let ch = 0; for (const x of jvm.toJsArray(c)) if (jvm.call(self, 'add(Ljava/lang/Object;)Z', x)) ch = 1; return ch; },
    'add(Ljava/lang/Object;)Z': () => { throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); },
    'remove(Ljava/lang/Object;)Z': (j, self, o) => { const it = jvm.call(self, 'iterator()Ljava/util/Iterator;'); while (jvm.call(it, 'hasNext()Z')) if (jvm.jequals(o, jvm.call(it, 'next()Ljava/lang/Object;'))) { jvm.call(it, 'remove()V'); return 1; } return 0; },
    'removeAll(Ljava/util/Collection;)Z': (j, self, c) => { let ch = 0; const it = jvm.call(self, 'iterator()Ljava/util/Iterator;'); while (jvm.call(it, 'hasNext()Z')) if (jvm.call(c, 'contains(Ljava/lang/Object;)Z', jvm.call(it, 'next()Ljava/lang/Object;'))) { jvm.call(it, 'remove()V'); ch = 1; } return ch; },
    'retainAll(Ljava/util/Collection;)Z': (j, self, c) => { let ch = 0; const it = jvm.call(self, 'iterator()Ljava/util/Iterator;'); while (jvm.call(it, 'hasNext()Z')) if (!jvm.call(c, 'contains(Ljava/lang/Object;)Z', jvm.call(it, 'next()Ljava/lang/Object;'))) { jvm.call(it, 'remove()V'); ch = 1; } return ch; },
    'clear()V': (j, self) => { const it = jvm.call(self, 'iterator()Ljava/util/Iterator;'); while (jvm.call(it, 'hasNext()Z')) { jvm.call(it, 'next()Ljava/lang/Object;'); jvm.call(it, 'remove()V'); } },
    'toArray()[Ljava/lang/Object;': (j, self) => jvm.objectArray(jvm.toJsArray(self)),
    'toArray([Ljava/lang/Object;)[Ljava/lang/Object;': (j, self, a) => { const items = jvm.toJsArray(self); if (a.a.length >= items.length) { items.forEach((x, i) => { a.a[i] = x; }); if (a.a.length > items.length) a.a[items.length] = null; return a; } return jvm.objectArray(items, a.cls.elem); },
    'toString()Ljava/lang/String;': (j, self) => collectionToString(jvm.toJsArray(self)),
  } });
  def('java/util/AbstractList', { abstract: true, super: 'java/util/AbstractCollection', interfaces: ['java/util/List'], methods: {
    '<init>()V': () => undefined,
    'add(Ljava/lang/Object;)Z': (j, self, o) => { jvm.call(self, 'add(ILjava/lang/Object;)V', jvm.call(self, 'size()I'), o); return 1; },
    'add(ILjava/lang/Object;)V': () => { throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); },
    'set(ILjava/lang/Object;)Ljava/lang/Object;': () => { throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); },
    'remove(I)Ljava/lang/Object;': () => { throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); },
    'iterator()Ljava/util/Iterator;': (j, self) => listIter(self, 0),
    'listIterator()Ljava/util/ListIterator;': (j, self) => listIter(self, 0),
    'listIterator(I)Ljava/util/ListIterator;': (j, self, i) => listIter(self, i),
    'indexOf(Ljava/lang/Object;)I': (j, self, o) => { const n = jvm.call(self, 'size()I'); for (let i = 0; i < n; i++) if (jvm.jequals(o, jvm.call(self, 'get(I)Ljava/lang/Object;', i))) return i; return -1; },
    'lastIndexOf(Ljava/lang/Object;)I': (j, self, o) => { for (let i = jvm.call(self, 'size()I') - 1; i >= 0; i--) if (jvm.jequals(o, jvm.call(self, 'get(I)Ljava/lang/Object;', i))) return i; return -1; },
    'contains(Ljava/lang/Object;)Z': (j, self, o) => (jvm.call(self, 'indexOf(Ljava/lang/Object;)I', o) >= 0 ? 1 : 0),
    'clear()V': (j, self) => { for (let i = jvm.call(self, 'size()I') - 1; i >= 0; i--) jvm.call(self, 'remove(I)Ljava/lang/Object;', i); },
    'equals(Ljava/lang/Object;)Z': (j, self, o) => listEquals(self, o),
    'hashCode()I': (j, self) => listHash(jvm.toJsArray(self)),
    'subList(II)Ljava/util/List;': (j, self, a, b) => arrayList(jvm.toJsArray(self).slice(a, b)),
    'addAll(ILjava/util/Collection;)Z': (j, self, i, c) => { const items = jvm.toJsArray(c); items.forEach((x, k) => jvm.call(self, 'add(ILjava/lang/Object;)V', i + k, x)); return items.length ? 1 : 0; },
  } });
  def('java/util/AbstractSequentialList', { abstract: true, super: 'java/util/AbstractList', methods: { '<init>()V': () => undefined } });
  def('java/util/AbstractSet', { abstract: true, super: 'java/util/AbstractCollection', interfaces: ['java/util/Set'], methods: {
    '<init>()V': () => undefined,
    'equals(Ljava/lang/Object;)Z': (j, self, o) => setEquals(self, o),
    'hashCode()I': (j, self) => jvm.toJsArray(self).reduce((h, x) => (h + jvm.jhash(x)) | 0, 0),
  } });
  def('java/util/AbstractQueue', { abstract: true, super: 'java/util/AbstractCollection', interfaces: ['java/util/Queue'], methods: { '<init>()V': () => undefined } });
  def('java/util/AbstractMap', { abstract: true, interfaces: ['java/util/Map'], methods: {
    '<init>()V': () => undefined,
    'size()I': (j, self) => jvm.call(jvm.call(self, 'entrySet()Ljava/util/Set;'), 'size()I'),
    'isEmpty()Z': (j, self) => (jvm.call(self, 'size()I') === 0 ? 1 : 0),
    'get(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k) => { for (const e of jvm.toJsArray(jvm.call(self, 'entrySet()Ljava/util/Set;'))) if (jvm.jequals(k, jvm.call(e, 'getKey()Ljava/lang/Object;'))) return jvm.call(e, 'getValue()Ljava/lang/Object;'); return null; },
    'containsKey(Ljava/lang/Object;)Z': (j, self, k) => (jvm.toJsArray(jvm.call(self, 'entrySet()Ljava/util/Set;')).some((e) => jvm.jequals(k, jvm.call(e, 'getKey()Ljava/lang/Object;'))) ? 1 : 0),
    'containsValue(Ljava/lang/Object;)Z': (j, self, v) => (jvm.toJsArray(jvm.call(self, 'entrySet()Ljava/util/Set;')).some((e) => jvm.jequals(v, jvm.call(e, 'getValue()Ljava/lang/Object;'))) ? 1 : 0),
    'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;': () => { throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); },
    'putAll(Ljava/util/Map;)V': (j, self, m) => { for (const e of jvm.toJsArray(jvm.call(m, 'entrySet()Ljava/util/Set;'))) jvm.call(self, 'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', jvm.call(e, 'getKey()Ljava/lang/Object;'), jvm.call(e, 'getValue()Ljava/lang/Object;')); },
    'keySet()Ljava/util/Set;': (j, self) => immutableSet(jvm.toJsArray(jvm.call(self, 'entrySet()Ljava/util/Set;')).map((e) => jvm.call(e, 'getKey()Ljava/lang/Object;')), true),
    'values()Ljava/util/Collection;': (j, self) => immutableList(jvm.toJsArray(jvm.call(self, 'entrySet()Ljava/util/Set;')).map((e) => jvm.call(e, 'getValue()Ljava/lang/Object;'))),
    'equals(Ljava/lang/Object;)Z': (j, self, o) => mapEquals(self, o),
    'hashCode()I': (j, self) => jvm.toJsArray(jvm.call(self, 'entrySet()Ljava/util/Set;')).reduce((h, e) => (h + jvm.jhash(e)) | 0, 0),
    'toString()Ljava/lang/String;': (j, self) => '{' + jvm.toJsArray(jvm.call(self, 'entrySet()Ljava/util/Set;')).map((e) => str(jvm.call(e, 'getKey()Ljava/lang/Object;')) + '=' + str(jvm.call(e, 'getValue()Ljava/lang/Object;'))).join(', ') + '}',
  } });
  const listIter = (self, start) => {
    const o = jvm.newObject('mcjs/Iter');
    let i = start;
    o.it = { next: () => (i < jvm.call(self, 'size()I') ? { done: false, value: jvm.call(self, 'get(I)Ljava/lang/Object;', i++) } : { done: true }) };
    o.peek = null; o.index = start;
    o.removeFn = () => { i--; jvm.call(self, 'remove(I)Ljava/lang/Object;', i); };
    o._fill = function () { if (!this.peek) this.peek = this.it.next(); };
    return o;
  };
  const listHash = (items) => { let h = 1; for (const x of items) h = (Math.imul(31, h) + jvm.jhash(x)) | 0; return h; };
  const listEquals = (self, o) => {
    if (self === o) return 1;
    if (o === null || !jvm.isInstance(o, 'java/util/List')) return 0;
    const a = jvm.toJsArray(self), b = jvm.toJsArray(o);
    return a.length === b.length && a.every((x, i) => jvm.jequals(x, b[i])) ? 1 : 0;
  };
  const setEquals = (self, o) => {
    if (self === o) return 1;
    if (o === null || !jvm.isInstance(o, 'java/util/Set')) return 0;
    if (jvm.call(o, 'size()I') !== jvm.call(self, 'size()I')) return 0;
    return jvm.toJsArray(o).every((x) => jvm.call(self, 'contains(Ljava/lang/Object;)Z', x)) ? 1 : 0;
  };
  const mapEquals = (self, o) => {
    if (self === o) return 1;
    if (o === null || !jvm.isInstance(o, 'java/util/Map')) return 0;
    if (jvm.call(o, 'size()I') !== jvm.call(self, 'size()I')) return 0;
    for (const e of jvm.toJsArray(jvm.call(self, 'entrySet()Ljava/util/Set;'))) {
      const k = jvm.call(e, 'getKey()Ljava/lang/Object;');
      if (!jvm.call(o, 'containsKey(Ljava/lang/Object;)Z', k) || !jvm.jequals(jvm.call(e, 'getValue()Ljava/lang/Object;'), jvm.call(o, 'get(Ljava/lang/Object;)Ljava/lang/Object;', k))) return 0;
    }
    return 1;
  };
  jvm.listEquals = listEquals; jvm.listHash = listHash;

  // ---- ArrayList-style list over a JS array (self.list) ----------------------------------------------------
  const checkIdx = (i, n) => { if (i < 0 || i >= n) throw jvm.makeThrown('java/lang/IndexOutOfBoundsException', 'Index ' + i + ' out of bounds for length ' + n); };
  const listMethods = (ro) => {
    const guard = () => { if (ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); };
    return {
      'size()I': (j, self) => self.list.length,
      'isEmpty()Z': (j, self) => (self.list.length ? 0 : 1),
      'get(I)Ljava/lang/Object;': (j, self, i) => { checkIdx(i, self.list.length); return self.list[i]; },
      'set(ILjava/lang/Object;)Ljava/lang/Object;': (j, self, i, v) => { if (ro && !self.fixed) guard(); checkIdx(i, self.list.length); const o = self.list[i]; self.list[i] = v; if (self.backing) self.backing.a[i] = v; return o; },
      'add(Ljava/lang/Object;)Z': (j, self, v) => { guard(); if (self.fixed) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); self.list.push(v); return 1; },
      'add(ILjava/lang/Object;)V': (j, self, i, v) => { guard(); if (i < 0 || i > self.list.length) throw jvm.makeThrown('java/lang/IndexOutOfBoundsException', 'Index: ' + i + ', Size: ' + self.list.length); self.list.splice(i, 0, v); },
      'addAll(Ljava/util/Collection;)Z': (j, self, c) => { guard(); const items = jvm.toJsArray(c); self.list.push(...items); return items.length ? 1 : 0; },
      'addAll(ILjava/util/Collection;)Z': (j, self, i, c) => { guard(); const items = jvm.toJsArray(c); self.list.splice(i, 0, ...items); return items.length ? 1 : 0; },
      'remove(I)Ljava/lang/Object;': (j, self, i) => { guard(); checkIdx(i, self.list.length); return self.list.splice(i, 1)[0]; },
      'remove(Ljava/lang/Object;)Z': (j, self, o) => { guard(); const i = self.list.findIndex((x) => jvm.jequals(o, x)); if (i < 0) return 0; self.list.splice(i, 1); return 1; },
      'removeIf(Ljava/util/function/Predicate;)Z': (j, self, p) => { guard(); const before = self.list.length; self.list = self.list.filter((x) => !jvm.call(p, 'test(Ljava/lang/Object;)Z', x)); return self.list.length !== before ? 1 : 0; },
      'removeAll(Ljava/util/Collection;)Z': (j, self, c) => { guard(); const before = self.list.length; self.list = self.list.filter((x) => !jvm.call(c, 'contains(Ljava/lang/Object;)Z', x)); return self.list.length !== before ? 1 : 0; },
      'retainAll(Ljava/util/Collection;)Z': (j, self, c) => { guard(); const before = self.list.length; self.list = self.list.filter((x) => jvm.call(c, 'contains(Ljava/lang/Object;)Z', x)); return self.list.length !== before ? 1 : 0; },
      'clear()V': (j, self) => { guard(); self.list.length = 0; },
      'contains(Ljava/lang/Object;)Z': (j, self, o) => (self.list.some((x) => jvm.jequals(o, x)) ? 1 : 0),
      'indexOf(Ljava/lang/Object;)I': (j, self, o) => self.list.findIndex((x) => jvm.jequals(o, x)),
      'lastIndexOf(Ljava/lang/Object;)I': (j, self, o) => { for (let i = self.list.length - 1; i >= 0; i--) if (jvm.jequals(o, self.list[i])) return i; return -1; },
      'iterator()Ljava/util/Iterator;': (j, self) => arrayIter(self, 0),
      'listIterator()Ljava/util/ListIterator;': (j, self) => arrayIter(self, 0),
      'listIterator(I)Ljava/util/ListIterator;': (j, self, i) => arrayIter(self, i),
      'forEach(Ljava/util/function/Consumer;)V': (j, self, fn) => { for (const x of self.list.slice()) jvm.call(fn, 'accept(Ljava/lang/Object;)V', x); },
      'toArray()[Ljava/lang/Object;': (j, self) => jvm.objectArray(self.list),
      'toArray([Ljava/lang/Object;)[Ljava/lang/Object;': (j, self, a) => { if (a.a.length >= self.list.length) { self.list.forEach((x, i) => { a.a[i] = x; }); if (a.a.length > self.list.length) a.a[self.list.length] = null; return a; } return jvm.objectArray(self.list, a.cls.elem); },
      'sort(Ljava/util/Comparator;)V': (j, self, c) => { jvm.sortJs(self.list, c); if (self.backing) self.list.forEach((x, i) => { self.backing.a[i] = x; }); },
      'subList(II)Ljava/util/List;': (j, self, a, b) => { if (a < 0 || b > self.list.length || a > b) throw jvm.makeThrown('java/lang/IndexOutOfBoundsException', 'fromIndex ' + a); return subList(self, a, b); },
      'equals(Ljava/lang/Object;)Z': (j, self, o) => listEquals(self, o),
      'hashCode()I': (j, self) => listHash(self.list),
      'toString()Ljava/lang/String;': (j, self) => collectionToString(self.list),
      'ensureCapacity(I)V': () => undefined, 'trimToSize()V': () => undefined,
      'stream()Ljava/util/stream/Stream;': (j, self) => jvm.streamOf(self.list.slice()),
      'clone()Ljava/lang/Object;': (j, self) => { const o = new JObj(self.cls); Object.assign(o.f, self.f); o.list = self.list.slice(); return o; },
      'getFirst()Ljava/lang/Object;': (j, self) => { if (!self.list.length) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.list[0]; },
      'getLast()Ljava/lang/Object;': (j, self) => { if (!self.list.length) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.list[self.list.length - 1]; },
    };
  };
  const arrayIter = (self, start) => {
    const o = jvm.newObject('mcjs/Iter');
    let i = start;
    o.it = { next: () => (i < self.list.length ? { done: false, value: self.list[i++] } : { done: true }) };
    o.peek = null; o.index = start;
    o.removeFn = () => { i--; self.list.splice(i, 1); };
    o._fill = function () { if (!this.peek) this.peek = this.it.next(); };
    return o;
  };
  // sublist view: a list object whose `list` getter reads the parent range (writes go through set/add on copies)
  const subList = (parent, a, b) => {
    const o = jvm.newObject('mcjs/SubList');
    o.parent = parent; o.from = a; o.to = b;
    Object.defineProperty(o, 'list', { get() { return this.parent.list.slice(this.from, this.to); }, set(v) { this.parent.list.splice(this.from, this.to - this.from, ...v); this.to = this.from + v.length; } });
    return o;
  };
  def('mcjs/SubList', { super: 'java/util/AbstractList', interfaces: ['java/util/RandomAccess'], methods: {
    ...listMethods(false),
    'set(ILjava/lang/Object;)Ljava/lang/Object;': (j, self, i, v) => { checkIdx(i, self.to - self.from); const o = self.parent.list[self.from + i]; self.parent.list[self.from + i] = v; return o; },
    'add(Ljava/lang/Object;)Z': (j, self, v) => { self.parent.list.splice(self.to++, 0, v); return 1; },
    'add(ILjava/lang/Object;)V': (j, self, i, v) => { self.parent.list.splice(self.from + i, 0, v); self.to++; },
    'remove(I)Ljava/lang/Object;': (j, self, i) => { checkIdx(i, self.to - self.from); self.to--; return self.parent.list.splice(self.from + i, 1)[0]; },
    'clear()V': (j, self) => { self.parent.list.splice(self.from, self.to - self.from); self.to = self.from; },
  } });
  const ctorList = {
    '<init>()V': (j, self) => { self.list = []; },
    '<init>(I)V': (j, self, n) => { if (n < 0) throw jvm.makeThrown('java/lang/IllegalArgumentException', 'Illegal Capacity: ' + n); self.list = []; },
    '<init>(Ljava/util/Collection;)V': (j, self, c) => { self.list = jvm.toJsArray(c); },
  };
  def('java/util/ArrayList', { super: 'java/util/AbstractList', interfaces: ['java/util/List', 'java/util/RandomAccess', 'java/lang/Cloneable', 'java/io/Serializable'], methods: { ...listMethods(false), ...ctorList } });
  def('java/util/Vector', { super: 'java/util/AbstractList', interfaces: ['java/util/List', 'java/util/RandomAccess', 'java/lang/Cloneable', 'java/io/Serializable'], methods: { ...listMethods(false), ...ctorList } });
  def('java/util/concurrent/CopyOnWriteArrayList', { interfaces: ['java/util/List', 'java/util/RandomAccess', 'java/lang/Cloneable', 'java/io/Serializable'], methods: { ...listMethods(false), ...ctorList } });
  const dequeMethods = {
    'addFirst(Ljava/lang/Object;)V': (j, self, v) => { self.list.unshift(v); },
    'addLast(Ljava/lang/Object;)V': (j, self, v) => { self.list.push(v); },
    'offerFirst(Ljava/lang/Object;)Z': (j, self, v) => { self.list.unshift(v); return 1; },
    'offerLast(Ljava/lang/Object;)Z': (j, self, v) => { self.list.push(v); return 1; },
    'offer(Ljava/lang/Object;)Z': (j, self, v) => { self.list.push(v); return 1; },
    'push(Ljava/lang/Object;)V': (j, self, v) => { self.list.unshift(v); },
    'pop()Ljava/lang/Object;': (j, self) => { if (!self.list.length) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.list.shift(); },
    'poll()Ljava/lang/Object;': (j, self) => (self.list.length ? self.list.shift() : null),
    'pollFirst()Ljava/lang/Object;': (j, self) => (self.list.length ? self.list.shift() : null),
    'pollLast()Ljava/lang/Object;': (j, self) => (self.list.length ? self.list.pop() : null),
    'peek()Ljava/lang/Object;': (j, self) => (self.list.length ? self.list[0] : null),
    'peekFirst()Ljava/lang/Object;': (j, self) => (self.list.length ? self.list[0] : null),
    'peekLast()Ljava/lang/Object;': (j, self) => (self.list.length ? self.list[self.list.length - 1] : null),
    'element()Ljava/lang/Object;': (j, self) => { if (!self.list.length) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.list[0]; },
    'remove()Ljava/lang/Object;': (j, self) => { if (!self.list.length) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.list.shift(); },
    'removeFirst()Ljava/lang/Object;': (j, self) => { if (!self.list.length) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.list.shift(); },
    'removeLast()Ljava/lang/Object;': (j, self) => { if (!self.list.length) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.list.pop(); },
    'getFirst()Ljava/lang/Object;': (j, self) => { if (!self.list.length) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.list[0]; },
    'getLast()Ljava/lang/Object;': (j, self) => { if (!self.list.length) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.list[self.list.length - 1]; },
    'descendingIterator()Ljava/util/Iterator;': (j, self) => jvm.iter(self.list.slice().reverse()),
  };
  def('java/util/LinkedList', { super: 'java/util/AbstractSequentialList', interfaces: ['java/util/List', 'java/util/Deque', 'java/lang/Cloneable', 'java/io/Serializable'], methods: { ...listMethods(false), ...ctorList, ...dequeMethods } });
  def('java/util/ArrayDeque', { super: 'java/util/AbstractCollection', interfaces: ['java/util/Deque', 'java/lang/Cloneable', 'java/io/Serializable'], methods: { ...listMethods(false), ...ctorList, ...dequeMethods } });
  def('java/util/PriorityQueue', { super: 'java/util/AbstractQueue', interfaces: ['java/io/Serializable'], methods: {
    ...listMethods(false), ...ctorList,
    '<init>(Ljava/util/Comparator;)V': (j, self, c) => { self.list = []; self.cmp = c; },
    '<init>(ILjava/util/Comparator;)V': (j, self, n, c) => { self.list = []; self.cmp = c; },
    'add(Ljava/lang/Object;)Z': (j, self, v) => { self.list.push(v); jvm.sortJs(self.list, self.cmp || null); return 1; },
    'offer(Ljava/lang/Object;)Z': (j, self, v) => { self.list.push(v); jvm.sortJs(self.list, self.cmp || null); return 1; },
    'poll()Ljava/lang/Object;': (j, self) => (self.list.length ? self.list.shift() : null),
    'peek()Ljava/lang/Object;': (j, self) => (self.list.length ? self.list[0] : null),
    'remove()Ljava/lang/Object;': (j, self) => { if (!self.list.length) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.list.shift(); },
  } });
  def('mcjs/ImmutableList', { super: 'java/util/AbstractList', interfaces: ['java/util/List', 'java/util/RandomAccess', 'java/io/Serializable'], methods: listMethods(true) });
  const immutableList = (items) => { const o = jvm.newObject('mcjs/ImmutableList'); o.list = items; return o; };
  const arrayList = (items) => { const o = jvm.newObject('java/util/ArrayList'); o.list = items; return o; };
  jvm.immutableList = immutableList; jvm.arrayList = arrayList;
  def('java/util/Arrays$ArrayList', { super: 'java/util/AbstractList', interfaces: ['java/util/RandomAccess', 'java/io/Serializable'], methods: listMethods(true) });

  // ---- maps ------------------------------------------------------------------------------------------------
  // All native maps keep a JS map implementation in self.map (JHashMap / JTreeMap / JIdentityMap)
  const ret = (v) => (v === undefined ? null : v);
  const mapMethods = {
    'size()I': (j, self) => self.map.size,
    'isEmpty()Z': (j, self) => (self.map.size ? 0 : 1),
    'get(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k) => ret(self.map.get(k)),
    'containsKey(Ljava/lang/Object;)Z': (j, self, k) => (self.map.has(k) ? 1 : 0),
    'containsValue(Ljava/lang/Object;)Z': (j, self, v) => { for (const e of self.map.entries()) if (jvm.jequals(v, e.value)) return 1; return 0; },
    'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k, v) => { if (self.ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); return ret(self.map.put(k, v)); },
    'putIfAbsent(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k, v) => { if (self.ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); return ret(self.map.put(k, v, true)); },
    'remove(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k) => { if (self.ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); return ret(self.map.remove(k)); },
    'putAll(Ljava/util/Map;)V': (j, self, m) => {
      if (self.ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null);
      const entries = mapEntriesOf(m);
      self.map.presize(entries.length);
      for (const [k, v] of entries) self.map.put(k, v);
    },
    'clear()V': (j, self) => { if (self.ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); self.map.clear(); },
    'keySet()Ljava/util/Set;': (j, self) => mapView(self, 'keys'),
    'values()Ljava/util/Collection;': (j, self) => mapView(self, 'values'),
    'entrySet()Ljava/util/Set;': (j, self) => mapView(self, 'entries'),
    'forEach(Ljava/util/function/BiConsumer;)V': (j, self, fn) => { for (const e of [...self.map.entries()]) jvm.call(fn, 'accept(Ljava/lang/Object;Ljava/lang/Object;)V', e.key, e.value); },
    'equals(Ljava/lang/Object;)Z': (j, self, o) => mapEquals(self, o),
    'hashCode()I': (j, self) => { let h = 0; for (const e of self.map.entries()) h = (h + (jvm.jhash(e.key) ^ jvm.jhash(e.value))) | 0; return h; },
    'toString()Ljava/lang/String;': (j, self) => '{' + [...self.map.entries()].map((e) => (e.key === self ? '(this Map)' : str(e.key)) + '=' + (e.value === self ? '(this Map)' : str(e.value))).join(', ') + '}',
    'clone()Ljava/lang/Object;': (j, self) => { const o = new JObj(self.cls); o.map = cloneMap(self.map); return o; },
  };
  const mapEntriesOf = (m) => {
    if (m.map && m.map.entries) return [...m.map.entries()].map((e) => [e.key, e.value]);
    return jvm.toJsArray(jvm.call(m, 'entrySet()Ljava/util/Set;')).map((e) => [jvm.call(e, 'getKey()Ljava/lang/Object;'), jvm.call(e, 'getValue()Ljava/lang/Object;')]);
  };
  jvm.mapEntriesOf = mapEntriesOf;
  const cloneMap = (m) => {
    let c;
    if (m instanceof JHashMap) { c = new JHashMap(jvm, undefined, m.linked); c.presize(m.size); }
    else if (m instanceof JTreeMap) c = new JTreeMap(jvm, m.cmpObj);
    else c = new JIdentityMap(jvm, m.ordinalSort);
    for (const e of m.entries()) c.put(e.key, e.value);
    return c;
  };
  // Live views over a native map
  def('mcjs/MapView', { super: 'java/util/AbstractSet', interfaces: ['java/util/Set'], methods: {
    'size()I': (j, self) => self.owner.map.size,
    'isEmpty()Z': (j, self) => (self.owner.map.size ? 0 : 1),
    'iterator()Ljava/util/Iterator;': (j, self) => {
      const m = self.owner.map, kind = self.kind;
      const items = [...m.entries()];
      return jvm.iter(items.map((e) => (kind === 'keys' ? e.key : kind === 'values' ? e.value : entry(null, null, !!self.owner.ro, e))), (v) => {
        if (self.owner.ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null);
        if (kind === 'keys') m.remove(v); else if (kind === 'entries') m.remove(v.e.key); else { for (const e of m.entries()) if (e.value === v) { m.remove(e.key); break; } }
      });
    },
    'contains(Ljava/lang/Object;)Z': (j, self, o) => {
      const m = self.owner.map;
      if (self.kind === 'keys') return m.has(o) ? 1 : 0;
      if (self.kind === 'values') { for (const e of m.entries()) if (jvm.jequals(o, e.value)) return 1; return 0; }
      if (o === null || !jvm.isInstance(o, 'java/util/Map$Entry')) return 0;
      const k = jvm.call(o, 'getKey()Ljava/lang/Object;');
      return m.has(k) && jvm.jequals(m.get(k), jvm.call(o, 'getValue()Ljava/lang/Object;')) ? 1 : 0;
    },
    'remove(Ljava/lang/Object;)Z': (j, self, o) => {
      const m = self.owner.map;
      if (self.kind === 'keys') { if (!m.has(o)) return 0; m.remove(o); return 1; }
      if (self.kind === 'entries') { const k = jvm.call(o, 'getKey()Ljava/lang/Object;'); if (!m.has(k)) return 0; m.remove(k); return 1; }
      for (const e of m.entries()) if (jvm.jequals(o, e.value)) { m.remove(e.key); return 1; }
      return 0;
    },
    'clear()V': (j, self) => self.owner.map.clear(),
    'stream()Ljava/util/stream/Stream;': (j, self) => jvm.streamOf(jvm.toJsArray(self)),
    'forEach(Ljava/util/function/Consumer;)V': (j, self, fn) => { for (const x of jvm.toJsArray(self)) jvm.call(fn, 'accept(Ljava/lang/Object;)V', x); },
    'toArray()[Ljava/lang/Object;': (j, self) => jvm.objectArray(jvm.toJsArray(self)),
    'equals(Ljava/lang/Object;)Z': (j, self, o) => (self.kind === 'values' ? (self === o ? 1 : 0) : setEquals(self, o)),
    'hashCode()I': (j, self) => jvm.toJsArray(self).reduce((h, x) => (h + jvm.jhash(x)) | 0, 0),
  } });
  const mapView = (owner, kind) => { const o = jvm.newObject('mcjs/MapView'); o.owner = owner; o.kind = kind; o.view = kind; return o; };
  const hashMapCtors = (linked) => ({
    '<init>()V': (j, self) => { self.map = new JHashMap(jvm, undefined, linked); },
    '<init>(I)V': (j, self, n) => { if (n < 0) throw jvm.makeThrown('java/lang/IllegalArgumentException', 'Illegal initial capacity: ' + n); self.map = new JHashMap(jvm, n, linked); },
    '<init>(IF)V': (j, self, n) => { self.map = new JHashMap(jvm, n, linked); },
    '<init>(IFZ)V': (j, self, n, lf, ao) => { self.map = new JHashMap(jvm, n, linked); self.map.accessOrder = !!ao; },
    '<init>(Ljava/util/Map;)V': (j, self, m) => { self.map = new JHashMap(jvm, undefined, linked); const entries = mapEntriesOf(m); self.map.presize(entries.length); for (const [k, v] of entries) self.map.put(k, v); },
  });
  const HM_IFACES = ['java/util/Map', 'java/lang/Cloneable', 'java/io/Serializable'];
  def('java/util/HashMap', { super: 'java/util/AbstractMap', interfaces: HM_IFACES, methods: {
    ...mapMethods, ...hashMapCtors(false),
    'newHashMap(I)Ljava/util/HashMap;': S((j, n) => { const o = jvm.newObject('java/util/HashMap'); o.map = new JHashMap(jvm, Math.ceil(n / 0.75)); return o; }),
  } });
  def('java/util/LinkedHashMap', { super: 'java/util/HashMap', interfaces: ['java/util/SequencedMap'], methods: {
    ...mapMethods, ...hashMapCtors(true),
    'removeEldestEntry(Ljava/util/Map$Entry;)Z': () => 0,
    'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k, v) => {
      const r = ret(self.map.put(k, v));
      if (r === null && self.map.head && self.cls.name !== 'java/util/LinkedHashMap' && jvm.call(self, 'removeEldestEntry(Ljava/util/Map$Entry;)Z', entry(null, null, false, self.map.head))) self.map.remove(self.map.head.key);
      return r;
    },
    'newLinkedHashMap(I)Ljava/util/LinkedHashMap;': S((j, n) => { const o = jvm.newObject('java/util/LinkedHashMap'); o.map = new JHashMap(jvm, Math.ceil(n / 0.75), true); return o; }),
  } });
  def('java/util/WeakHashMap', { super: 'java/util/AbstractMap', interfaces: ['java/util/Map'], methods: { ...mapMethods, ...hashMapCtors(false) } });
  def('java/util/Hashtable', { interfaces: HM_IFACES, methods: { ...mapMethods, ...hashMapCtors(false) } });
  def('java/util/concurrent/ConcurrentHashMap', { super: 'java/util/AbstractMap', interfaces: ['java/util/concurrent/ConcurrentMap', 'java/io/Serializable'], methods: {
    ...mapMethods, ...hashMapCtors(false),
    '<init>(IFI)V': (j, self, n) => { self.map = new JHashMap(jvm, n); },
    'newKeySet()Ljava/util/concurrent/ConcurrentHashMap$KeySetView;': S(() => { const o = jvm.newObject('java/util/HashSet'); o.map = new JHashMap(jvm); return o; }),
  } });
  def('java/util/IdentityHashMap', { super: 'java/util/AbstractMap', interfaces: HM_IFACES, methods: {
    ...mapMethods,
    '<init>()V': (j, self) => { self.map = new JIdentityMap(jvm); },
    '<init>(I)V': (j, self) => { self.map = new JIdentityMap(jvm); },
    '<init>(Ljava/util/Map;)V': (j, self, m) => { self.map = new JIdentityMap(jvm); for (const [k, v] of mapEntriesOf(m)) self.map.put(k, v); },
  } });
  def('java/util/EnumMap', { super: 'java/util/AbstractMap', interfaces: ['java/io/Serializable', 'java/lang/Cloneable'], methods: {
    ...mapMethods,
    '<init>(Ljava/lang/Class;)V': (j, self, c) => { self.map = new JIdentityMap(jvm, true); self.keyType = c; },
    '<init>(Ljava/util/Map;)V': (j, self, m) => { self.map = new JIdentityMap(jvm, true); for (const [k, v] of mapEntriesOf(m)) self.map.put(k, v); },
  } });
  const treeCtors = {
    '<init>()V': (j, self) => { self.map = new JTreeMap(jvm, null); },
    '<init>(Ljava/util/Comparator;)V': (j, self, c) => { self.map = new JTreeMap(jvm, c); },
    '<init>(Ljava/util/Map;)V': (j, self, m) => { self.map = new JTreeMap(jvm, null); for (const [k, v] of mapEntriesOf(m)) self.map.put(k, v); },
  };
  const navMap = {
    'firstKey()Ljava/lang/Object;': (j, self) => { if (!self.map.size) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.map.keys[0]; },
    'lastKey()Ljava/lang/Object;': (j, self) => { if (!self.map.size) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.map.keys[self.map.size - 1]; },
    'firstEntry()Ljava/util/Map$Entry;': (j, self) => (self.map.size ? entry(self.map.keys[0], self.map.vals[0], true) : null),
    'lastEntry()Ljava/util/Map$Entry;': (j, self) => (self.map.size ? entry(self.map.keys[self.map.size - 1], self.map.vals[self.map.size - 1], true) : null),
    'floorKey(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k) => { const i = self.map.idx(k); const p = i >= 0 ? i : -i - 2; return p >= 0 ? self.map.keys[p] : null; },
    'ceilingKey(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k) => { const i = self.map.idx(k); const p = i >= 0 ? i : -i - 1; return p < self.map.size ? self.map.keys[p] : null; },
    'floorEntry(Ljava/lang/Object;)Ljava/util/Map$Entry;': (j, self, k) => { const i = self.map.idx(k); const p = i >= 0 ? i : -i - 2; return p >= 0 ? entry(self.map.keys[p], self.map.vals[p], true) : null; },
    'ceilingEntry(Ljava/lang/Object;)Ljava/util/Map$Entry;': (j, self, k) => { const i = self.map.idx(k); const p = i >= 0 ? i : -i - 1; return p < self.map.size ? entry(self.map.keys[p], self.map.vals[p], true) : null; },
    'higherKey(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k) => { const i = self.map.idx(k); const p = i >= 0 ? i + 1 : -i - 1; return p < self.map.size ? self.map.keys[p] : null; },
    'lowerKey(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k) => { const i = self.map.idx(k); const p = i >= 0 ? i - 1 : -i - 2; return p >= 0 ? self.map.keys[p] : null; },
    'pollFirstEntry()Ljava/util/Map$Entry;': (j, self) => { if (!self.map.size) return null; const e = entry(self.map.keys[0], self.map.vals[0], true); self.map.keys.shift(); self.map.vals.shift(); return e; },
    'descendingMap()Ljava/util/NavigableMap;': (j, self) => { const o = jvm.newObject('java/util/LinkedHashMap'); o.map = new JHashMap(jvm, undefined, true); for (let i = self.map.size - 1; i >= 0; i--) o.map.put(self.map.keys[i], self.map.vals[i]); return o; },
    'comparator()Ljava/util/Comparator;': (j, self) => self.map.cmpObj,
  };
  def('java/util/TreeMap', { super: 'java/util/AbstractMap', interfaces: ['java/util/NavigableMap', 'java/lang/Cloneable', 'java/io/Serializable'], methods: { ...mapMethods, ...treeCtors, ...navMap } });
  def('java/util/concurrent/ConcurrentSkipListMap', { super: 'java/util/AbstractMap', interfaces: ['java/util/NavigableMap', 'java/util/concurrent/ConcurrentMap'], methods: { ...mapMethods, ...treeCtors, ...navMap } });
  def('mcjs/ImmutableMap', { super: 'java/util/AbstractMap', interfaces: ['java/util/Map', 'java/io/Serializable'], methods: mapMethods });
  // Map.of/Map.copyOf iterate in a randomized-per-JVM order in Java; insertion order is what callers can rely on
  const immutableMap = (pairs) => {
    const o = jvm.newObject('mcjs/ImmutableMap');
    o.map = new JHashMap(jvm, undefined, true);
    for (const [k, v] of pairs) { if (k === null || v === null) throw jvm.makeThrown('java/lang/NullPointerException', null); if (o.map.has(k)) throw jvm.makeThrown('java/lang/IllegalArgumentException', 'duplicate key: ' + str(k)); o.map.put(k, v); }
    o.ro = true;
    return o;
  };
  jvm.immutableMap = immutableMap;
  jvm.JHashMap = JHashMap; jvm.JTreeMap = JTreeMap; jvm.JIdentityMap = JIdentityMap;

  // ---- sets (backed by a native map in self.map; values unused) --------------------------------------------
  const setMethods = (ro) => ({
    'size()I': (j, self) => self.map.size,
    'isEmpty()Z': (j, self) => (self.map.size ? 0 : 1),
    'contains(Ljava/lang/Object;)Z': (j, self, o) => (self.map.has(o) ? 1 : 0),
    'add(Ljava/lang/Object;)Z': (j, self, o) => { if (ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); return self.map.put(o, true) === undefined ? 1 : 0; },
    'remove(Ljava/lang/Object;)Z': (j, self, o) => { if (ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); return self.map.remove(o) === undefined ? 0 : 1; },
    'clear()V': (j, self) => { if (ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); self.map.clear(); },
    'addAll(Ljava/util/Collection;)Z': (j, self, c) => { if (ro) throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); let ch = 0; for (const x of jvm.toJsArray(c)) if (self.map.put(x, true) === undefined) ch = 1; return ch; },
    'iterator()Ljava/util/Iterator;': (j, self) => jvm.iter([...self.map.entries()].map((e) => e.key), ro ? null : (v) => self.map.remove(v)),
    'forEach(Ljava/util/function/Consumer;)V': (j, self, fn) => { for (const e of [...self.map.entries()]) jvm.call(fn, 'accept(Ljava/lang/Object;)V', e.key); },
    'toArray()[Ljava/lang/Object;': (j, self) => jvm.objectArray([...self.map.entries()].map((e) => e.key)),
    'stream()Ljava/util/stream/Stream;': (j, self) => jvm.streamOf([...self.map.entries()].map((e) => e.key)),
    'equals(Ljava/lang/Object;)Z': (j, self, o) => setEquals(self, o),
    'hashCode()I': (j, self) => { let h = 0; for (const e of self.map.entries()) h = (h + jvm.jhash(e.key)) | 0; return h; },
    'toString()Ljava/lang/String;': (j, self) => collectionToString([...self.map.entries()].map((e) => e.key)),
    'clone()Ljava/lang/Object;': (j, self) => { const o = new JObj(self.cls); o.map = cloneMap(self.map); return o; },
  });
  const hashSetCtors = (linked) => ({
    '<init>()V': (j, self) => { self.map = new JHashMap(jvm, undefined, linked); },
    '<init>(I)V': (j, self, n) => { self.map = new JHashMap(jvm, n, linked); },
    '<init>(IF)V': (j, self, n) => { self.map = new JHashMap(jvm, n, linked); },
    '<init>(Ljava/util/Collection;)V': (j, self, c) => {
      const items = jvm.toJsArray(c);
      self.map = new JHashMap(jvm, linked ? Math.max(2 * items.length, 11) : Math.max(Math.trunc(Math.fround(items.length / 0.75)) + 1, 16), linked);
      for (const x of items) self.map.put(x, true);
    },
  });
  def('java/util/HashSet', { super: 'java/util/AbstractSet', interfaces: ['java/util/Set', 'java/lang/Cloneable', 'java/io/Serializable'], methods: {
    ...setMethods(false), ...hashSetCtors(false),
    'newHashSet(I)Ljava/util/HashSet;': S((j, n) => { const o = jvm.newObject('java/util/HashSet'); o.map = new JHashMap(jvm, Math.ceil(n / 0.75)); return o; }),
  } });
  def('java/util/LinkedHashSet', { super: 'java/util/HashSet', interfaces: ['java/util/SequencedSet'], methods: { ...setMethods(false), ...hashSetCtors(true) } });
  const treeSetCtors = {
    '<init>()V': (j, self) => { self.map = new JTreeMap(jvm, null); },
    '<init>(Ljava/util/Comparator;)V': (j, self, c) => { self.map = new JTreeMap(jvm, c); },
    '<init>(Ljava/util/Collection;)V': (j, self, c) => { self.map = new JTreeMap(jvm, null); for (const x of jvm.toJsArray(c)) self.map.put(x, true); },
  };
  const navSet = {
    'first()Ljava/lang/Object;': (j, self) => { if (!self.map.size) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.map.keys[0]; },
    'last()Ljava/lang/Object;': (j, self) => { if (!self.map.size) throw jvm.makeThrown('java/util/NoSuchElementException', null); return self.map.keys[self.map.size - 1]; },
    'pollFirst()Ljava/lang/Object;': (j, self) => { if (!self.map.size) return null; self.map.vals.shift(); return self.map.keys.shift(); },
    'floor(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k) => { const i = self.map.idx(k); const p = i >= 0 ? i : -i - 2; return p >= 0 ? self.map.keys[p] : null; },
    'ceiling(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k) => { const i = self.map.idx(k); const p = i >= 0 ? i : -i - 1; return p < self.map.size ? self.map.keys[p] : null; },
    'higher(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k) => { const i = self.map.idx(k); const p = i >= 0 ? i + 1 : -i - 1; return p < self.map.size ? self.map.keys[p] : null; },
    'lower(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, k) => { const i = self.map.idx(k); const p = i >= 0 ? i - 1 : -i - 2; return p >= 0 ? self.map.keys[p] : null; },
    'descendingIterator()Ljava/util/Iterator;': (j, self) => jvm.iter(self.map.keys.slice().reverse()),
    'comparator()Ljava/util/Comparator;': (j, self) => self.map.cmpObj,
  };
  def('java/util/TreeSet', { super: 'java/util/AbstractSet', interfaces: ['java/util/NavigableSet', 'java/lang/Cloneable', 'java/io/Serializable'], methods: { ...setMethods(false), ...treeSetCtors, ...navSet } });
  def('java/util/concurrent/ConcurrentSkipListSet', { super: 'java/util/AbstractSet', interfaces: ['java/util/NavigableSet'], methods: { ...setMethods(false), ...treeSetCtors, ...navSet } });
  def('java/util/concurrent/CopyOnWriteArraySet', { super: 'java/util/AbstractSet', interfaces: ['java/util/Set'], methods: { ...setMethods(false), ...hashSetCtors(true) } });
  def('mcjs/ImmutableSet', { super: 'java/util/AbstractSet', interfaces: ['java/util/Set', 'java/io/Serializable'], methods: setMethods(true) });
  const immutableSet = (items, allowDup) => {
    const o = jvm.newObject('mcjs/ImmutableSet');
    o.map = new JHashMap(jvm, undefined, true);
    for (const x of items) { if (o.map.put(x, true) !== undefined && !allowDup) throw jvm.makeThrown('java/lang/IllegalArgumentException', 'duplicate element: ' + str(x)); }
    return o;
  };
  jvm.immutableSet = immutableSet;
  // EnumSet: ordinal order
  def('java/util/EnumSet', { abstract: true, super: 'java/util/AbstractSet', interfaces: ['java/lang/Cloneable', 'java/io/Serializable'], methods: {
    ...setMethods(false),
    'noneOf(Ljava/lang/Class;)Ljava/util/EnumSet;': S((j, c) => enumSet(c.rt, [])),
    'allOf(Ljava/lang/Class;)Ljava/util/EnumSet;': S((j, c) => enumSet(c.rt, jvm.enumConstants(c.rt))),
    'copyOf(Ljava/util/Collection;)Ljava/util/EnumSet;': S((j, coll) => { const items = jvm.toJsArray(coll); if (!items.length && !coll.enumType) throw jvm.makeThrown('java/lang/IllegalArgumentException', 'Collection is empty'); return enumSet(coll.enumType || items[0].cls, items); }),
    'copyOf(Ljava/util/EnumSet;)Ljava/util/EnumSet;': S((j, s) => enumSet(s.enumType, jvm.toJsArray(s))),
    'complementOf(Ljava/util/EnumSet;)Ljava/util/EnumSet;': S((j, s) => enumSet(s.enumType, jvm.enumConstants(s.enumType).filter((e) => !s.map.has(e)))),
    'range(Ljava/lang/Enum;Ljava/lang/Enum;)Ljava/util/EnumSet;': S((j, a, b) => { const all = jvm.enumConstants(enumRoot(a.cls)); return enumSet(enumRoot(a.cls), all.slice(a.f['java/lang/Enum.ordinal'], b.f['java/lang/Enum.ordinal'] + 1)); }),
    'of(Ljava/lang/Enum;[Ljava/lang/Enum;)Ljava/util/EnumSet;': S((j, a, rest) => enumSet(enumRoot(a.cls), [a, ...rest.a])),
    'clone()Ljava/util/EnumSet;': (j, self) => enumSet(self.enumType, jvm.toJsArray(self)),
  } });
  for (let n = 1; n <= 5; n++) jvm.def('java/util/EnumSet', { methods: { ['of(' + 'Ljava/lang/Enum;'.repeat(n) + ')Ljava/util/EnumSet;']: S((j, ...a) => enumSet(enumRoot(a[0].cls), a)) } });
  const enumRoot = (c) => { while (c.superclass && c.superclass.name !== 'java/lang/Enum') c = c.superclass; return c; };
  def('java/util/RegularEnumSet', { super: 'java/util/EnumSet', methods: {} });
  const enumSet = (type, items) => { const o = jvm.newObject('java/util/RegularEnumSet'); o.map = new JIdentityMap(jvm, true); o.enumType = type; for (const x of items) o.map.put(x, true); return o; };

  // ---- Collections / Arrays --------------------------------------------------------------------------------
  const emptyList = immutableList([]);
  def('java/util/Collections', {
    clinit: (j, c) => { c.staticValues.EMPTY_LIST = emptyList; c.staticValues.EMPTY_MAP = immutableMap([]); c.staticValues.EMPTY_SET = immutableSet([]); },
    methods: {
      'emptyList()Ljava/util/List;': S(() => emptyList),
      'emptyMap()Ljava/util/Map;': S(() => immutableMap([])),
      'emptySet()Ljava/util/Set;': S(() => immutableSet([])),
      'emptyIterator()Ljava/util/Iterator;': S(() => jvm.iter([])),
      'singletonList(Ljava/lang/Object;)Ljava/util/List;': S((j, v) => immutableList([v])),
      'singleton(Ljava/lang/Object;)Ljava/util/Set;': S((j, v) => immutableSet([v])),
      'singletonMap(Ljava/lang/Object;Ljava/lang/Object;)Ljava/util/Map;': S((j, k, v) => { const o = jvm.newObject('mcjs/ImmutableMap'); o.map = new JHashMap(jvm, undefined, true); o.map.put(k, v); o.ro = true; return o; }),
      'unmodifiableList(Ljava/util/List;)Ljava/util/List;': S((j, l) => unmodifiable(l, 'mcjs/UnmodifiableList')),
      'unmodifiableCollection(Ljava/util/Collection;)Ljava/util/Collection;': S((j, l) => unmodifiable(l, 'mcjs/UnmodifiableCollection')),
      'unmodifiableSet(Ljava/util/Set;)Ljava/util/Set;': S((j, l) => unmodifiable(l, 'mcjs/UnmodifiableSet')),
      'unmodifiableMap(Ljava/util/Map;)Ljava/util/Map;': S((j, m) => unmodifiable(m, 'mcjs/UnmodifiableMap')),
      'unmodifiableSortedSet(Ljava/util/SortedSet;)Ljava/util/SortedSet;': S((j, l) => l),
      'unmodifiableNavigableMap(Ljava/util/NavigableMap;)Ljava/util/NavigableMap;': S((j, l) => l),
      'synchronizedList(Ljava/util/List;)Ljava/util/List;': S((j, l) => l),
      'synchronizedMap(Ljava/util/Map;)Ljava/util/Map;': S((j, l) => l),
      'synchronizedSet(Ljava/util/Set;)Ljava/util/Set;': S((j, l) => l),
      'newSetFromMap(Ljava/util/Map;)Ljava/util/Set;': S((j, m) => { const o = jvm.newObject('java/util/HashSet'); o.map = m.map || new JHashMap(jvm); return o; }),
      'nCopies(ILjava/lang/Object;)Ljava/util/List;': S((j, n, v) => immutableList(new Array(n).fill(v))),
      'sort(Ljava/util/List;)V': S((j, l) => jvm.call(l, 'sort(Ljava/util/Comparator;)V', null)),
      'sort(Ljava/util/List;Ljava/util/Comparator;)V': S((j, l, c) => jvm.call(l, 'sort(Ljava/util/Comparator;)V', c)),
      'reverse(Ljava/util/List;)V': S((j, l) => { const items = jvm.toJsArray(l).reverse(); items.forEach((x, i) => jvm.call(l, 'set(ILjava/lang/Object;)Ljava/lang/Object;', i, x)); }),
      'swap(Ljava/util/List;II)V': S((j, l, a, b) => { const x = jvm.call(l, 'get(I)Ljava/lang/Object;', a); jvm.call(l, 'set(ILjava/lang/Object;)Ljava/lang/Object;', a, jvm.call(l, 'set(ILjava/lang/Object;)Ljava/lang/Object;', b, x)); }),
      'shuffle(Ljava/util/List;Ljava/util/Random;)V': S((j, l, rnd) => { const items = jvm.toJsArray(l); for (let i = items.length; i > 1; i--) { const k = jvm.call(rnd, 'nextInt(I)I', i); const t = items[i - 1]; items[i - 1] = items[k]; items[k] = t; } items.forEach((x, i) => jvm.call(l, 'set(ILjava/lang/Object;)Ljava/lang/Object;', i, x)); }),
      'addAll(Ljava/util/Collection;[Ljava/lang/Object;)Z': S((j, c, a) => { let ch = 0; for (const x of a.a) if (jvm.call(c, 'add(Ljava/lang/Object;)Z', x)) ch = 1; return ch; }),
      'max(Ljava/util/Collection;)Ljava/lang/Object;': S((j, c) => jvm.toJsArray(c).reduce((a, b) => (jvm.call(b, 'compareTo(Ljava/lang/Object;)I', a) > 0 ? b : a))),
      'min(Ljava/util/Collection;)Ljava/lang/Object;': S((j, c) => jvm.toJsArray(c).reduce((a, b) => (jvm.call(b, 'compareTo(Ljava/lang/Object;)I', a) < 0 ? b : a))),
      'max(Ljava/util/Collection;Ljava/util/Comparator;)Ljava/lang/Object;': S((j, c, k) => jvm.toJsArray(c).reduce((a, b) => (jvm.call(k, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', b, a) > 0 ? b : a))),
      'min(Ljava/util/Collection;Ljava/util/Comparator;)Ljava/lang/Object;': S((j, c, k) => jvm.toJsArray(c).reduce((a, b) => (jvm.call(k, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', b, a) < 0 ? b : a))),
      'frequency(Ljava/util/Collection;Ljava/lang/Object;)I': S((j, c, o) => jvm.toJsArray(c).filter((x) => jvm.jequals(o, x)).length),
      'reverseOrder()Ljava/util/Comparator;': S(() => jvm.jsfn('java/util/Comparator', (a, b) => jvm.call(b, 'compareTo(Ljava/lang/Object;)I', a))),
      'reverseOrder(Ljava/util/Comparator;)Ljava/util/Comparator;': S((j, c) => jvm.jsfn('java/util/Comparator', (a, b) => jvm.call(c, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', b, a))),
    },
  });
  // Unmodifiable wrappers delegate reads to the wrapped collection
  const unmodifiable = (inner, cls) => { const o = jvm.newObject(cls); o.inner = inner; return o; };
  const deny = () => { throw jvm.makeThrown('java/lang/UnsupportedOperationException', null); };
  const delegating = (sigs) => Object.fromEntries(sigs.map((s) => [s, (j, self, ...a) => jvm.call(self.inner, s, ...a)]));
  const COLL_READ = ['size()I', 'isEmpty()Z', 'contains(Ljava/lang/Object;)Z', 'containsAll(Ljava/util/Collection;)Z', 'toArray()[Ljava/lang/Object;', 'toArray([Ljava/lang/Object;)[Ljava/lang/Object;', 'toString()Ljava/lang/String;', 'hashCode()I', 'equals(Ljava/lang/Object;)Z', 'stream()Ljava/util/stream/Stream;', 'forEach(Ljava/util/function/Consumer;)V'];
  const COLL_WRITE = ['add(Ljava/lang/Object;)Z', 'remove(Ljava/lang/Object;)Z', 'addAll(Ljava/util/Collection;)Z', 'removeAll(Ljava/util/Collection;)Z', 'retainAll(Ljava/util/Collection;)Z', 'clear()V', 'removeIf(Ljava/util/function/Predicate;)Z'];
  const roIter = (j, self) => jvm.iter(jvm.toJsArray(self.inner));
  def('mcjs/UnmodifiableCollection', { super: 'java/util/AbstractCollection', interfaces: ['java/util/Collection'], methods: { ...delegating(COLL_READ), ...Object.fromEntries(COLL_WRITE.map((s) => [s, deny])), 'iterator()Ljava/util/Iterator;': roIter } });
  def('mcjs/UnmodifiableSet', { super: 'mcjs/UnmodifiableCollection', interfaces: ['java/util/Set'], methods: {} });
  def('mcjs/UnmodifiableList', { super: 'mcjs/UnmodifiableCollection', interfaces: ['java/util/List', 'java/util/RandomAccess'], methods: {
    ...delegating(['get(I)Ljava/lang/Object;', 'indexOf(Ljava/lang/Object;)I', 'lastIndexOf(Ljava/lang/Object;)I']),
    'set(ILjava/lang/Object;)Ljava/lang/Object;': deny, 'add(ILjava/lang/Object;)V': deny, 'remove(I)Ljava/lang/Object;': deny, 'sort(Ljava/util/Comparator;)V': deny,
    'listIterator()Ljava/util/ListIterator;': roIter, 'subList(II)Ljava/util/List;': (j, self, a, b) => immutableList(jvm.toJsArray(self.inner).slice(a, b)),
  } });
  def('mcjs/UnmodifiableMap', { super: 'java/util/AbstractMap', interfaces: ['java/util/Map'], methods: {
    ...delegating(['size()I', 'isEmpty()Z', 'get(Ljava/lang/Object;)Ljava/lang/Object;', 'containsKey(Ljava/lang/Object;)Z', 'containsValue(Ljava/lang/Object;)Z', 'toString()Ljava/lang/String;', 'hashCode()I', 'equals(Ljava/lang/Object;)Z', 'getOrDefault(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', 'forEach(Ljava/util/function/BiConsumer;)V']),
    'keySet()Ljava/util/Set;': (j, self) => unmodifiable(jvm.call(self.inner, 'keySet()Ljava/util/Set;'), 'mcjs/UnmodifiableSet'),
    'values()Ljava/util/Collection;': (j, self) => unmodifiable(jvm.call(self.inner, 'values()Ljava/util/Collection;'), 'mcjs/UnmodifiableCollection'),
    'entrySet()Ljava/util/Set;': (j, self) => unmodifiable(jvm.call(self.inner, 'entrySet()Ljava/util/Set;'), 'mcjs/UnmodifiableSet'),
    'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;': deny, 'remove(Ljava/lang/Object;)Ljava/lang/Object;': deny, 'putAll(Ljava/util/Map;)V': deny, 'clear()V': deny,
    'computeIfAbsent(Ljava/lang/Object;Ljava/util/function/Function;)Ljava/lang/Object;': deny,
  } });

  // Java sort semantics: stable (TimSort / merge) for objects; numeric with -0.0 < 0.0 and NaN last for floats
  jvm.sortJs = (items, cmp) => {
    if (cmp) items.sort((a, b) => jvm.call(cmp, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', a, b));
    else items.sort((a, b) => (typeof a === 'string' && typeof b === 'string' ? (a < b ? -1 : a > b ? 1 : 0) : jvm.call(a, 'compareTo(Ljava/lang/Object;)I', b)));
  };
  const primCmp = (a, b) => (a < b ? -1 : a > b ? 1 : a === b ? (a === 0 && b === 0 ? (Object.is(a, -0) ? (Object.is(b, -0) ? 0 : -1) : Object.is(b, -0) ? 1 : 0) : 0) : a !== a ? (b !== b ? 0 : 1) : -1);
  const arraysMethods = {
    'asList([Ljava/lang/Object;)Ljava/util/List;': S((j, a) => { const o = jvm.newObject('java/util/Arrays$ArrayList'); o.backing = a; o.fixed = true; Object.defineProperty(o, 'list', { get() { return Array.from(this.backing.a); }, set(v) { v.forEach((x, i) => { this.backing.a[i] = x; }); } }); return o; }),
    'stream([Ljava/lang/Object;)Ljava/util/stream/Stream;': S((j, a) => jvm.streamOf(Array.from(a.a))),
    'stream([Ljava/lang/Object;II)Ljava/util/stream/Stream;': S((j, a, s, e) => jvm.streamOf(Array.from(a.a.slice(s, e)))),
    'stream([I)Ljava/util/stream/IntStream;': S((j, a) => jvm.intStreamOf(Array.from(a.a))),
    'stream([D)Ljava/util/stream/DoubleStream;': S((j, a) => jvm.primStreamOf(Array.from(a.a), 'D')),
    'stream([J)Ljava/util/stream/LongStream;': S((j, a) => jvm.primStreamOf(Array.from(a.a), 'J')),
    'toString([Ljava/lang/Object;)Ljava/lang/String;': S((j, a) => (a === null ? 'null' : collectionToString(Array.from(a.a)))),
    'deepToString([Ljava/lang/Object;)Ljava/lang/String;': S((j, a) => (a === null ? 'null' : collectionToString(Array.from(a.a)))),
    'equals([Ljava/lang/Object;[Ljava/lang/Object;)Z': S((j, a, b) => (a === b ? 1 : a === null || b === null || a.a.length !== b.a.length ? 0 : Array.from(a.a).every((x, i) => jvm.jequals(x, b.a[i])) ? 1 : 0)),
    'hashCode([Ljava/lang/Object;)I': S((j, a) => (a === null ? 0 : listHash(Array.from(a.a)))),
    'deepHashCode([Ljava/lang/Object;)I': S((j, a) => (a === null ? 0 : listHash(Array.from(a.a)))),
    'sort([Ljava/lang/Object;)V': S((j, a) => { const items = Array.from(a.a); jvm.sortJs(items, null); items.forEach((x, i) => { a.a[i] = x; }); }),
    'sort([Ljava/lang/Object;Ljava/util/Comparator;)V': S((j, a, c) => { const items = Array.from(a.a); jvm.sortJs(items, c); items.forEach((x, i) => { a.a[i] = x; }); }),
    'sort([Ljava/lang/Object;IILjava/util/Comparator;)V': S((j, a, s, e, c) => { const items = Array.from(a.a.slice(s, e)); jvm.sortJs(items, c); items.forEach((x, i) => { a.a[s + i] = x; }); }),
    'fill([Ljava/lang/Object;Ljava/lang/Object;)V': S((j, a, v) => { a.a.fill(v); }),
    'fill([Ljava/lang/Object;IILjava/lang/Object;)V': S((j, a, s, e, v) => { a.a.fill(v, s, e); }),
    'copyOf([Ljava/lang/Object;I)[Ljava/lang/Object;': S((j, a, n) => { const r = jvm.newArray(a.cls.elem, n); for (let i = 0; i < Math.min(n, a.a.length); i++) r.a[i] = a.a[i]; return r; }),
    'copyOf([Ljava/lang/Object;ILjava/lang/Class;)[Ljava/lang/Object;': S((j, a, n, c) => { const r = jvm.newArray(c.rt.elem, n); for (let i = 0; i < Math.min(n, a.a.length); i++) r.a[i] = a.a[i]; return r; }),
    'copyOfRange([Ljava/lang/Object;II)[Ljava/lang/Object;': S((j, a, s, e) => { const r = jvm.newArray(a.cls.elem, e - s); for (let i = s; i < Math.min(e, a.a.length); i++) r.a[i - s] = a.a[i]; return r; }),
    'setAll([Ljava/lang/Object;Ljava/util/function/IntFunction;)V': S((j, a, fn) => { for (let i = 0; i < a.a.length; i++) a.a[i] = jvm.call(fn, 'apply(I)Ljava/lang/Object;', i); }),
    'binarySearch([Ljava/lang/Object;Ljava/lang/Object;)I': S((j, a, k) => { let lo = 0, hi = a.a.length - 1; while (lo <= hi) { const mid = (lo + hi) >>> 1, c = jvm.call(a.a[mid], 'compareTo(Ljava/lang/Object;)I', k); if (c < 0) lo = mid + 1; else if (c > 0) hi = mid - 1; else return mid; } return -(lo + 1); }),
  };
  for (const p of ['I', 'J', 'F', 'D', 'B', 'S', 'C', 'Z']) {
    Object.assign(arraysMethods, {
      ['fill([' + p + p + ')V']: S((j, a, v) => { a.a.fill(v); }),
      ['fill([' + p + 'II' + p + ')V']: S((j, a, s, e, v) => { a.a.fill(v, s, e); }),
      ['copyOf([' + p + 'I)[' + p]: S((j, a, n) => { const r = jvm.newArray(p, n); r.a.set(a.a.subarray(0, Math.min(n, a.a.length))); return r; }),
      ['copyOfRange([' + p + 'II)[' + p]: S((j, a, s, e) => { const r = jvm.newArray(p, e - s); r.a.set(a.a.subarray(s, Math.min(e, a.a.length))); return r; }),
      ['equals([' + p + '[' + p + ')Z']: S((j, a, b) => (a === b ? 1 : a === null || b === null || a.a.length !== b.a.length ? 0 : a.a.every((x, i) => Object.is(x, b.a[i]) || x === b.a[i]) ? 1 : 0)),
      ['hashCode([' + p + ')I']: S((j, a) => { if (a === null) return 0; let h = 1; for (const x of a.a) h = (Math.imul(31, h) + (p === 'J' ? Number(BigInt.asIntN(32, x ^ (BigInt.asUintN(64, x) >> 32n))) : p === 'F' ? jvm.callStatic('java/lang/Float', 'floatToIntBits(F)I', x) : p === 'D' ? jvm.callStatic('java/lang/Double', 'hashCode(D)I', x) : p === 'Z' ? (x ? 1231 : 1237) : x)) | 0; return h; }),
      ['toString([' + p + ')Ljava/lang/String;']: S((j, a) => (a === null ? 'null' : '[' + Array.from(a.a, (x) => (p === 'F' ? jvm.javaFloatString(x) : p === 'D' ? jvm.javaDoubleString(x) : p === 'C' ? String.fromCharCode(x) : p === 'Z' ? (x ? 'true' : 'false') : String(x))).join(', ') + ']')),
      ['sort([' + p + ')V']: S((j, a) => { a.a.sort(primCmp); }),
      ['sort([' + p + 'II)V']: S((j, a, s, e) => { a.a.subarray(s, e).sort(primCmp); }),
    });
  }
  def('java/util/Arrays', { methods: arraysMethods });

  // ---- Optional --------------------------------------------------------------------------------------------
  def('java/util/Optional', {
    clinit: (j, c) => { const e = new JObj(c); e.value = null; c.staticValues.EMPTY = e; },
    methods: {
      'empty()Ljava/util/Optional;': S(() => jvm.init(jvm.cls('java/util/Optional')).staticValues.EMPTY),
      'of(Ljava/lang/Object;)Ljava/util/Optional;': S((j, v) => { if (v === null) throw jvm.makeThrown('java/lang/NullPointerException', null); return jvm.optional(v); }),
      'ofNullable(Ljava/lang/Object;)Ljava/util/Optional;': S((j, v) => jvm.optional(v)),
      'isPresent()Z': (j, self) => (self.value !== null ? 1 : 0),
      'isEmpty()Z': (j, self) => (self.value === null ? 1 : 0),
      'get()Ljava/lang/Object;': (j, self) => { if (self.value === null) throw jvm.makeThrown('java/util/NoSuchElementException', 'No value present'); return self.value; },
      'orElseThrow()Ljava/lang/Object;': (j, self) => { if (self.value === null) throw jvm.makeThrown('java/util/NoSuchElementException', 'No value present'); return self.value; },
      'orElseThrow(Ljava/util/function/Supplier;)Ljava/lang/Object;': (j, self, s) => { if (self.value === null) throw new (require('../jvm').Thrown)(jvm.call(s, 'get()Ljava/lang/Object;')); return self.value; },
      'orElse(Ljava/lang/Object;)Ljava/lang/Object;': (j, self, d) => (self.value !== null ? self.value : d),
      'orElseGet(Ljava/util/function/Supplier;)Ljava/lang/Object;': (j, self, s) => (self.value !== null ? self.value : jvm.call(s, 'get()Ljava/lang/Object;')),
      'ifPresent(Ljava/util/function/Consumer;)V': (j, self, fn) => { if (self.value !== null) jvm.call(fn, 'accept(Ljava/lang/Object;)V', self.value); },
      'ifPresentOrElse(Ljava/util/function/Consumer;Ljava/lang/Runnable;)V': (j, self, fn, r) => { if (self.value !== null) jvm.call(fn, 'accept(Ljava/lang/Object;)V', self.value); else jvm.call(r, 'run()V'); },
      'map(Ljava/util/function/Function;)Ljava/util/Optional;': (j, self, fn) => (self.value === null ? self : jvm.optional(jvm.call(fn, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', self.value))),
      'flatMap(Ljava/util/function/Function;)Ljava/util/Optional;': (j, self, fn) => (self.value === null ? self : jvm.call(fn, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', self.value)),
      'filter(Ljava/util/function/Predicate;)Ljava/util/Optional;': (j, self, p) => (self.value === null || jvm.call(p, 'test(Ljava/lang/Object;)Z', self.value) ? self : jvm.optional(null)),
      'or(Ljava/util/function/Supplier;)Ljava/util/Optional;': (j, self, s) => (self.value !== null ? self : jvm.call(s, 'get()Ljava/lang/Object;')),
      'stream()Ljava/util/stream/Stream;': (j, self) => jvm.streamOf(self.value === null ? [] : [self.value]),
      'equals(Ljava/lang/Object;)Z': (j, self, o) => (o instanceof JObj && o.cls === self.cls && jvm.jequals(self.value, o.value) ? 1 : 0),
      'hashCode()I': (j, self) => jvm.jhash(self.value),
      'toString()Ljava/lang/String;': (j, self) => (self.value === null ? 'Optional.empty' : 'Optional[' + str(self.value) + ']'),
    },
  });
  jvm.optional = (v) => { if (v === null) return jvm.init(jvm.cls('java/util/Optional')).staticValues.EMPTY; const o = jvm.newObject('java/util/Optional'); o.value = v; return o; };
  for (const [cls, d] of [['java/util/OptionalInt', 'I'], ['java/util/OptionalDouble', 'D'], ['java/util/OptionalLong', 'J']]) {
    const g = d === 'I' ? 'getAsInt' : d === 'D' ? 'getAsDouble' : 'getAsLong';
    def(cls, { methods: {
      ['empty()L' + cls + ';']: S(() => { const o = jvm.newObject(cls); o.present = false; return o; }),
      ['of(' + d + ')L' + cls + ';']: S((j, v) => { const o = jvm.newObject(cls); o.present = true; o.value = v; return o; }),
      'isPresent()Z': (j, self) => (self.present ? 1 : 0),
      'isEmpty()Z': (j, self) => (self.present ? 0 : 1),
      [g + '()' + d]: (j, self) => { if (!self.present) throw jvm.makeThrown('java/util/NoSuchElementException', 'No value present'); return self.value; },
      ['orElseThrow()' + d]: (j, self) => { if (!self.present) throw jvm.makeThrown('java/util/NoSuchElementException', 'No value present'); return self.value; },
      ['orElse(' + d + ')' + d]: (j, self, v) => (self.present ? self.value : v),
    } });
  }
  jvm.primOptional = (d, present, v) => { const cls = d === 'I' ? 'java/util/OptionalInt' : d === 'D' ? 'java/util/OptionalDouble' : 'java/util/OptionalLong'; const o = jvm.newObject(cls); o.present = present; o.value = v; return o; };

  // ---- functional interfaces (defaults + statics) ----------------------------------------------------------
  const F = (iface, methods = {}) => def(iface, { interface: true, methods });
  F('java/util/function/Function', {
    'andThen(Ljava/util/function/Function;)Ljava/util/function/Function;': (j, self, g) => jvm.jsfn('java/util/function/Function', (x) => jvm.call(g, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', jvm.call(self, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', x))),
    'compose(Ljava/util/function/Function;)Ljava/util/function/Function;': (j, self, g) => jvm.jsfn('java/util/function/Function', (x) => jvm.call(self, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', jvm.call(g, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', x))),
    'identity()Ljava/util/function/Function;': S(() => jvm.jsfn('java/util/function/Function', (x) => x)),
  });
  F('java/util/function/UnaryOperator', { 'identity()Ljava/util/function/UnaryOperator;': S(() => jvm.jsfn('java/util/function/UnaryOperator', (x) => x)) });
  def('java/util/function/UnaryOperator', { interface: true, interfaces: ['java/util/function/Function'], methods: {} });
  F('java/util/function/BiFunction', {
    'andThen(Ljava/util/function/Function;)Ljava/util/function/BiFunction;': (j, self, g) => jvm.jsfn('java/util/function/BiFunction', (a, b) => jvm.call(g, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', jvm.call(self, 'apply(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', a, b))),
  });
  def('java/util/function/BinaryOperator', { interface: true, interfaces: ['java/util/function/BiFunction'], methods: {
    'minBy(Ljava/util/Comparator;)Ljava/util/function/BinaryOperator;': S((j, c) => jvm.jsfn('java/util/function/BinaryOperator', (a, b) => (jvm.call(c, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', a, b) <= 0 ? a : b))),
    'maxBy(Ljava/util/Comparator;)Ljava/util/function/BinaryOperator;': S((j, c) => jvm.jsfn('java/util/function/BinaryOperator', (a, b) => (jvm.call(c, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', a, b) >= 0 ? a : b))),
  } });
  F('java/util/function/Consumer', {
    'andThen(Ljava/util/function/Consumer;)Ljava/util/function/Consumer;': (j, self, g) => jvm.jsfn('java/util/function/Consumer', (x) => { jvm.call(self, 'accept(Ljava/lang/Object;)V', x); jvm.call(g, 'accept(Ljava/lang/Object;)V', x); }),
  });
  F('java/util/function/BiConsumer', {
    'andThen(Ljava/util/function/BiConsumer;)Ljava/util/function/BiConsumer;': (j, self, g) => jvm.jsfn('java/util/function/BiConsumer', (a, b) => { jvm.call(self, 'accept(Ljava/lang/Object;Ljava/lang/Object;)V', a, b); jvm.call(g, 'accept(Ljava/lang/Object;Ljava/lang/Object;)V', a, b); }),
  });
  F('java/util/function/Predicate', {
    'negate()Ljava/util/function/Predicate;': (j, self) => jvm.jsfn('java/util/function/Predicate', (x) => (jvm.call(self, 'test(Ljava/lang/Object;)Z', x) ? 0 : 1)),
    'and(Ljava/util/function/Predicate;)Ljava/util/function/Predicate;': (j, self, o) => jvm.jsfn('java/util/function/Predicate', (x) => (jvm.call(self, 'test(Ljava/lang/Object;)Z', x) && jvm.call(o, 'test(Ljava/lang/Object;)Z', x) ? 1 : 0)),
    'or(Ljava/util/function/Predicate;)Ljava/util/function/Predicate;': (j, self, o) => jvm.jsfn('java/util/function/Predicate', (x) => (jvm.call(self, 'test(Ljava/lang/Object;)Z', x) || jvm.call(o, 'test(Ljava/lang/Object;)Z', x) ? 1 : 0)),
    'not(Ljava/util/function/Predicate;)Ljava/util/function/Predicate;': S((j, p) => jvm.jsfn('java/util/function/Predicate', (x) => (jvm.call(p, 'test(Ljava/lang/Object;)Z', x) ? 0 : 1))),
    'isEqual(Ljava/lang/Object;)Ljava/util/function/Predicate;': S((j, v) => jvm.jsfn('java/util/function/Predicate', (x) => (jvm.jequals(v, x) ? 1 : 0))),
  });
  F('java/util/function/BiPredicate', {
    'negate()Ljava/util/function/BiPredicate;': (j, self) => jvm.jsfn('java/util/function/BiPredicate', (a, b) => (jvm.call(self, 'test(Ljava/lang/Object;Ljava/lang/Object;)Z', a, b) ? 0 : 1)),
    'and(Ljava/util/function/BiPredicate;)Ljava/util/function/BiPredicate;': (j, self, o) => jvm.jsfn('java/util/function/BiPredicate', (a, b) => (jvm.call(self, 'test(Ljava/lang/Object;Ljava/lang/Object;)Z', a, b) && jvm.call(o, 'test(Ljava/lang/Object;Ljava/lang/Object;)Z', a, b) ? 1 : 0)),
  });
  for (const n of ['Supplier', 'IntFunction', 'IntPredicate', 'IntUnaryOperator', 'IntBinaryOperator', 'ToIntFunction', 'ToLongFunction', 'ToDoubleFunction', 'IntConsumer', 'LongFunction', 'DoubleFunction',
    'IntSupplier', 'BooleanSupplier', 'LongSupplier', 'DoubleSupplier', 'ObjIntConsumer', 'IntToLongFunction', 'IntToDoubleFunction', 'LongUnaryOperator', 'DoubleUnaryOperator',
    'ToIntBiFunction', 'ToDoubleBiFunction', 'LongPredicate', 'DoublePredicate', 'LongConsumer', 'DoubleConsumer', 'LongBinaryOperator', 'DoubleBinaryOperator', 'IntToObjFunction', 'ObjLongConsumer', 'LongToIntFunction']) {
    F('java/util/function/' + n);
  }
  F('java/util/function/IntUnaryOperator', {
    'identity()Ljava/util/function/IntUnaryOperator;': S(() => jvm.jsfn('java/util/function/IntUnaryOperator', (x) => x)),
    'andThen(Ljava/util/function/IntUnaryOperator;)Ljava/util/function/IntUnaryOperator;': (j, self, g) => jvm.jsfn('java/util/function/IntUnaryOperator', (x) => jvm.call(g, 'applyAsInt(I)I', jvm.call(self, 'applyAsInt(I)I', x))),
  });
  F('java/util/function/IntPredicate', {
    'negate()Ljava/util/function/IntPredicate;': (j, self) => jvm.jsfn('java/util/function/IntPredicate', (x) => (jvm.call(self, 'test(I)Z', x) ? 0 : 1)),
  });

  // ---- Comparator ------------------------------------------------------------------------------------------
  const C = 'java/util/Comparator';
  const cmpCall = (c, a, b) => jvm.call(c, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', a, b);
  const natural = (a, b) => (typeof a === 'string' && typeof b === 'string' ? jvm.call(a, 'compareTo(Ljava/lang/Object;)I', b) : jvm.call(a, 'compareTo(Ljava/lang/Object;)I', b));
  F(C, {
    'reversed()Ljava/util/Comparator;': (j, self) => jvm.jsfn(C, (a, b) => cmpCall(self, b, a)),
    'thenComparing(Ljava/util/Comparator;)Ljava/util/Comparator;': (j, self, o) => jvm.jsfn(C, (a, b) => cmpCall(self, a, b) || cmpCall(o, a, b)),
    'thenComparing(Ljava/util/function/Function;)Ljava/util/Comparator;': (j, self, k) => jvm.jsfn(C, (a, b) => cmpCall(self, a, b) || natural(jvm.call(k, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', a), jvm.call(k, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', b))),
    'thenComparing(Ljava/util/function/Function;Ljava/util/Comparator;)Ljava/util/Comparator;': (j, self, k, c) => jvm.jsfn(C, (a, b) => cmpCall(self, a, b) || cmpCall(c, jvm.call(k, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', a), jvm.call(k, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', b))),
    'thenComparingInt(Ljava/util/function/ToIntFunction;)Ljava/util/Comparator;': (j, self, k) => jvm.jsfn(C, (a, b) => { const r = cmpCall(self, a, b); if (r) return r; const x = jvm.call(k, 'applyAsInt(Ljava/lang/Object;)I', a), y = jvm.call(k, 'applyAsInt(Ljava/lang/Object;)I', b); return x < y ? -1 : x > y ? 1 : 0; }),
    'thenComparingDouble(Ljava/util/function/ToDoubleFunction;)Ljava/util/Comparator;': (j, self, k) => jvm.jsfn(C, (a, b) => { const r = cmpCall(self, a, b); if (r) return r; return jvm.callStatic('java/lang/Double', 'compare(DD)I', jvm.call(k, 'applyAsDouble(Ljava/lang/Object;)D', a), jvm.call(k, 'applyAsDouble(Ljava/lang/Object;)D', b)); }),
    'comparing(Ljava/util/function/Function;)Ljava/util/Comparator;': S((j, k) => jvm.jsfn(C, (a, b) => natural(jvm.call(k, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', a), jvm.call(k, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', b)))),
    'comparing(Ljava/util/function/Function;Ljava/util/Comparator;)Ljava/util/Comparator;': S((j, k, c) => jvm.jsfn(C, (a, b) => cmpCall(c, jvm.call(k, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', a), jvm.call(k, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', b)))),
    'comparingInt(Ljava/util/function/ToIntFunction;)Ljava/util/Comparator;': S((j, k) => jvm.jsfn(C, (a, b) => { const x = jvm.call(k, 'applyAsInt(Ljava/lang/Object;)I', a), y = jvm.call(k, 'applyAsInt(Ljava/lang/Object;)I', b); return x < y ? -1 : x > y ? 1 : 0; })),
    'comparingLong(Ljava/util/function/ToLongFunction;)Ljava/util/Comparator;': S((j, k) => jvm.jsfn(C, (a, b) => { const x = jvm.call(k, 'applyAsLong(Ljava/lang/Object;)J', a), y = jvm.call(k, 'applyAsLong(Ljava/lang/Object;)J', b); return x < y ? -1 : x > y ? 1 : 0; })),
    'comparingDouble(Ljava/util/function/ToDoubleFunction;)Ljava/util/Comparator;': S((j, k) => jvm.jsfn(C, (a, b) => jvm.callStatic('java/lang/Double', 'compare(DD)I', jvm.call(k, 'applyAsDouble(Ljava/lang/Object;)D', a), jvm.call(k, 'applyAsDouble(Ljava/lang/Object;)D', b)))),
    'naturalOrder()Ljava/util/Comparator;': S(() => jvm.jsfn(C, natural)),
    'reverseOrder()Ljava/util/Comparator;': S(() => jvm.jsfn(C, (a, b) => natural(b, a))),
    'nullsFirst(Ljava/util/Comparator;)Ljava/util/Comparator;': S((j, c) => jvm.jsfn(C, (a, b) => (a === null ? (b === null ? 0 : -1) : b === null ? 1 : c ? cmpCall(c, a, b) : 0))),
    'nullsLast(Ljava/util/Comparator;)Ljava/util/Comparator;': S((j, c) => jvm.jsfn(C, (a, b) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : c ? cmpCall(c, a, b) : 0))),
  });

  // ---- misc java.util --------------------------------------------------------------------------------------
  def('java/util/Locale', {
    clinit: (j, c) => { for (const n of ['ROOT', 'ENGLISH', 'US', 'UK', 'GERMAN', 'FRENCH']) { const o = new JObj(c); o.tag = n === 'ROOT' ? '' : 'en'; c.staticValues[n] = o; } },
    methods: {
      'getDefault()Ljava/util/Locale;': S(() => jvm.init(jvm.cls('java/util/Locale')).staticValues.ROOT),
      'toString()Ljava/lang/String;': (j, self) => self.tag,
      'forLanguageTag(Ljava/lang/String;)Ljava/util/Locale;': S((j, t) => { const o = jvm.newObject('java/util/Locale'); o.tag = t; return o; }),
    },
  });
  def('java/util/UUID', { interfaces: ['java/lang/Comparable', 'java/io/Serializable'], methods: {
    '<init>(JJ)V': (j, self, hi, lo) => { self.hi = hi; self.lo = lo; },
    'getMostSignificantBits()J': (j, self) => self.hi, 'getLeastSignificantBits()J': (j, self) => self.lo,
    'toString()Ljava/lang/String;': (j, self) => { const h = BigInt.asUintN(64, self.hi).toString(16).padStart(16, '0') + BigInt.asUintN(64, self.lo).toString(16).padStart(16, '0'); return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20); },
    'hashCode()I': (j, self) => { const x = self.hi ^ self.lo; return Number(BigInt.asIntN(32, (x >> 32n) ^ x)); },
    'equals(Ljava/lang/Object;)Z': (j, self, o) => (o instanceof JObj && o.cls === self.cls && o.hi === self.hi && o.lo === self.lo ? 1 : 0),
    'fromString(Ljava/lang/String;)Ljava/util/UUID;': S((j, s) => { const h = s.replace(/-/g, ''); const o = jvm.newObject('java/util/UUID'); o.hi = BigInt.asIntN(64, BigInt('0x' + h.slice(0, 16))); o.lo = BigInt.asIntN(64, BigInt('0x' + h.slice(16))); return o; }),
    'randomUUID()Ljava/util/UUID;': S(() => { const o = jvm.newObject('java/util/UUID'); o.hi = 0x1234n; o.lo = 0x5678n; return o; }),
    'nameUUIDFromBytes([B)Ljava/util/UUID;': S(() => { const o = jvm.newObject('java/util/UUID'); o.hi = 0n; o.lo = 0n; return o; }),
  } });
  // java.util.Random: OpenJDK's 48-bit LCG, bit-exact
  const MULT = 0x5DEECE66Dn, MASK = (1n << 48n) - 1n;
  let seedUniquifier = 8682522807148012n;
  const nextBits = (self, bits) => { self.seed = (self.seed * MULT + 0xBn) & MASK; return Number(BigInt.asIntN(32, self.seed >> BigInt(48 - bits))); };
  const randomMethods = {
    '<init>()V': (j, self) => { seedUniquifier = BigInt.asIntN(64, seedUniquifier * 1181783497276652981n); self.seed = (BigInt.asIntN(64, seedUniquifier ^ BigInt(Date.now()) * 1000000n) ^ MULT) & MASK; },
    '<init>(J)V': (j, self, s) => { self.seed = (s ^ MULT) & MASK; },
    'setSeed(J)V': (j, self, s) => { self.seed = (s ^ MULT) & MASK; self.haveNextNextGaussian = false; },
    'next(I)I': (j, self, bits) => nextBits(self, bits),
    'nextInt()I': (j, self) => nextBits(self, 32),
    'nextInt(I)I': (j, self, bound) => {
      if (bound <= 0) throw jvm.makeThrown('java/lang/IllegalArgumentException', 'bound must be positive');
      let r = nextBits(self, 31);
      const m = bound - 1;
      if ((bound & m) === 0) return Number((BigInt(bound) * BigInt(r)) >> 31n);
      for (let u = r; u - (r = u % bound) + m < 0 || u - r + m > 2147483647; u = nextBits(self, 31));
      return r;
    },
    'nextInt(II)I': (j, self, lo, hi) => lo + jvm.call(self, 'nextInt(I)I', hi - lo),
    'nextLong()J': (j, self) => BigInt.asIntN(64, (BigInt(nextBits(self, 32)) << 32n) + BigInt(nextBits(self, 32))),
    'nextBoolean()Z': (j, self) => (nextBits(self, 1) !== 0 ? 1 : 0),
    'nextFloat()F': (j, self) => Math.fround(nextBits(self, 24) / (1 << 24)),
    'nextDouble()D': (j, self) => (nextBits(self, 26) * 134217728 + nextBits(self, 27)) * 1.1102230246251565e-16,
    'nextGaussian()D': (j, self) => {
      if (self.haveNextNextGaussian) { self.haveNextNextGaussian = false; return self.nextNextGaussian; }
      let v1, v2, s;
      do { v1 = 2 * jvm.call(self, 'nextDouble()D') - 1; v2 = 2 * jvm.call(self, 'nextDouble()D') - 1; s = v1 * v1 + v2 * v2; } while (s >= 1 || s === 0);
      const mul = Math.sqrt(-2 * Math.log(s) / s);
      self.nextNextGaussian = v2 * mul; self.haveNextNextGaussian = true;
      return v1 * mul;
    },
    'nextBytes([B)V': (j, self, a) => { for (let i = 0; i < a.a.length;) for (let rnd = nextBits(self, 32), n = Math.min(a.a.length - i, 4); n-- > 0; rnd >>= 8) a.a[i++] = (rnd << 24) >> 24; },
  };
  def('java/util/random/RandomGenerator', { interface: true, methods: {} });
  def('java/util/Random', { interfaces: ['java/util/random/RandomGenerator', 'java/io/Serializable'], methods: randomMethods });
  def('java/util/concurrent/ThreadLocalRandom', { super: 'java/util/Random', methods: { 'current()Ljava/util/concurrent/ThreadLocalRandom;': S(() => { const c = jvm.cls('java/util/concurrent/ThreadLocalRandom'); if (!c.inst) { c.inst = new JObj(c); c.inst.seed = 42n; } return c.inst; }) } });
  def('java/util/BitSet', { methods: {
    '<init>()V': (j, self) => { self.bits = new Set(); }, '<init>(I)V': (j, self) => { self.bits = new Set(); },
    'set(I)V': (j, self, i) => { self.bits.add(i); }, 'set(IZ)V': (j, self, i, v) => { if (v) self.bits.add(i); else self.bits.delete(i); },
    'set(II)V': (j, self, a, b) => { for (let i = a; i < b; i++) self.bits.add(i); },
    'get(I)Z': (j, self, i) => (self.bits.has(i) ? 1 : 0), 'clear(I)V': (j, self, i) => { self.bits.delete(i); }, 'clear()V': (j, self) => self.bits.clear(),
    'cardinality()I': (j, self) => self.bits.size, 'isEmpty()Z': (j, self) => (self.bits.size ? 0 : 1),
    'nextSetBit(I)I': (j, self, i) => { const s = [...self.bits].filter((x) => x >= i).sort((a, b) => a - b); return s.length ? s[0] : -1; },
    'nextClearBit(I)I': (j, self, i) => { while (self.bits.has(i)) i++; return i; },
    'length()I': (j, self) => (self.bits.size ? Math.max(...self.bits) + 1 : 0),
  } });
  def('java/util/StringJoiner', { methods: {
    '<init>(Ljava/lang/CharSequence;)V': (j, self, d) => { self.d = str(d); self.p = ''; self.s = ''; self.parts = []; },
    '<init>(Ljava/lang/CharSequence;Ljava/lang/CharSequence;Ljava/lang/CharSequence;)V': (j, self, d, p, s) => { self.d = str(d); self.p = str(p); self.s = str(s); self.parts = []; },
    'add(Ljava/lang/CharSequence;)Ljava/util/StringJoiner;': (j, self, v) => { self.parts.push(str(v)); return self; },
    'toString()Ljava/lang/String;': (j, self) => self.p + self.parts.join(self.d) + self.s,
    'length()I': (j, self) => (self.p + self.parts.join(self.d) + self.s).length,
  } });
  def('java/util/Spliterator', { interface: true, methods: {} });
  jvm.makeSpliterator = (coll) => { const o = jvm.newObject('mcjs/Spliterator'); o.items = jvm.toJsArray(coll); return o; };
  def('mcjs/Spliterator', { interfaces: ['java/util/Spliterator'], methods: {
    'forEachRemaining(Ljava/util/function/Consumer;)V': (j, self, fn) => { for (const x of self.items) jvm.call(fn, 'accept(Ljava/lang/Object;)V', x); self.items = []; },
    'tryAdvance(Ljava/util/function/Consumer;)Z': (j, self, fn) => { if (!self.items.length) return 0; jvm.call(fn, 'accept(Ljava/lang/Object;)V', self.items.shift()); return 1; },
    'estimateSize()J': (j, self) => BigInt(self.items.length),
    'characteristics()I': () => 0x10,
  } });

  // ---- atomic / concurrent bits game code touches during static init ---------------------------------------
  const atomic = (cls, d) => def(cls, { methods: {
    '<init>()V': (j, self) => { self.v = d === 'J' ? 0n : d === 'L' ? null : 0; },
    ['<init>(' + (d === 'L' ? OBJ : d) + ')V']: (j, self, v) => { self.v = v; },
    ['get()' + (d === 'L' ? OBJ : d)]: (j, self) => self.v,
    ['set(' + (d === 'L' ? OBJ : d) + ')V']: (j, self, v) => { self.v = v; },
    ['lazySet(' + (d === 'L' ? OBJ : d) + ')V']: (j, self, v) => { self.v = v; },
    ['getAndSet(' + (d === 'L' ? OBJ : d) + ')' + (d === 'L' ? OBJ : d)]: (j, self, v) => { const o = self.v; self.v = v; return o; },
    ['compareAndSet(' + (d === 'L' ? OBJ + OBJ : d + d) + ')Z']: (j, self, a, b) => { if (self.v === a) { self.v = b; return 1; } return 0; },
    ...(d === 'I' ? { 'updateAndGet(Ljava/util/function/IntUnaryOperator;)I': (j, self, f) => (self.v = jvm.call(f, 'applyAsInt(I)I', self.v)), 'getAndUpdate(Ljava/util/function/IntUnaryOperator;)I': (j, self, f) => { const o = self.v; self.v = jvm.call(f, 'applyAsInt(I)I', o); return o; }, 'incrementAndGet()I': (j, self) => (self.v = (self.v + 1) | 0), 'getAndIncrement()I': (j, self) => { const o = self.v; self.v = (o + 1) | 0; return o; }, 'decrementAndGet()I': (j, self) => (self.v = (self.v - 1) | 0), 'getAndDecrement()I': (j, self) => { const o = self.v; self.v = (o - 1) | 0; return o; }, 'addAndGet(I)I': (j, self, d2) => (self.v = (self.v + d2) | 0), 'getAndAdd(I)I': (j, self, d2) => { const o = self.v; self.v = (o + d2) | 0; return o; }, 'intValue()I': (j, self) => self.v } : {}),
    ...(d === 'J' ? { 'updateAndGet(Ljava/util/function/LongUnaryOperator;)J': (j, self, f) => (self.v = jvm.call(f, 'applyAsLong(J)J', self.v)), 'getAndUpdate(Ljava/util/function/LongUnaryOperator;)J': (j, self, f) => { const o = self.v; self.v = jvm.call(f, 'applyAsLong(J)J', o); return o; }, 'longValue()J': (j, self) => self.v, 'incrementAndGet()J': (j, self) => (self.v = BigInt.asIntN(64, self.v + 1n)), 'getAndIncrement()J': (j, self) => { const o = self.v; self.v = BigInt.asIntN(64, o + 1n); return o; }, 'addAndGet(J)J': (j, self, d2) => (self.v = BigInt.asIntN(64, self.v + d2)), 'getAndAdd(J)J': (j, self, d2) => { const o = self.v; self.v = BigInt.asIntN(64, o + d2); return o; } } : {}),
    ...(d === 'L' ? { 'updateAndGet(Ljava/util/function/UnaryOperator;)Ljava/lang/Object;': (j, self, f) => (self.v = jvm.call(f, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', self.v)), 'getAndUpdate(Ljava/util/function/UnaryOperator;)Ljava/lang/Object;': (j, self, f) => { const o = self.v; self.v = jvm.call(f, 'apply(Ljava/lang/Object;)Ljava/lang/Object;', o); return o; } } : {}),
    'toString()Ljava/lang/String;': (j, self) => str(d === 'L' ? self.v : String(self.v)),
  } });
  atomic('java/util/concurrent/atomic/AtomicInteger', 'I');
  atomic('java/util/concurrent/atomic/AtomicLong', 'J');
  atomic('java/util/concurrent/atomic/AtomicBoolean', 'Z');
  atomic('java/util/concurrent/atomic/AtomicReference', 'L');
  def('java/util/concurrent/locks/Lock', { interface: true, methods: {} });
  def('java/util/concurrent/locks/ReentrantLock', { interfaces: ['java/util/concurrent/locks/Lock'], methods: { '<init>()V': () => undefined, '<init>(Z)V': () => undefined, 'lock()V': () => undefined, 'unlock()V': () => undefined, 'tryLock()Z': () => 1, 'isLocked()Z': () => 0, 'isHeldByCurrentThread()Z': () => 1 } });
  def('java/util/concurrent/locks/ReadWriteLock', { interface: true, methods: {} });
  def('java/util/concurrent/locks/ReentrantReadWriteLock', { interfaces: ['java/util/concurrent/locks/ReadWriteLock'], methods: { '<init>()V': () => undefined, 'readLock()Ljava/util/concurrent/locks/ReentrantReadWriteLock$ReadLock;': () => jvm.construct('java/util/concurrent/locks/ReentrantLock', '()V'), 'writeLock()Ljava/util/concurrent/locks/ReentrantReadWriteLock$WriteLock;': () => jvm.construct('java/util/concurrent/locks/ReentrantLock', '()V') } });
  def('java/util/concurrent/locks/ReentrantReadWriteLock$ReadLock', { super: 'java/util/concurrent/locks/ReentrantLock', methods: {} });
  def('java/util/concurrent/locks/ReentrantReadWriteLock$WriteLock', { super: 'java/util/concurrent/locks/ReentrantLock', methods: {} });
  def('java/util/concurrent/Executor', { interface: true, methods: {} });
  def('java/util/concurrent/TimeUnit', { methods: {} });

  jvm.immutableListOf = immutableList;
}

module.exports = install;
module.exports.JHashMap = JHashMap;
