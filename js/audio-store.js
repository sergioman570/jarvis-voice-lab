/**
 * Recording blobs, held in IndexedDB so a reload does not lose the audio Sam
 * just took. If IndexedDB is unavailable or full, the blob is kept in memory
 * for this session only and every record that depends on it says so — an
 * attempt must never claim to be replayable when it is not.
 */

const DB_NAME = 'jvl-audio';
const DB_VERSION = 1;
const STORE = 'clips';

/** Fallback for sessions where IndexedDB will not open. */
const memory = new Map();

let dbPromise = null;
let unavailable = false;

function openDb() {
  if (unavailable) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      unavailable = true;
      resolve(null);
      return;
    }
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      unavailable = true;
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      unavailable = true;
      resolve(null);
    };
    req.onblocked = () => {
      unavailable = true;
      resolve(null);
    };
  });
  return dbPromise;
}

function tx(db, mode) {
  return db.transaction(STORE, mode).objectStore(STORE);
}

/**
 * Store a blob under `id`.
 * @returns {Promise<{persisted: boolean, reason?: string}>}
 */
export async function putClip(id, blob) {
  if (!blob || !id) return { persisted: false, reason: 'invalid' };
  const db = await openDb();
  if (!db) {
    memory.set(id, blob);
    return { persisted: false, reason: 'indexeddb-unavailable' };
  }
  return new Promise((resolve) => {
    let request;
    try {
      request = tx(db, 'readwrite').put(blob, id);
    } catch (err) {
      memory.set(id, blob);
      resolve({ persisted: false, reason: 'indexeddb-closed' });
      return;
    }
    request.onsuccess = () => resolve({ persisted: true });
    request.onerror = () => {
      // Quota is the common case: keep it playable for this session instead.
      memory.set(id, blob);
      resolve({ persisted: false, reason: 'quota-exceeded' });
    };
  });
}

/** @returns {Promise<Blob|null>} */
export async function getClip(id) {
  if (memory.has(id)) return memory.get(id);
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    let request;
    try {
      request = tx(db, 'readonly').get(id);
    } catch {
      resolve(null);
      return;
    }
    request.onsuccess = () => resolve(request.result instanceof Blob ? request.result : null);
    request.onerror = () => resolve(null);
  });
}

export async function deleteClip(id) {
  memory.delete(id);
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    let request;
    try {
      request = tx(db, 'readwrite').delete(id);
    } catch {
      resolve();
      return;
    }
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
  });
}

export async function clearClips() {
  memory.clear();
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    let request;
    try {
      request = tx(db, 'readwrite').clear();
    } catch {
      resolve();
      return;
    }
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
  });
}

/** Session-only clip ids, so the UI can label them honestly. */
export function isSessionOnly(id) {
  return memory.has(id);
}

export async function estimateUsage() {
  if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.estimate) return null;
  try {
    const { usage, quota } = await navigator.storage.estimate();
    return { usage, quota };
  } catch {
    return null;
  }
}
