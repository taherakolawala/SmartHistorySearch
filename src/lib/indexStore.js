export function createIndexStore({ indexedDB, dbName, dbVersion, storeName }) {
  let dbPromise;

  function openDb() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, dbVersion);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(storeName)) {
          const store = db.createObjectStore(storeName, { keyPath: "url" });
          store.createIndex("lastVisited", "lastVisited");
          store.createIndex("domain", "domain");
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    return dbPromise;
  }

  async function get(url) {
    const db = await openDb();
    return idbRequest(db, "readonly", (store) => store.get(url));
  }

  async function put(record) {
    const db = await openDb();
    return idbTransaction(db, "readwrite", (store) => store.put(record));
  }

  async function getAll() {
    const db = await openDb();
    return idbRequest(db, "readonly", (store) => store.getAll());
  }

  async function clear() {
    const db = await openDb();
    return idbTransaction(db, "readwrite", (store) => store.clear());
  }

  async function deleteMany(urls) {
    const db = await openDb();
    return idbTransaction(db, "readwrite", (store) => {
      urls.forEach((url) => store.delete(url));
    });
  }

  return { openDb, get, put, getAll, clear, deleteMany };

  function idbRequest(db, mode, action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const request = action(tx.objectStore(storeName));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function idbTransaction(db, mode, action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      action(tx.objectStore(storeName));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}
