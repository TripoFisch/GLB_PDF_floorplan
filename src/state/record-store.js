/**
 * Dumb RecordStore Persistence Driver for Bay Scallop.
 *
 * Performs ZERO data-format translation — stores canonical TuskFish / `glb-floorplan`
 * JSON records verbatim:
 *   - Web / PWA default: IndexedDB (`bay_scallop_projects_v1`, preserving existing local snapshots/autosave)
 *   - Licensed TuskFish Electron: host injects its `tuskfish.db` SQLite driver via
 *     `setStorageDriver(driver)` or `window.__TUSKFISH_STORAGE_DRIVER__`
 */

const DB_NAME = 'bay_scallop_projects_v1';
const DB_VERSION = 1;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_AUTOSAVE = 'autosave';

function isIndexedDBAvailable() {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

export function createIndexedDbRecordStore() {
  let dbPromise = null;

  function openDB() {
    if (!isIndexedDBAvailable()) return Promise.resolve(null);
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
            db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_AUTOSAVE)) {
            db.createObjectStore(STORE_AUTOSAVE, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });

    return dbPromise;
  }

  function runTx(db, storeName, mode, operation) {
    if (!db) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = operation(store);
        if (req && typeof req === 'object' && 'onsuccess' in req) {
          req.onsuccess = () => resolve(req.result ?? null);
          req.onerror = () => resolve(null);
        } else {
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(null);
        }
      } catch {
        resolve(null);
      }
    });
  }

  const storeForCollection = (collection) =>
    collection === 'floor_plans' || collection === 'snapshots' ? STORE_SNAPSHOTS : STORE_SNAPSHOTS;

  return {
    kind: 'indexeddb',

    async list(collection) {
      const db = await openDB();
      if (!db) return [];
      const rows = await runTx(db, storeForCollection(collection), 'readonly', (store) => store.getAll());
      return Array.isArray(rows) ? rows : [];
    },

    async get(collection, id) {
      const db = await openDB();
      if (!db) return null;
      return runTx(db, storeForCollection(collection), 'readonly', (store) => store.get(id));
    },

    async put(collection, record) {
      const db = await openDB();
      if (!db) return null;
      await runTx(db, storeForCollection(collection), 'readwrite', (store) => store.put(record));
      return record;
    },

    async delete(collection, id) {
      const db = await openDB();
      if (!db) return false;
      await runTx(db, storeForCollection(collection), 'readwrite', (store) => store.delete(id));
      return true;
    },

    async clear(collection) {
      const db = await openDB();
      if (!db) return false;
      await runTx(db, storeForCollection(collection), 'readwrite', (store) => store.clear());
      return true;
    },

    async getKv(key, defaultValue = null) {
      const db = await openDB();
      if (!db) return defaultValue;
      const row = await runTx(db, STORE_AUTOSAVE, 'readonly', (store) => store.get(String(key)));
      return row ?? defaultValue;
    },

    async setKv(key, value) {
      const db = await openDB();
      if (!db) return false;
      const record = value && typeof value === 'object' && !Array.isArray(value)
        ? { key: String(key), ...value }
        : { key: String(key), value };
      await runTx(db, STORE_AUTOSAVE, 'readwrite', (store) => store.put(record));
      return true;
    },

    async deleteKv(key) {
      const db = await openDB();
      if (!db) return false;
      await runTx(db, STORE_AUTOSAVE, 'readwrite', (store) => store.delete(String(key)));
      return true;
    },
  };
}

export function createMemoryRecordStore(initialTables = {}, initialKv = {}) {
  const tables = new Map();
  for (const [name, rows] of Object.entries(initialTables)) {
    tables.set(name, new Map((rows || []).map((r) => [r.id, { ...r }])));
  }
  const kv = new Map(Object.entries(initialKv || {}));

  const ensure = (name) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  };

  return {
    kind: 'memory',
    async list(collection) {
      return [...ensure(collection).values()].map((r) => ({ ...r }));
    },
    async get(collection, id) {
      const row = ensure(collection).get(id);
      return row ? { ...row } : null;
    },
    async put(collection, record) {
      ensure(collection).set(record.id, { ...record });
      return { ...record };
    },
    async delete(collection, id) {
      ensure(collection).delete(id);
      return true;
    },
    async clear(collection) {
      ensure(collection).clear();
      return true;
    },
    async getKv(key, defaultValue = null) {
      return kv.has(String(key)) ? kv.get(String(key)) : defaultValue;
    },
    async setKv(key, value) {
      kv.set(String(key), value);
      return true;
    },
    async deleteKv(key) {
      kv.delete(String(key));
      return true;
    },
  };
}

let defaultDriver = null;
let activeDriver = null;

function validateDriver(driver) {
  for (const fn of ['list', 'get', 'put', 'delete', 'getKv', 'setKv', 'deleteKv']) {
    if (!driver || typeof driver[fn] !== 'function') {
      throw new Error(`Invalid Bay Scallop RecordStore driver: missing "${fn}()" method.`);
    }
  }
}

export function getStorageDriver() {
  if (activeDriver) return activeDriver;
  if (typeof window !== 'undefined' && window.__TUSKFISH_STORAGE_DRIVER__) {
    validateDriver(window.__TUSKFISH_STORAGE_DRIVER__);
    activeDriver = window.__TUSKFISH_STORAGE_DRIVER__;
    return activeDriver;
  }
  if (!defaultDriver) {
    defaultDriver = createIndexedDbRecordStore();
  }
  return defaultDriver;
}

export function setStorageDriver(driver) {
  if (driver === null) {
    activeDriver = null;
    return getStorageDriver();
  }
  validateDriver(driver);
  activeDriver = driver;
  return activeDriver;
}

export function resetStorageDriver() {
  activeDriver = null;
}
