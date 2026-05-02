export function createFakeIndexedDB() {
  const databases = new Map();

  return {
    open(name) {
      const request = createRequest();

      queueMicrotask(() => {
        let db = databases.get(name);
        const needsUpgrade = !db;
        if (!db) {
          db = createDatabase();
          databases.set(name, db);
        }

        request.result = db;
        if (needsUpgrade) request.onupgradeneeded?.();
        request.onsuccess?.();
      });

      return request;
    }
  };
}

function createDatabase() {
  const stores = new Map();

  return {
    objectStoreNames: {
      contains(name) {
        return stores.has(name);
      }
    },
    createObjectStore(name) {
      const records = new Map();
      stores.set(name, records);
      return {
        createIndex() {}
      };
    },
    transaction(storeName) {
      const records = stores.get(storeName);
      if (!records) throw new Error(`Unknown object store: ${storeName}`);
      const tx = {
        oncomplete: null,
        onerror: null,
        error: null,
        objectStore() {
          return createObjectStore(records, tx);
        }
      };
      return tx;
    }
  };
}

function createObjectStore(records, tx) {
  return {
    get(url) {
      const request = createRequest();
      queueMicrotask(() => {
        request.result = records.get(url);
        request.onsuccess?.();
      });
      return request;
    },
    getAll() {
      const request = createRequest();
      queueMicrotask(() => {
        request.result = [...records.values()];
        request.onsuccess?.();
      });
      return request;
    },
    put(record) {
      records.set(record.url, record);
      queueMicrotask(() => tx.oncomplete?.());
      return createRequest();
    },
    clear() {
      records.clear();
      queueMicrotask(() => tx.oncomplete?.());
      return createRequest();
    },
    delete(url) {
      records.delete(url);
      queueMicrotask(() => tx.oncomplete?.());
      return createRequest();
    }
  };
}

function createRequest() {
  return {
    result: undefined,
    error: null,
    onsuccess: null,
    onerror: null,
    onupgradeneeded: null
  };
}
