"use client";

/**
 * Minimal promise wrapper over IndexedDB (no dependency). Two stores:
 *  - kv:     last-known data per key (workspace snapshots, event list, me)
 *  - outbox: operations waiting to be synchronised, keyed by opId
 * IndexedDB survives reloads, closing the tab and losing connectivity.
 */

const DB_NAME = "resonance-coordinator";
const DB_VERSION = 1;
let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "opId" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

export const kv = {
  get: <T>(key: string) => run<T | undefined>("kv", "readonly", (s) => s.get(key) as IDBRequest<T | undefined>).catch(() => undefined),
  set: (key: string, value: unknown) => run("kv", "readwrite", (s) => s.put(value, key)).then(() => undefined).catch(() => undefined),
};

export interface OutboxEntry {
  opId: string;
  seq: number;
  op: Record<string, unknown> & { opId: string; eventId: string; kind: string; occurredAt: string };
}

export const outbox = {
  put: (e: OutboxEntry) => run("outbox", "readwrite", (s) => s.put(e)).then(() => undefined),
  all: async () => ((await run<OutboxEntry[]>("outbox", "readonly", (s) => s.getAll() as IDBRequest<OutboxEntry[]>)) ?? []).sort((a, b) => a.seq - b.seq),
  remove: (ids: string[]) =>
    open().then(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction("outbox", "readwrite");
          for (const id of ids) tx.objectStore("outbox").delete(id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        }),
    ),
};
