/**
 * IndexedDB storage for full-resolution multi-floor project snapshots and crash-safe autosave.
 * Removes the 3,000-wall / 5 MB localStorage ceiling while degrading gracefully in
 * headless Node tests or restricted private-browsing contexts.
 */

const DB_NAME = 'bay_scallop_projects_v1';
const DB_VERSION = 1;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_AUTOSAVE = 'autosave';
const MAX_SNAPSHOTS = 12;

let dbPromise = null;

function isIndexedDBAvailable() {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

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

/**
 * Saves a full multi-floor snapshot keyed by recent item ID.
 * Automatically prunes oldest records beyond MAX_SNAPSHOTS.
 */
export async function saveProjectSnapshot(id, payload) {
  if (!id || !payload) return false;
  const db = await openDB();
  if (!db) return false;

  await runTx(db, STORE_SNAPSHOTS, 'readwrite', (store) =>
    store.put({
      id,
      updatedAt: Date.now(),
      ...payload,
    })
  );

  // Prune old snapshots beyond MAX_SNAPSHOTS
  const all = await runTx(db, STORE_SNAPSHOTS, 'readonly', (store) => store.getAll());
  if (Array.isArray(all) && all.length > MAX_SNAPSHOTS) {
    all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const toDelete = all.slice(MAX_SNAPSHOTS);
    await runTx(db, STORE_SNAPSHOTS, 'readwrite', (store) => {
      for (const item of toDelete) store.delete(item.id);
    });
  }

  return true;
}

/**
 * Loads a previously saved full multi-floor snapshot by ID.
 */
export async function loadProjectSnapshot(id) {
  if (!id) return null;
  const db = await openDB();
  if (!db) return null;
  return runTx(db, STORE_SNAPSHOTS, 'readonly', (store) => store.get(id));
}

/**
 * Clears all stored project snapshots.
 */
export async function clearProjectSnapshots() {
  const db = await openDB();
  if (!db) return false;
  await runTx(db, STORE_SNAPSHOTS, 'readwrite', (store) => store.clear());
  return true;
}

/**
 * Persists the current live workspace as the active autosave draft.
 */
export async function saveAutosaveDraft(draft) {
  if (!draft) return false;
  const db = await openDB();
  if (!db) return false;
  await runTx(db, STORE_AUTOSAVE, 'readwrite', (store) =>
    store.put({
      key: 'active',
      savedAt: new Date().toISOString(),
      ...draft,
    })
  );
  return true;
}

/**
 * Loads the latest autosaved workspace draft, if any.
 */
export async function loadAutosaveDraft() {
  const db = await openDB();
  if (!db) return null;
  return runTx(db, STORE_AUTOSAVE, 'readonly', (store) => store.get('active'));
}

/**
 * Clears the autosaved workspace draft.
 */
export async function clearAutosaveDraft() {
  const db = await openDB();
  if (!db) return false;
  await runTx(db, STORE_AUTOSAVE, 'readwrite', (store) => store.delete('active'));
  return true;
}
