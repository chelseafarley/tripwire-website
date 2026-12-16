/**
 * Cast receivers still ship an old Chromium. PDF.js 3.11 legacy calls
 * Array.prototype.at while the worker script is initialising. That method is
 * missing before Chrome 92, and a throw there leaves window.pdfjsWorker unset.
 * Keep this file ES5 so the polyfill itself can parse on those TVs.
 */
(function (global) {
  global.__castScriptErrors = global.__castScriptErrors || [];
  global.addEventListener('error', function (event) {
    var message = event && event.message ? String(event.message) : 'Script error';
    var file = event && event.filename ? String(event.filename).split('/').pop() : '';
    global.__castScriptErrors.push(message + (file ? ' (' + file + ')' : ''));
  });

  function at(index) {
    var length = this.length >>> 0;
    var relative = Math.trunc(Number(index)) || 0;
    if (relative < 0) relative += length;
    if (relative < 0 || relative >= length) return undefined;
    return this[relative];
  }

  function defineAt(proto) {
    if (proto && typeof proto.at !== 'function') {
      Object.defineProperty(proto, 'at', {
        value: at,
        writable: true,
        configurable: true,
      });
    }
  }

  defineAt(Array.prototype);
  defineAt(String.prototype);
  var typed = [
    typeof Int8Array === 'function' ? Int8Array.prototype : null,
    typeof Uint8Array === 'function' ? Uint8Array.prototype : null,
    typeof Uint8ClampedArray === 'function' ? Uint8ClampedArray.prototype : null,
    typeof Int16Array === 'function' ? Int16Array.prototype : null,
    typeof Uint16Array === 'function' ? Uint16Array.prototype : null,
    typeof Int32Array === 'function' ? Int32Array.prototype : null,
    typeof Uint32Array === 'function' ? Uint32Array.prototype : null,
    typeof Float32Array === 'function' ? Float32Array.prototype : null,
    typeof Float64Array === 'function' ? Float64Array.prototype : null,
  ];
  for (var i = 0; i < typed.length; i++) defineAt(typed[i]);

  if (typeof Object.hasOwn !== 'function') {
    Object.hasOwn = function (object, property) {
      return Object.prototype.hasOwnProperty.call(Object(object), property);
    };
  }

  if (typeof String.prototype.replaceAll !== 'function') {
    Object.defineProperty(String.prototype, 'replaceAll', {
      value: function (search, replace) {
        if (search instanceof RegExp) {
          if (!search.global) {
            throw new TypeError('replaceAll must be called with a global RegExp');
          }
          return this.replace(search, replace);
        }
        return this.split(String(search)).join(String(replace));
      },
      writable: true,
      configurable: true,
    });
  }

  function findLast(predicate, thisArg) {
    if (this == null) throw new TypeError('Array.prototype.findLast called on null');
    if (typeof predicate !== 'function') throw new TypeError('predicate must be a function');
    var list = Object(this);
    var length = list.length >>> 0;
    for (var index = length - 1; index >= 0; index--) {
      var value = list[index];
      if (predicate.call(thisArg, value, index, list)) return value;
    }
    return undefined;
  }

  function findLastIndex(predicate, thisArg) {
    if (this == null) throw new TypeError('Array.prototype.findLastIndex called on null');
    if (typeof predicate !== 'function') throw new TypeError('predicate must be a function');
    var list = Object(this);
    var length = list.length >>> 0;
    for (var index = length - 1; index >= 0; index--) {
      if (predicate.call(thisArg, list[index], index, list)) return index;
    }
    return -1;
  }

  if (typeof Array.prototype.findLast !== 'function') {
    Object.defineProperty(Array.prototype, 'findLast', {
      value: findLast,
      writable: true,
      configurable: true,
    });
  }
  if (typeof Array.prototype.findLastIndex !== 'function') {
    Object.defineProperty(Array.prototype, 'findLastIndex', {
      value: findLastIndex,
      writable: true,
      configurable: true,
    });
  }

  if (typeof Array.prototype.toSorted !== 'function') {
    Object.defineProperty(Array.prototype, 'toSorted', {
      value: function (compareFn) {
        return Array.prototype.slice.call(this).sort(compareFn);
      },
      writable: true,
      configurable: true,
    });
  }
  if (typeof Array.prototype.toReversed !== 'function') {
    Object.defineProperty(Array.prototype, 'toReversed', {
      value: function () {
        return Array.prototype.slice.call(this).reverse();
      },
      writable: true,
      configurable: true,
    });
  }

  if (typeof Promise.withResolvers !== 'function') {
    Promise.withResolvers = function () {
      var resolve;
      var reject;
      var promise = new Promise(function (res, rej) {
        resolve = res;
        reject = rej;
      });
      return { promise: promise, resolve: resolve, reject: reject };
    };
  }

  if (typeof global.structuredClone !== 'function') {
    global.structuredClone = function (value) {
      if (value instanceof ArrayBuffer) return value.slice(0);
      if (ArrayBuffer.isView(value)) {
        return new value.constructor(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
      }
      return JSON.parse(JSON.stringify(value));
    };
  }

  global.__castPolyfills = true;
})(typeof globalThis !== 'undefined' ? globalThis : window);
