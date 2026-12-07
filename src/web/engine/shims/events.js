'use strict';
// Node's EventEmitter, as far as the bundled code uses it: listeners run synchronously in the order they were added, a listener added
// during an emit doesn't run in that emit, and an 'error' with no listener throws, as in Node.
function needFunction(listener) {
  if (typeof listener !== 'function') throw new TypeError('The "listener" argument must be of type function');
}
class EventEmitter {
  constructor() { this._events = new Map(); }
  _list(name) { if (!this._events) this._events = new Map(); return this._events.get(name) || []; }
  on(name, listener) {
    needFunction(listener);
    this._events = this._events || new Map();
    this._events.set(name, [...this._list(name), listener]);
    return this;
  }
  addListener(name, listener) { return this.on(name, listener); }
  once(name, listener) {
    needFunction(listener);
    const wrapped = (...args) => { this.removeListener(name, wrapped); return listener.apply(this, args); };
    wrapped.listener = listener; // removeListener(name, listener) finds it through this, as Node's once() allows.
    return this.on(name, wrapped);
  }
  // The most recently added match goes, as in Node.
  removeListener(name, listener) {
    const list = this._list(name);
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i] !== listener && list[i].listener !== listener) continue;
      const next = [...list.slice(0, i), ...list.slice(i + 1)];
      if (next.length) this._events.set(name, next);
      else this._events.delete(name);
      break;
    }
    return this;
  }
  off(name, listener) { return this.removeListener(name, listener); }
  removeAllListeners(name) {
    if (!this._events) return this;
    if (name === undefined) this._events.clear(); else this._events.delete(name);
    return this;
  }
  emit(name, ...args) {
    const list = this._list(name);
    if (!list.length && name === 'error') throw args[0] instanceof Error ? args[0] : new Error(`Unhandled error. (${String(args[0])})`);
    for (const listener of list) listener.apply(this, args);
    return list.length > 0;
  }
  listenerCount(name) { return this._list(name).length; }
  listeners(name) { return this._list(name).map((l) => l.listener || l); }
  eventNames() { return this._events ? [...this._events.keys()] : []; }
  setMaxListeners() { return this; }
}
module.exports = EventEmitter;
module.exports.EventEmitter = EventEmitter;
module.exports.default = EventEmitter;
