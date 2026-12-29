export interface StoredSheetRecord {
  sheetName: string;
  csvText?: string;
  rows?: any[][];
  etag: string;
  fetchedAt: number;
}

const DB_NAME = 'pln_monitoring_sheet_cache';
const DB_VERSION = 1;
const STORE_NAME = 'sheets';

let cachedDbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (cachedDbPromise) {
    return cachedDbPromise;
  }

  cachedDbPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'sheetName' });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onclose = () => {
          cachedDbPromise = null;
        };
        db.onversionchange = () => {
          db.close();
          cachedDbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        cachedDbPromise = null;
        resolve(null);
      };
      request.onblocked = () => {
        cachedDbPromise = null;
        resolve(null);
      };
    } catch {
      cachedDbPromise = null;
      resolve(null);
    }
  });

  return cachedDbPromise;
}

export async function getAllStoredSheets(): Promise<StoredSheetRecord[]> {
  const db = await openCacheDb();
  if (!db) return [];

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch {
      cachedDbPromise = null;
      resolve([]);
    }
  });
}

export async function putStoredSheet(record: StoredSheetRecord): Promise<void> {
  if (!record?.sheetName) return;
  await putStoredSheetsBatch([record]);
}

export async function putStoredSheetsBatch(records: StoredSheetRecord[]): Promise<void> {
  const db = await openCacheDb();
  if (!db || !records || records.length === 0) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const record of records) {
        if (!record?.sheetName) continue;
        store.put({
          ...record,
          sheetName: record.sheetName.toUpperCase(),
        });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      cachedDbPromise = null;
      resolve();
    }
  });
}

export async function touchStoredSheetMeta(
  sheetName: string,
  etag: string,
  fetchedAt: number
): Promise<void> {
  const db = await openCacheDb();
  if (!db || !sheetName) return;

  const key = sheetName.toUpperCase();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(key);
      getReq.onsuccess = () => {
        const existing = getReq.result as StoredSheetRecord | undefined;
        if (existing) {
          store.put({
            ...existing,
            etag: etag || existing.etag,
            fetchedAt: fetchedAt || Date.now(),
          });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      cachedDbPromise = null;
      resolve();
    }
  });
}
