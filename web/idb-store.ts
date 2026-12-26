// IndexedDB storage adapter — the browser/GitHub Pages backend.
// Implements the SAME Storage interface as SqliteStore, so the core, timer logic,
// big button, and every view are byte-for-byte identical to the CLI. Only persistence differs.
//
// IndexedDB is verbose; we wrap it in a few promise helpers. No dependency.

import type { Storage, Card, Timer, Session, Slot } from "../core/types.ts";

const DB_NAME = "timecards";
const DB_VERSION = 2; // v2 adds the `timers` store (Card → Timers model)

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (!db.objectStoreNames.contains("cards")) db.createObjectStore("cards", { keyPath: "id" });
      if (!db.objectStoreNames.contains("sessions")) {
        const sessions = db.createObjectStore("sessions", { keyPath: "id" });
        sessions.createIndex("byCard", "cardId");
      }
      if (!db.objectStoreNames.contains("slot")) db.createObjectStore("slot");
      // v2: timers store, indexed by card.
      if (!db.objectStoreNames.contains("timers")) {
        const timers = db.createObjectStore("timers", { keyPath: "id" });
        timers.createIndex("byCard", "cardId");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function getAllByIndex<T>(db: IDBDatabase, store: string, index: string, key: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, "readonly").objectStore(store).index(index).getAll(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export class IdbStore implements Storage {
  private dbp = openDb();

  async createCard(c: Card) { await tx(await this.dbp, "cards", "readwrite", s => s.add(c)); }
  async getCard(id: string) { return (await tx<Card | undefined>(await this.dbp, "cards", "readonly", s => s.get(id))) ?? null; }
  async listCards() {
    const all = await tx<Card[]>(await this.dbp, "cards", "readonly", s => s.getAll());
    return all.sort((a, b) => a.createdAt - b.createdAt);
  }
  async updateCard(c: Card) { await tx(await this.dbp, "cards", "readwrite", s => s.put(c)); }
  async deleteCard(id: string) {
    const t = (await this.dbp).transaction(["cards", "timers", "sessions"], "readwrite");
    t.objectStore("cards").delete(id);
    for (const name of ["timers", "sessions"]) {
      const rows = t.objectStore(name), keys = rows.index("byCard").getAllKeys(id);
      keys.onsuccess = () => { for (const k of keys.result) rows.delete(k); };
    }
    await new Promise<void>((resolve, reject) => { t.oncomplete = () => resolve(); t.onabort = () => reject(t.error ?? new Error("the delete was cut off")); });
  }
  async getCardByNfc(uid: string) {
    return (await this.listCards()).find(c => c.nfcUid === uid) ?? null;
  }

  async putTimer(t: Timer) { await tx(await this.dbp, "timers", "readwrite", s => s.put(t)); }
  async replaceRun(id: string, was: Session, next: Session | null) {
    const t = (await this.dbp).transaction("timers", "readwrite"), rows = t.objectStore("timers"), got = rows.get(id);
    got.onsuccess = () => {
      const now: Timer | undefined = got.result;
      if (now && JSON.stringify(now.liveSession) === JSON.stringify(was)) rows.put({ ...now, liveSession: next });
    };
    await new Promise<void>((resolve, reject) => { t.oncomplete = () => resolve(); t.onabort = () => reject(t.error ?? new Error("the write was cut off")); });
  }
  async getTimer(id: string) { return (await tx<Timer | undefined>(await this.dbp, "timers", "readonly", s => s.get(id))) ?? null; }
  async listTimers(cardId: string) {
    const all = await getAllByIndex<Timer>(await this.dbp, "timers", "byCard", cardId);
    return all.sort((a, b) => a.order - b.order);
  }
  async deleteTimer(id: string) { await tx(await this.dbp, "timers", "readwrite", s => s.delete(id)); }

  async putSession(sess: Session) { await tx(await this.dbp, "sessions", "readwrite", s => s.put(sess)); }
  async listSessions(cardId?: string) {
    const db = await this.dbp;
    if (!cardId) {
      const all = await tx<Session[]>(db, "sessions", "readonly", s => s.getAll());
      return all.sort((a, b) => a.startedAt - b.startedAt);
    }
    const byCard = await new Promise<Session[]>((resolve, reject) => {
      const req = db.transaction("sessions", "readonly").objectStore("sessions").index("byCard").getAll(cardId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return byCard.sort((a, b) => a.startedAt - b.startedAt);
  }

  async getSlot(): Promise<Slot> {
    const slot = await tx<Slot | undefined>(await this.dbp, "slot", "readonly", s => s.get("current"));
    return slot ?? { cardId: null, activeTimerId: null };
  }
  async setSlot(slot: Slot) { await tx(await this.dbp, "slot", "readwrite", s => s.put(slot, "current")); }
}
