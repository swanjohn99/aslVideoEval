// Minimal transaction-faithful IndexedDB test double (no production dependency).
export class FakeIndexedDB {
  constructor() { this.databases = new Map(); this.failNextWrite = false; }
  open(name, version = 1) {
    const request = {};
    queueMicrotask(() => {
      let db = this.databases.get(name);
      const first = !db;
      if (!db) {
        const maps = new Map(), indexes = new Map();
        db = {
          objectStoreNames: { contains: name => maps.has(name) },
          createObjectStore: name => {
            maps.set(name, new Map());indexes.set(name,new Map());
            return {createIndex:(index,path)=>indexes.get(name).set(index,path)};
          },
          transaction: (stores, mode) => transaction(this, maps, indexes, Array.isArray(stores) ? stores : [stores], mode),
          close: () => {},
          version: 0,
        };
        this.databases.set(name, db);
      }
      request.result = db;
      if (version < db.version) { request.onerror?.(new Error('VersionError')); return; }
      if (first || version > db.version) { db.version = version; request.onupgradeneeded?.(); }
      request.onsuccess?.();
    });
    return request;
  }
}
const encodeKey = key => Array.isArray(key) ? 'array:'+JSON.stringify(key) : 'scalar:'+JSON.stringify(key);
function transaction(factory, maps, indexes, names, mode) {
  const state = new Map(names.map(name => [name, new Map(maps.get(name) || [])]));
  const tx = { error: null, pending: 0, aborted: false, complete: false };
  const finish = () => setTimeout(() => {
    if (tx.aborted || tx.complete || tx.pending) return;
    tx.complete = true;
    if (mode === 'readwrite') for (const [name, data] of state) maps.set(name, data);
    tx.oncomplete?.();
  }, 0);
  tx.abort = () => {
    if (tx.aborted || tx.complete) return;
    tx.aborted = true;
    tx.error = new Error('AbortError');
    queueMicrotask(() => tx.onabort?.());
  };
  tx.objectStore = name => {
    const data = state.get(name);
    if (!data) throw new Error('Unknown store: ' + name);
    const operation = func => {
      const req = { result: undefined, error: null };
      if (tx.complete || tx.aborted) throw new Error('TransactionInactiveError');
      tx.pending++;
      queueMicrotask(() => {
        if (tx.aborted) return;
        try {
          req.result = func();
          req.onsuccess?.();
        } catch (error) {
          req.error = error;
          req.onerror?.();
          tx.error = error;
          tx.abort();
        }
        tx.pending--; finish();
      });
      return req;
    };
    return {
      get: key => operation(() => structuredClone(data.get(encodeKey(key)))),
      index: nameOfIndex => {
        const path=indexes.get(name)?.get(nameOfIndex);
        if(!path)throw new Error('Unknown index: '+nameOfIndex);
        return {count:key=>operation(()=>[...data.values()].filter(item=>encodeKey(item[path])===encodeKey(key)).length)};
      },
      getAll: () => operation(() => [...data.values()].map(item => structuredClone(item))),
      add: item => operation(() => {
        if (factory.failNextWrite) { factory.failNextWrite = false; throw new Error('QuotaExceededError'); }
        if (data.has(encodeKey(item.key))) throw new Error('ConstraintError');
        data.set(encodeKey(item.key), structuredClone(item)); return item.key;
      }),
      put: item => operation(() => {
        if (factory.failNextWrite) { factory.failNextWrite = false; throw new Error('QuotaExceededError'); }
        data.set(encodeKey(item.key), structuredClone(item)); return item.key;
      }),
      delete: key => operation(() => data.delete(encodeKey(key))),
    };
  };
  finish();
  return tx;
}
