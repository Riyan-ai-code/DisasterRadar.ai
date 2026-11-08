/**
 * DisasterRadar.ai - Tactical Offline Evacuation IndexedDB Cache
 * Stores verified high shelters, OSRM road routes, and terrain elevations locally
 * so full navigation functions seamlessly with zero cell coverage or offline airplane mode.
 */

const DB_NAME = 'DisasterRadar_EvacDB';
const DB_VERSION = 1;
const STORE_SHELTERS = 'shelters';
const STORE_ROUTES = 'routes';
const STORE_TILES = 'tiles_meta';

function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      resolve(null);
      return;
    }
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_SHELTERS)) {
        db.createObjectStore(STORE_SHELTERS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_ROUTES)) {
        db.createObjectStore(STORE_ROUTES, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_TILES)) {
        db.createObjectStore(STORE_TILES, { keyPath: 'key' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      console.warn('IndexedDB failed to open:', request.error);
      resolve(null);
    };
  });
}

export async function saveOfflineShelters(locationKey, sheltersList) {
  try {
    const db = await openDB();
    if (!db) return false;
    const tx = db.transaction(STORE_SHELTERS, 'readwrite');
    const store = tx.objectStore(STORE_SHELTERS);
    store.put({
      key: locationKey,
      shelters: sheltersList,
      timestamp: Date.now()
    });
    return true;
  } catch (err) {
    console.warn('Error caching shelters to IndexedDB:', err);
    return false;
  }
}

export async function getOfflineShelters(locationKey) {
  try {
    const db = await openDB();
    if (!db) return null;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_SHELTERS, 'readonly');
      const store = tx.objectStore(STORE_SHELTERS);
      const req = store.get(locationKey);
      req.onsuccess = () => resolve(req.result?.shelters || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function saveOfflineRoute(routeKey, routeData) {
  try {
    const db = await openDB();
    if (!db) return false;
    const tx = db.transaction(STORE_ROUTES, 'readwrite');
    const store = tx.objectStore(STORE_ROUTES);
    store.put({
      key: routeKey,
      data: routeData,
      timestamp: Date.now()
    });
    return true;
  } catch (err) {
    console.warn('Error caching route to IndexedDB:', err);
    return false;
  }
}

export async function getOfflineRoute(routeKey) {
  try {
    const db = await openDB();
    if (!db) return null;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_ROUTES, 'readonly');
      const store = tx.objectStore(STORE_ROUTES);
      const req = store.get(routeKey);
      req.onsuccess = () => resolve(req.result?.data || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

