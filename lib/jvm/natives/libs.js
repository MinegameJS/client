// Library touch points that should not run for real at build time (logging backends, crash reporting).
// Guava, fastutil, JOML, DFU and Gson run from their own bytecode out of the server jar.
'use strict';

function install(jvm) {
  const S = (fn) => { fn.isStatic = true; return fn; };
  const nop = () => undefined, no = () => 0;
  jvm.def('mcjs/NopLogger', { interfaces: ['org/slf4j/Logger'], methods: {
    trace: nop, debug: nop, info: nop, warn: (j, self, msg) => { jvm.log('[warn] ' + (typeof msg === 'string' ? msg : '')); }, error: (j, self, msg) => { jvm.log('[error] ' + (typeof msg === 'string' ? msg : '')); },
    isTraceEnabled: no, isDebugEnabled: no, isInfoEnabled: no, isWarnEnabled: no, isErrorEnabled: no,
    'getName()Ljava/lang/String;': () => 'mcjs',
  } });
  const logger = () => { if (!jvm.nopLogger) jvm.nopLogger = jvm.newObject('mcjs/NopLogger'); return jvm.nopLogger; };
  jvm.def('com/mojang/logging/LogUtils', { methods: {
    'getLogger()Lorg/slf4j/Logger;': S(logger),
    'getClassLogger()Lorg/slf4j/Logger;': S(logger),
  } });
  jvm.def('org/slf4j/LoggerFactory', { methods: {
    'getLogger(Ljava/lang/String;)Lorg/slf4j/Logger;': S(logger),
    'getLogger(Ljava/lang/Class;)Lorg/slf4j/Logger;': S(logger),
  } });
  const log4j = () => { if (!jvm.nopLog4j) jvm.nopLog4j = jvm.newObject('mcjs/NopLog4j'); return jvm.nopLog4j; };
  const L4 = ')Lorg/apache/logging/log4j/Logger;';
  jvm.def('org/apache/logging/log4j/LogManager', { methods: {
    ['getLogger(' + L4]: S(log4j), ['getLogger(Ljava/lang/Class;' + L4]: S(log4j), ['getLogger(Ljava/lang/String;' + L4]: S(log4j),
    ['getLogger(Ljava/lang/Object;' + L4]: S(log4j), ['getFormatterLogger(' + L4]: S(log4j), ['getFormatterLogger(Ljava/lang/Class;' + L4]: S(log4j),
  } });
  jvm.def('mcjs/NopLog4j', { interfaces: ['org/apache/logging/log4j/Logger'], methods: {
    trace: nop, debug: nop, info: nop, warn: nop, error: nop, fatal: nop, log: nop, isDebugEnabled: no, isTraceEnabled: no, isInfoEnabled: no,
  } });
}

module.exports = install;
