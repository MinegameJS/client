// java.util.stream (eager, array-backed; sequential semantics), Collectors, and java.io basics.
'use strict';
const { JObj, Thrown } = require('../jvm');

function install(jvm) {
  const def = (n, s) => jvm.def(n, s);
  const S = (fn) => { fn.isStatic = true; return fn; };
  const str = (v) => jvm.str(v);
  const A1 = 'apply(Ljava/lang/Object;)Ljava/lang/Object;';
  const fn1 = (f, x) => jvm.call(f, A1, x);
  const test = (p, x) => jvm.call(p, 'test(Ljava/lang/Object;)Z', x);
  const accept = (c, x) => jvm.call(c, 'accept(Ljava/lang/Object;)V', x);

  // ---- Stream<Object> ----------------------------------------------------------------------------------------
  // A stream holds a lazily produced JS array: self.src() -> array. Operations compose functions, so
  // short-circuiting terminal ops (findFirst, anyMatch, limit) still see the full upstream evaluated; the
  // game's static-init streams have no side effects that depend on laziness.
  const mk = (cls, items) => { const o = jvm.newObject(cls); o.items = items; return o; };
  jvm.streamOf = (items) => mk('mcjs/Stream', items);
  jvm.intStreamOf = (items) => mk('mcjs/IntStream', items);
  jvm.primStreamOf = (items, d) => mk(d === 'I' ? 'mcjs/IntStream' : d === 'J' ? 'mcjs/LongStream' : 'mcjs/DoubleStream', items);
  const optionalOf = (v) => jvm.optional(v === undefined ? null : v);
  const toArrayRes = (self, gen) => {
    const a = gen ? jvm.call(gen, 'apply(I)Ljava/lang/Object;', self.items.length) : jvm.newArray('Ljava/lang/Object;', self.items.length);
    self.items.forEach((x, i) => { a.a[i] = x; });
    return a;
  };
  const cmpFn = (c) => (c ? (a, b) => jvm.call(c, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', a, b) : (a, b) => jvm.call(a, 'compareTo(Ljava/lang/Object;)I', b));
  const flatItems = (r) => (r === null ? [] : r.items ? r.items : jvm.toJsArray(r));
  def('java/util/stream/BaseStream', { interface: true, interfaces: ['java/lang/AutoCloseable'], methods: {} });
  def('java/util/stream/Stream', { interface: true, interfaces: ['java/util/stream/BaseStream'], methods: {
    'of([Ljava/lang/Object;)Ljava/util/stream/Stream;': S((j, a) => jvm.streamOf(Array.from(a.a))),
    'of(Ljava/lang/Object;)Ljava/util/stream/Stream;': S((j, v) => jvm.streamOf([v])),
    'ofNullable(Ljava/lang/Object;)Ljava/util/stream/Stream;': S((j, v) => jvm.streamOf(v === null ? [] : [v])),
    'empty()Ljava/util/stream/Stream;': S(() => jvm.streamOf([])),
    'concat(Ljava/util/stream/Stream;Ljava/util/stream/Stream;)Ljava/util/stream/Stream;': S((j, a, b) => jvm.streamOf([...a.items, ...b.items])),
    'iterate(Ljava/lang/Object;Ljava/util/function/Predicate;Ljava/util/function/UnaryOperator;)Ljava/util/stream/Stream;': S((j, seed, p, f) => { const out = []; for (let x = seed; test(p, x); x = fn1(f, x)) out.push(x); return jvm.streamOf(out); }),
    'iterate(Ljava/lang/Object;Ljava/util/function/UnaryOperator;)Ljava/util/stream/Stream;': S((j, seed, f) => { const o = jvm.streamOf([]); o.infinite = { seed, f }; return o; }),
    'generate(Ljava/util/function/Supplier;)Ljava/util/stream/Stream;': S((j, s) => { const o = jvm.streamOf([]); o.infinite = { s }; return o; }),
  } });
  const common = {
    'close()V': () => undefined,
    'parallel()Ljava/util/stream/BaseStream;': (j, self) => self,
    'sequential()Ljava/util/stream/BaseStream;': (j, self) => self,
    'unordered()Ljava/util/stream/BaseStream;': (j, self) => self,
    'onClose(Ljava/lang/Runnable;)Ljava/util/stream/BaseStream;': (j, self) => self,
    'isParallel()Z': () => 0,
    'iterator()Ljava/util/Iterator;': (j, self) => jvm.iter(self.items),
    'spliterator()Ljava/util/Spliterator;': (j, self) => { const o = jvm.newObject('mcjs/Spliterator'); o.items = self.items.slice(); return o; },
  };
  const limitInfinite = (self, n) => {
    const out = [];
    if (self.infinite.s) for (let i = 0; i < n; i++) out.push(jvm.call(self.infinite.s, 'get()Ljava/lang/Object;'));
    else for (let i = 0, x = self.infinite.seed; i < n; i++, x = i < n ? fn1(self.infinite.f, x) : x) out.push(x);
    return out;
  };
  def('mcjs/Stream', { interfaces: ['java/util/stream/Stream'], methods: {
    ...common,
    'filter(Ljava/util/function/Predicate;)Ljava/util/stream/Stream;': (j, self, p) => jvm.streamOf(self.items.filter((x) => test(p, x))),
    'map(Ljava/util/function/Function;)Ljava/util/stream/Stream;': (j, self, f) => jvm.streamOf(self.items.map((x) => fn1(f, x))),
    'mapToInt(Ljava/util/function/ToIntFunction;)Ljava/util/stream/IntStream;': (j, self, f) => jvm.intStreamOf(self.items.map((x) => jvm.call(f, 'applyAsInt(Ljava/lang/Object;)I', x))),
    'mapToLong(Ljava/util/function/ToLongFunction;)Ljava/util/stream/LongStream;': (j, self, f) => jvm.primStreamOf(self.items.map((x) => jvm.call(f, 'applyAsLong(Ljava/lang/Object;)J', x)), 'J'),
    'mapToDouble(Ljava/util/function/ToDoubleFunction;)Ljava/util/stream/DoubleStream;': (j, self, f) => jvm.primStreamOf(self.items.map((x) => jvm.call(f, 'applyAsDouble(Ljava/lang/Object;)D', x)), 'D'),
    'flatMap(Ljava/util/function/Function;)Ljava/util/stream/Stream;': (j, self, f) => jvm.streamOf(self.items.flatMap((x) => flatItems(fn1(f, x)))),
    'flatMapToInt(Ljava/util/function/Function;)Ljava/util/stream/IntStream;': (j, self, f) => jvm.intStreamOf(self.items.flatMap((x) => flatItems(fn1(f, x)))),
    'mapMulti(Ljava/util/function/BiConsumer;)Ljava/util/stream/Stream;': (j, self, f) => { const out = []; const sink = jvm.jsfn('java/util/function/Consumer', (v) => { out.push(v); }); for (const x of self.items) jvm.call(f, 'accept(Ljava/lang/Object;Ljava/lang/Object;)V', x, sink); return jvm.streamOf(out); },
    'peek(Ljava/util/function/Consumer;)Ljava/util/stream/Stream;': (j, self, c) => { self.items.forEach((x) => accept(c, x)); return self; },
    'distinct()Ljava/util/stream/Stream;': (j, self) => { const m = new jvm.JHashMap(jvm, undefined, true); for (const x of self.items) m.put(x, true, true); return jvm.streamOf([...m.entries()].map((e) => e.key)); },
    'sorted()Ljava/util/stream/Stream;': (j, self) => { const a = self.items.slice(); jvm.sortJs(a, null); return jvm.streamOf(a); },
    'sorted(Ljava/util/Comparator;)Ljava/util/stream/Stream;': (j, self, c) => { const a = self.items.slice(); jvm.sortJs(a, c); return jvm.streamOf(a); },
    'limit(J)Ljava/util/stream/Stream;': (j, self, n) => jvm.streamOf(self.infinite ? limitInfinite(self, Number(n)) : self.items.slice(0, Number(n))),
    'skip(J)Ljava/util/stream/Stream;': (j, self, n) => jvm.streamOf(self.items.slice(Number(n))),
    'takeWhile(Ljava/util/function/Predicate;)Ljava/util/stream/Stream;': (j, self, p) => { const out = []; for (const x of self.items) { if (!test(p, x)) break; out.push(x); } return jvm.streamOf(out); },
    'dropWhile(Ljava/util/function/Predicate;)Ljava/util/stream/Stream;': (j, self, p) => { let i = 0; while (i < self.items.length && test(p, self.items[i])) i++; return jvm.streamOf(self.items.slice(i)); },
    'forEach(Ljava/util/function/Consumer;)V': (j, self, c) => self.items.forEach((x) => accept(c, x)),
    'forEachOrdered(Ljava/util/function/Consumer;)V': (j, self, c) => self.items.forEach((x) => accept(c, x)),
    'toArray()[Ljava/lang/Object;': (j, self) => toArrayRes(self, null),
    'toArray(Ljava/util/function/IntFunction;)[Ljava/lang/Object;': (j, self, g) => toArrayRes(self, g),
    'toList()Ljava/util/List;': (j, self) => jvm.immutableList(self.items.slice()),
    'reduce(Ljava/lang/Object;Ljava/util/function/BinaryOperator;)Ljava/lang/Object;': (j, self, id, op) => self.items.reduce((a, b) => jvm.call(op, 'apply(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', a, b), id),
    'reduce(Ljava/util/function/BinaryOperator;)Ljava/util/Optional;': (j, self, op) => (self.items.length ? jvm.optional(self.items.reduce((a, b) => jvm.call(op, 'apply(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', a, b))) : jvm.optional(null)),
    'reduce(Ljava/lang/Object;Ljava/util/function/BiFunction;Ljava/util/function/BinaryOperator;)Ljava/lang/Object;': (j, self, id, acc) => self.items.reduce((a, b) => jvm.call(acc, 'apply(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', a, b), id),
    'collect(Ljava/util/stream/Collector;)Ljava/lang/Object;': (j, self, c) => collect(c, self.items),
    'collect(Ljava/util/function/Supplier;Ljava/util/function/BiConsumer;Ljava/util/function/BiConsumer;)Ljava/lang/Object;': (j, self, sup, acc) => { const r = jvm.call(sup, 'get()Ljava/lang/Object;'); for (const x of self.items) jvm.call(acc, 'accept(Ljava/lang/Object;Ljava/lang/Object;)V', r, x); return r; },
    'min(Ljava/util/Comparator;)Ljava/util/Optional;': (j, self, c) => { const f = cmpFn(c); return optionalOf(self.items.reduce((a, b) => (a === undefined || f(b, a) < 0 ? b : a), undefined)); },
    'max(Ljava/util/Comparator;)Ljava/util/Optional;': (j, self, c) => { const f = cmpFn(c); return optionalOf(self.items.reduce((a, b) => (a === undefined || f(b, a) > 0 ? b : a), undefined)); },
    'count()J': (j, self) => BigInt(self.items.length),
    'anyMatch(Ljava/util/function/Predicate;)Z': (j, self, p) => (self.items.some((x) => test(p, x)) ? 1 : 0),
    'allMatch(Ljava/util/function/Predicate;)Z': (j, self, p) => (self.items.every((x) => test(p, x)) ? 1 : 0),
    'noneMatch(Ljava/util/function/Predicate;)Z': (j, self, p) => (self.items.some((x) => test(p, x)) ? 0 : 1),
    'findFirst()Ljava/util/Optional;': (j, self) => optionalOf(self.items.length ? self.items[0] : null),
    'findAny()Ljava/util/Optional;': (j, self) => optionalOf(self.items.length ? self.items[0] : null),
  } });

  // ---- primitive streams -------------------------------------------------------------------------------------
  const prim = (cls, d, iface) => {
    const L = 'L' + iface + ';';
    const box = (v) => jvm.box(d, v);
    const same = (items) => jvm.primStreamOf(items, d);
    const sum = (items) => (d === 'J' ? items.reduce((a, b) => BigInt.asIntN(64, a + b), 0n) : d === 'I' ? items.reduce((a, b) => (a + b) | 0, 0) : items.reduce((a, b) => a + b, 0));
    const ap = d === 'I' ? 'applyAsInt(I)I' : d === 'J' ? 'applyAsLong(J)J' : 'applyAsDouble(D)D';
    const tp = 'test(' + d + ')Z', ac = 'accept(' + d + ')V', ob = 'apply(' + d + ')Ljava/lang/Object;';
    def(iface, { interface: true, interfaces: ['java/util/stream/BaseStream'], methods: {
      ['of([' + d + ')' + L]: S((j, a) => same(Array.from(a.a))),
      ['of(' + d + ')' + L]: S((j, v) => same([v])),
      ['empty()' + L]: S(() => same([])),
      ...(d === 'I' ? {
        'range(II)Ljava/util/stream/IntStream;': S((j, a, b) => { const out = []; for (let i = a; i < b; i++) out.push(i); return same(out); }),
        'rangeClosed(II)Ljava/util/stream/IntStream;': S((j, a, b) => { const out = []; for (let i = a; i <= b; i++) out.push(i); return same(out); }),
        'iterate(ILjava/util/function/IntPredicate;Ljava/util/function/IntUnaryOperator;)Ljava/util/stream/IntStream;': S((j, seed, p, f) => { const out = []; for (let x = seed; jvm.call(p, 'test(I)Z', x); x = jvm.call(f, 'applyAsInt(I)I', x)) out.push(x); return same(out); }),
        'concat(Ljava/util/stream/IntStream;Ljava/util/stream/IntStream;)Ljava/util/stream/IntStream;': S((j, a, b) => same([...a.items, ...b.items])),
      } : {}),
      ...(d === 'J' ? {
        'range(JJ)Ljava/util/stream/LongStream;': S((j, a, b) => { const out = []; for (let i = a; i < b; i++) out.push(i); return same(out); }),
        'rangeClosed(JJ)Ljava/util/stream/LongStream;': S((j, a, b) => { const out = []; for (let i = a; i <= b; i++) out.push(i); return same(out); }),
      } : {}),
    } });
    def(cls, { interfaces: [iface], methods: {
      ...common,
      ['filter(L' + (d === 'I' ? 'java/util/function/IntPredicate' : d === 'J' ? 'java/util/function/LongPredicate' : 'java/util/function/DoublePredicate') + ';)' + L]: (j, self, p) => same(self.items.filter((x) => jvm.call(p, tp, x))),
      ['map(L' + (d === 'I' ? 'java/util/function/IntUnaryOperator' : d === 'J' ? 'java/util/function/LongUnaryOperator' : 'java/util/function/DoubleUnaryOperator') + ';)' + L]: (j, self, f) => same(self.items.map((x) => jvm.call(f, ap, x))),
      ['mapToObj(L' + (d === 'I' ? 'java/util/function/IntFunction' : d === 'J' ? 'java/util/function/LongFunction' : 'java/util/function/DoubleFunction') + ';)Ljava/util/stream/Stream;']: (j, self, f) => jvm.streamOf(self.items.map((x) => jvm.call(f, ob, x))),
      ...(d === 'I' ? {
        'mapToLong(Ljava/util/function/IntToLongFunction;)Ljava/util/stream/LongStream;': (j, self, f) => jvm.primStreamOf(self.items.map((x) => jvm.call(f, 'applyAsLong(I)J', x)), 'J'),
        'mapToDouble(Ljava/util/function/IntToDoubleFunction;)Ljava/util/stream/DoubleStream;': (j, self, f) => jvm.primStreamOf(self.items.map((x) => jvm.call(f, 'applyAsDouble(I)D', x)), 'D'),
        'asLongStream()Ljava/util/stream/LongStream;': (j, self) => jvm.primStreamOf(self.items.map((x) => BigInt(x)), 'J'),
        'asDoubleStream()Ljava/util/stream/DoubleStream;': (j, self) => jvm.primStreamOf(self.items.slice(), 'D'),
        'flatMap(Ljava/util/function/IntFunction;)Ljava/util/stream/IntStream;': (j, self, f) => same(self.items.flatMap((x) => jvm.call(f, 'apply(I)Ljava/lang/Object;', x).items)),
      } : {}),
      ...(d === 'J' ? { 'mapToInt(Ljava/util/function/LongToIntFunction;)Ljava/util/stream/IntStream;': (j, self, f) => jvm.intStreamOf(self.items.map((x) => jvm.call(f, 'applyAsInt(J)I', x))) } : {}),
      ...(d === 'D' ? { 'mapToInt(Ljava/util/function/DoubleToIntFunction;)Ljava/util/stream/IntStream;': (j, self, f) => jvm.intStreamOf(self.items.map((x) => jvm.call(f, 'applyAsInt(D)I', x))) } : {}),
      'boxed()Ljava/util/stream/Stream;': (j, self) => jvm.streamOf(self.items.map(box)),
      ['forEach(L' + (d === 'I' ? 'java/util/function/IntConsumer' : d === 'J' ? 'java/util/function/LongConsumer' : 'java/util/function/DoubleConsumer') + ';)V']: (j, self, c) => self.items.forEach((x) => jvm.call(c, ac, x)),
      ['toArray()[' + d]: (j, self) => { const a = jvm.newArray(d, self.items.length); self.items.forEach((x, i) => { a.a[i] = x; }); return a; },
      ['sum()' + d]: (j, self) => sum(self.items),
      'count()J': (j, self) => BigInt(self.items.length),
      ['max()L' + (d === 'I' ? 'java/util/OptionalInt' : d === 'J' ? 'java/util/OptionalLong' : 'java/util/OptionalDouble') + ';']: (j, self) => jvm.primOptional(d, self.items.length > 0, self.items.reduce((a, b) => (b > a ? b : a), self.items[0])),
      ['min()L' + (d === 'I' ? 'java/util/OptionalInt' : d === 'J' ? 'java/util/OptionalLong' : 'java/util/OptionalDouble') + ';']: (j, self) => jvm.primOptional(d, self.items.length > 0, self.items.reduce((a, b) => (b < a ? b : a), self.items[0])),
      ['findFirst()L' + (d === 'I' ? 'java/util/OptionalInt' : d === 'J' ? 'java/util/OptionalLong' : 'java/util/OptionalDouble') + ';']: (j, self) => jvm.primOptional(d, self.items.length > 0, self.items[0]),
      'average()Ljava/util/OptionalDouble;': (j, self) => jvm.primOptional('D', self.items.length > 0, self.items.reduce((a, b) => a + Number(b), 0) / self.items.length),
      ['sorted()' + L]: (j, self) => same(self.items.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))),
      ['distinct()' + L]: (j, self) => same([...new Set(self.items)]),
      ['limit(J)' + L]: (j, self, n) => same(self.items.slice(0, Number(n))),
      ['skip(J)' + L]: (j, self, n) => same(self.items.slice(Number(n))),
      ['anyMatch(L' + (d === 'I' ? 'java/util/function/IntPredicate' : d === 'J' ? 'java/util/function/LongPredicate' : 'java/util/function/DoublePredicate') + ';)Z']: (j, self, p) => (self.items.some((x) => jvm.call(p, tp, x)) ? 1 : 0),
      ['allMatch(L' + (d === 'I' ? 'java/util/function/IntPredicate' : d === 'J' ? 'java/util/function/LongPredicate' : 'java/util/function/DoublePredicate') + ';)Z']: (j, self, p) => (self.items.every((x) => jvm.call(p, tp, x)) ? 1 : 0),
      ['reduce(' + d + 'L' + (d === 'I' ? 'java/util/function/IntBinaryOperator' : d === 'J' ? 'java/util/function/LongBinaryOperator' : 'java/util/function/DoubleBinaryOperator') + ';)' + d]: (j, self, id, op) => self.items.reduce((a, b) => jvm.call(op, 'applyAs' + (d === 'I' ? 'Int' : d === 'J' ? 'Long' : 'Double') + '(' + d + d + ')' + d, a, b), id),
    } });
  };
  prim('mcjs/IntStream', 'I', 'java/util/stream/IntStream');
  prim('mcjs/LongStream', 'J', 'java/util/stream/LongStream');
  prim('mcjs/DoubleStream', 'D', 'java/util/stream/DoubleStream');
  def('java/util/stream/StreamSupport', { methods: {
    'stream(Ljava/util/Spliterator;Z)Ljava/util/stream/Stream;': S((j, sp) => {
      if (sp.items) return jvm.streamOf(sp.items.slice());
      const out = []; const c = jvm.jsfn('java/util/function/Consumer', (v) => { out.push(v); });
      jvm.call(sp, 'forEachRemaining(Ljava/util/function/Consumer;)V', c);
      return jvm.streamOf(out);
    }),
  } });

  // ---- Collectors --------------------------------------------------------------------------------------------
  // A collector is a JS object { supplier(), accumulate(acc, x), finish(acc) } wrapped in mcjs/Collector;
  // bytecode Collector implementations are driven through their interface methods.
  def('java/util/stream/Collector', { interface: true, methods: {
    'of(Ljava/util/function/Supplier;Ljava/util/function/BiConsumer;Ljava/util/function/BinaryOperator;[Ljava/util/stream/Collector$Characteristics;)Ljava/util/stream/Collector;': S((j, sup, acc) => coll(() => jvm.call(sup, 'get()Ljava/lang/Object;'), (a, x) => { jvm.call(acc, 'accept(Ljava/lang/Object;Ljava/lang/Object;)V', a, x); return a; }, (a) => a)),
    'of(Ljava/util/function/Supplier;Ljava/util/function/BiConsumer;Ljava/util/function/BinaryOperator;Ljava/util/function/Function;[Ljava/util/stream/Collector$Characteristics;)Ljava/util/stream/Collector;': S((j, sup, acc, comb, fin) => coll(() => jvm.call(sup, 'get()Ljava/lang/Object;'), (a, x) => { jvm.call(acc, 'accept(Ljava/lang/Object;Ljava/lang/Object;)V', a, x); return a; }, (a) => fn1(fin, a))),
  } });
  def('mcjs/Collector', { interfaces: ['java/util/stream/Collector'], methods: {
    'supplier()Ljava/util/function/Supplier;': (j, self) => jvm.jsfn('java/util/function/Supplier', () => { const box = jvm.newObject('mcjs/Box'); box.v = self.c.supplier(); return box; }),
    'accumulator()Ljava/util/function/BiConsumer;': (j, self) => jvm.jsfn('java/util/function/BiConsumer', (b, x) => { b.v = self.c.accumulate(b.v, x); }),
    'finisher()Ljava/util/function/Function;': (j, self) => jvm.jsfn('java/util/function/Function', (b) => self.c.finish(b.v)),
    'combiner()Ljava/util/function/BinaryOperator;': () => jvm.jsfn('java/util/function/BinaryOperator', (a) => a),
    'characteristics()Ljava/util/Set;': () => jvm.immutableSet([]),
  } });
  def('mcjs/Box', { methods: {} });
  const coll = (supplier, accumulate, finish) => { const o = jvm.newObject('mcjs/Collector'); o.c = { supplier, accumulate, finish }; return o; };
  const collect = (c, items) => {
    if (c.c) { let a = c.c.supplier(); for (const x of items) a = c.c.accumulate(a, x); return c.c.finish(a); }
    const a = jvm.call(jvm.call(c, 'supplier()Ljava/util/function/Supplier;'), 'get()Ljava/lang/Object;');
    const acc = jvm.call(c, 'accumulator()Ljava/util/function/BiConsumer;');
    for (const x of items) jvm.call(acc, 'accept(Ljava/lang/Object;Ljava/lang/Object;)V', a, x);
    const chars = jvm.toJsArray(jvm.call(c, 'characteristics()Ljava/util/Set;'));
    if (chars.some((e) => e.f && e.f['java/lang/Enum.name'] === 'IDENTITY_FINISH')) return a;
    return fn1(jvm.call(c, 'finisher()Ljava/util/function/Function;'), a);
  };
  jvm.collect = collect;
  const newColl = (cls) => jvm.construct(cls, '()V');
  const add = (c, x) => jvm.call(c, 'add(Ljava/lang/Object;)Z', x);
  const put = (m, k, v) => jvm.call(m, 'put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', k, v);
  const get = (m, k) => jvm.call(m, 'get(Ljava/lang/Object;)Ljava/lang/Object;', k);
  const toMap = (kf, vf, merge, sup) => coll(() => (sup ? jvm.call(sup, 'get()Ljava/lang/Object;') : newColl('java/util/HashMap')), (m, x) => {
    const k = fn1(kf, x), v = fn1(vf, x);
    if (v === null) throw jvm.makeThrown('java/lang/NullPointerException', null);
    const old = get(m, k);
    if (old === null) put(m, k, v);
    else if (!merge) throw jvm.makeThrown('java/lang/IllegalStateException', 'Duplicate key ' + str(k) + ' (attempted merging values ' + str(old) + ' and ' + str(v) + ')');
    else { const n = jvm.call(merge, 'apply(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', old, v); if (n === null) jvm.call(m, 'remove(Ljava/lang/Object;)Ljava/lang/Object;', k); else put(m, k, n); }
    return m;
  }, (m) => m);
  const groupingBy = (kf, sup, down) => coll(() => ({ m: sup ? jvm.call(sup, 'get()Ljava/lang/Object;') : newColl('java/util/HashMap'), accs: new Map() }), (st, x) => {
    const k = fn1(kf, x);
    if (k === null) throw jvm.makeThrown('java/lang/NullPointerException', 'element cannot be mapped to a null key');
    let a = get(st.m, k);
    if (a === null) { a = { v: down.c.supplier() }; put(st.m, k, a = wrapAcc(a)); }
    a.acc.v = down.c.accumulate(a.acc.v, x);
    return st;
  }, (st) => {
    for (const e of jvm.toJsArray(jvm.call(st.m, 'entrySet()Ljava/util/Set;'))) jvm.call(e, 'setValue(Ljava/lang/Object;)Ljava/lang/Object;', down.c.finish(jvm.call(e, 'getValue()Ljava/lang/Object;').acc.v));
    return st.m;
  });
  const wrapAcc = (a) => { const o = jvm.newObject('mcjs/Box'); o.acc = a; return o; };
  const jsColl = (c) => (c.c ? c : coll(() => jvm.call(jvm.call(c, 'supplier()Ljava/util/function/Supplier;'), 'get()Ljava/lang/Object;'), (a, x) => { jvm.call(jvm.call(c, 'accumulator()Ljava/util/function/BiConsumer;'), 'accept(Ljava/lang/Object;Ljava/lang/Object;)V', a, x); return a; }, (a) => fn1(jvm.call(c, 'finisher()Ljava/util/function/Function;'), a)));
  const C = 'Ljava/util/stream/Collector;';
  def('java/util/stream/Collectors', { methods: {
    ['toList()' + C]: S(() => coll(() => newColl('java/util/ArrayList'), (l, x) => { add(l, x); return l; }, (l) => l)),
    ['toUnmodifiableList()' + C]: S(() => coll(() => [], (l, x) => { if (x === null) throw jvm.makeThrown('java/lang/NullPointerException', null); l.push(x); return l; }, (l) => jvm.immutableList(l))),
    ['toSet()' + C]: S(() => coll(() => newColl('java/util/HashSet'), (l, x) => { add(l, x); return l; }, (l) => l)),
    ['toUnmodifiableSet()' + C]: S(() => coll(() => newColl('java/util/HashSet'), (l, x) => { add(l, x); return l; }, (l) => jvm.immutableSet(jvm.toJsArray(l), true))),
    ['toCollection(Ljava/util/function/Supplier;)' + C]: S((j, sup) => coll(() => jvm.call(sup, 'get()Ljava/lang/Object;'), (l, x) => { add(l, x); return l; }, (l) => l)),
    ['toMap(Ljava/util/function/Function;Ljava/util/function/Function;)' + C]: S((j, k, v) => toMap(k, v, null, null)),
    ['toMap(Ljava/util/function/Function;Ljava/util/function/Function;Ljava/util/function/BinaryOperator;)' + C]: S((j, k, v, m) => toMap(k, v, m, null)),
    ['toMap(Ljava/util/function/Function;Ljava/util/function/Function;Ljava/util/function/BinaryOperator;Ljava/util/function/Supplier;)' + C]: S((j, k, v, m, s) => toMap(k, v, m, s)),
    ['toUnmodifiableMap(Ljava/util/function/Function;Ljava/util/function/Function;)' + C]: S((j, k, v) => toMap(k, v, null, null)),
    ['toUnmodifiableMap(Ljava/util/function/Function;Ljava/util/function/Function;Ljava/util/function/BinaryOperator;)' + C]: S((j, k, v, m) => toMap(k, v, m, null)),
    ['groupingBy(Ljava/util/function/Function;)' + C]: S((j, k) => groupingBy(k, null, jsColl(jvm.callStatic('java/util/stream/Collectors', 'toList()' + C)))),
    ['groupingBy(Ljava/util/function/Function;' + C + ')' + C]: S((j, k, d) => groupingBy(k, null, jsColl(d))),
    ['groupingBy(Ljava/util/function/Function;Ljava/util/function/Supplier;' + C + ')' + C]: S((j, k, s, d) => groupingBy(k, s, jsColl(d))),
    ['partitioningBy(Ljava/util/function/Predicate;)' + C]: S((j, p) => coll(() => ({ t: [], f: [] }), (st, x) => { (test(p, x) ? st.t : st.f).push(x); return st; }, (st) => { const m = newColl('java/util/LinkedHashMap'); put(m, jvm.box('Z', 0), jvm.arrayList(st.f)); put(m, jvm.box('Z', 1), jvm.arrayList(st.t)); return m; })),
    ['joining()' + C]: S(() => coll(() => [], (l, x) => { l.push(str(x)); return l; }, (l) => l.join(''))),
    ['joining(Ljava/lang/CharSequence;)' + C]: S((j, d) => coll(() => [], (l, x) => { l.push(str(x)); return l; }, (l) => l.join(str(d)))),
    ['joining(Ljava/lang/CharSequence;Ljava/lang/CharSequence;Ljava/lang/CharSequence;)' + C]: S((j, d, p, s) => coll(() => [], (l, x) => { l.push(str(x)); return l; }, (l) => str(p) + l.join(str(d)) + str(s))),
    ['mapping(Ljava/util/function/Function;' + C + ')' + C]: S((j, f, d) => { const dc = jsColl(d).c; return coll(dc.supplier, (a, x) => dc.accumulate(a, fn1(f, x)), dc.finish); }),
    ['filtering(Ljava/util/function/Predicate;' + C + ')' + C]: S((j, p, d) => { const dc = jsColl(d).c; return coll(dc.supplier, (a, x) => (test(p, x) ? dc.accumulate(a, x) : a), dc.finish); }),
    ['flatMapping(Ljava/util/function/Function;' + C + ')' + C]: S((j, f, d) => { const dc = jsColl(d).c; return coll(dc.supplier, (a, x) => { for (const y of flatItems(fn1(f, x))) a = dc.accumulate(a, y); return a; }, dc.finish); }),
    ['collectingAndThen(' + C + 'Ljava/util/function/Function;)' + C]: S((j, d, f) => { const dc = jsColl(d).c; return coll(dc.supplier, dc.accumulate, (a) => fn1(f, dc.finish(a))); }),
    ['counting()' + C]: S(() => coll(() => 0n, (a) => a + 1n, (a) => jvm.box('J', a))),
    ['summingInt(Ljava/util/function/ToIntFunction;)' + C]: S((j, f) => coll(() => 0, (a, x) => (a + jvm.call(f, 'applyAsInt(Ljava/lang/Object;)I', x)) | 0, (a) => jvm.box('I', a))),
    ['reducing(Ljava/lang/Object;Ljava/util/function/BinaryOperator;)' + C]: S((j, id, op) => coll(() => id, (a, x) => jvm.call(op, 'apply(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;', a, x), (a) => a)),
    ['minBy(Ljava/util/Comparator;)' + C]: S((j, c) => coll(() => undefined, (a, x) => (a === undefined || jvm.call(c, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', x, a) < 0 ? x : a), (a) => jvm.optional(a === undefined ? null : a))),
    ['maxBy(Ljava/util/Comparator;)' + C]: S((j, c) => coll(() => undefined, (a, x) => (a === undefined || jvm.call(c, 'compare(Ljava/lang/Object;Ljava/lang/Object;)I', x, a) > 0 ? x : a), (a) => jvm.optional(a === undefined ? null : a))),
  } });
  def('java/util/stream/Collector$Characteristics', { methods: {} });

  // ---- java.io -----------------------------------------------------------------------------------------------
  def('java/io/Serializable', { interface: true, methods: {} });
  def('java/io/Closeable', { interface: true, interfaces: ['java/lang/AutoCloseable'], methods: {} });
  def('java/io/Flushable', { interface: true, methods: {} });
  def('java/io/OutputStream', { abstract: true, interfaces: ['java/io/Closeable', 'java/io/Flushable'], methods: { '<init>()V': () => undefined, 'close()V': () => undefined, 'flush()V': () => undefined } });
  def('java/io/PrintStream', { super: 'java/io/OutputStream', methods: {
    'println(Ljava/lang/String;)V': (j, self, s) => self.sink(String(s)),
    'println(Ljava/lang/Object;)V': (j, self, s) => self.sink(str(s)),
    'println()V': (j, self) => self.sink(''),
    'print(Ljava/lang/String;)V': (j, self, s) => self.sink(String(s)),
    'printf(Ljava/lang/String;[Ljava/lang/Object;)Ljava/io/PrintStream;': (j, self, f, a) => { self.sink(jvm.format(f, Array.from(a.a))); return self; },
    println: (j, self, v) => self.sink(String(v)),
    print: (j, self, v) => self.sink(String(v)),
  } });
  jvm.printStream = (sink) => { const o = jvm.newObject('java/io/PrintStream'); o.sink = sink; return o; };
  def('java/io/InputStream', { abstract: true, interfaces: ['java/io/Closeable'], methods: {
    '<init>()V': () => undefined, 'close()V': () => undefined,
    'read()I': (j, self) => (self.pos < self.bytes.length ? self.bytes[self.pos++] : -1),
    'read([BII)I': (j, self, b, off, len) => { if (self.pos >= self.bytes.length) return -1; const n = Math.min(len, self.bytes.length - self.pos); for (let i = 0; i < n; i++) b.a[off + i] = (self.bytes[self.pos++] << 24) >> 24; return n; },
    'read([B)I': (j, self, b) => jvm.call(self, 'read([BII)I', b, 0, b.a.length),
    'readAllBytes()[B': (j, self) => { const r = jvm.newArray('B', self.bytes.length - self.pos); for (let i = 0; i < r.a.length; i++) r.a[i] = (self.bytes[self.pos++] << 24) >> 24; return r; },
    'available()I': (j, self) => self.bytes.length - self.pos,
  } });
  def('java/io/ByteArrayInputStream', { super: 'java/io/InputStream', methods: {
    '<init>([B)V': (j, self, b) => { self.bytes = new Uint8Array(b.a.buffer, b.a.byteOffset, b.a.length); self.pos = 0; },
  } });
  jvm.byteStream = (bytes) => { const o = jvm.newObject('java/io/ByteArrayInputStream'); o.bytes = bytes; o.pos = 0; return o; };
  def('java/io/IOException', { super: 'java/lang/Exception', methods: {} });
  def('java/io/UncheckedIOException', { super: 'java/lang/RuntimeException', methods: {} });
  def('java/io/FileNotFoundException', { super: 'java/io/IOException', methods: {} });
  void JObj; void Thrown;
}

module.exports = install;
