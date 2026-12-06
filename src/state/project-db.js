/**
 * Canonical Local Persistence for Bay Scallop multi-floor project snapshots and autosave.
 *
 * Delegates all persistence through the dumb `RecordStore` driver (`src/state/record-store.js`)
 * using TuskFish's universal record envelope (`version: 1`, `id`, `createdAt`, `updatedAt`)
 * in the canonical `floor_plans` collection:
 *   - Web / PWA: IndexedDB (`bay_scallop_projects_v1`, zero migration disruption)
 *   - TuskFish Electron: injected `tuskfish.db` SQLite driver (zero format translation)
 */

import {
  getStorageDriver,
  setStorageDriver,
  resetStorageDriver,
  createIndexedDbRecordStore,
  createMemoryRecordStore,
} from './record-store.js';

export {
  getStorageDriver,
  setStorageDriver,
  resetStorageDriver,
  createIndexedDbRecordStore,
  createMemoryRecordStore,
};

export const FLOOR_PLANS_COLLECTION = 'floor_plans';
const AUTOSAVE_KEY = 'active';
const MAX_SNAPSHOTS = 12;

function toSortTimestamp(item) {
  if (typeof item?.updatedAtMs === 'number') return item.updatedAtMs;
  if (typeof item?.updatedAt === 'number') return item.updatedAt;
  if (typeof item?.updatedAt === 'string') {
    const parsed = Date.parse(item.updatedAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/**
 * Saves a full multi-floor snapshot keyed by recent item ID in the canonical `floor_plans` collection.
 * Automatically prunes oldest records beyond MAX_SNAPSHOTS.
 */
export async function saveProjectSnapshot(id, payload) {
  if (!id || !payload) return false;
  const driver = getStorageDriver();
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  const existing = await driver.get(FLOOR_PLANS_COLLECTION, id);
  const record = {
    version: 1,
    ...payload,
    id,
    createdAt: existing?.createdAt || payload.createdAt || nowIso,
    updatedAt: nowIso,
    updatedAtMs: nowMs,
  };

  const saved = await driver.put(FLOOR_PLANS_COLLECTION, record);
  if (!saved) return false;

  const all = await driver.list(FLOOR_PLANS_COLLECTION);
  if (Array.isArray(all) && all.length > MAX_SNAPSHOTS) {
    all.sort((a, b) => toSortTimestamp(b) - toSortTimestamp(a));
    const toDelete = all.slice(MAX_SNAPSHOTS);
    for (const item of toDelete) {
      await driver.delete(FLOOR_PLANS_COLLECTION, item.id);
    }
  }

  return true;
}

/**
 * Lists all saved floor plan snapshots in canonical TuskFish `floor_plans` collection.
 */
export async function listProjectSnapshots() {
  const all = await getStorageDriver().list(FLOOR_PLANS_COLLECTION);
  return Array.isArray(all) ? all.sort((a, b) => toSortTimestamp(b) - toSortTimestamp(a)) : [];
}

/**
 * Loads a previously saved full multi-floor snapshot by ID.
 */
export async function loadProjectSnapshot(id) {
  if (!id) return null;
  return getStorageDriver().get(FLOOR_PLANS_COLLECTION, id);
}

/**
 * Clears all stored project snapshots.
 */
export async function clearProjectSnapshots() {
  const driver = getStorageDriver();
  if (typeof driver.clear === 'function') {
    return driver.clear(FLOOR_PLANS_COLLECTION);
  }
  const all = await driver.list(FLOOR_PLANS_COLLECTION);
  for (const item of all) {
    await driver.delete(FLOOR_PLANS_COLLECTION, item.id);
  }
  return true;
}

/**
 * Persists the current live workspace as the active autosave draft.
 */
export async function saveAutosaveDraft(draft) {
  if (!draft) return false;
  const nowIso = new Date().toISOString();
  return getStorageDriver().setKv(AUTOSAVE_KEY, {
    version: 1,
    key: AUTOSAVE_KEY,
    savedAt: nowIso,
    updatedAt: nowIso,
    ...draft,
  });
}

/**
 * Loads the latest autosaved workspace draft, if any.
 */
export async function loadAutosaveDraft() {
  return getStorageDriver().getKv(AUTOSAVE_KEY, null);
}

/**
 * Clears the autosaved workspace draft.
 */
export async function clearAutosaveDraft() {
  return getStorageDriver().deleteKv(AUTOSAVE_KEY);
}
