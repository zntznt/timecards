// IndexedDB storage adapter — the browser/GitHub Pages backend.
// Implements the SAME Storage interface as SqliteStore, so the core, timer logic,
// big button, and every view are byte-for-byte identical to the CLI. Only persistence differs.
//
// IndexedDB is verbose; we wrap it in a few promise helpers. No dependency.

                                                                            

const DB_NAME = "timecards";
const DB_VERSION = 2; // v2 adds the `timers` store (Card → Timers model)

function openDb()                       {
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

function getAllByIndex   (db             , store        , index        , key        )               {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, "readonly").objectStore(store).index(index).getAll(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx   (db             , store        , mode                    , fn                                      )             {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export class IdbStore                    {
          dbp = openDb();

  async createCard(c      ) { await tx(await this.dbp, "cards", "readwrite", s => s.add(c)); }
  async getCard(id        ) { return (await tx                  (await this.dbp, "cards", "readonly", s => s.get(id))) ?? null; }
  async listCards() {
    const all = await tx        (await this.dbp, "cards", "readonly", s => s.getAll());
    return all.sort((a, b) => a.createdAt - b.createdAt);
  }
  async updateCard(c      ) { await tx(await this.dbp, "cards", "readwrite", s => s.put(c)); }
  async deleteCard(id        ) {
    const t = (await this.dbp).transaction(["cards", "timers", "sessions"], "readwrite");
    t.objectStore("cards").delete(id);
    for (const name of ["timers", "sessions"]) {
      const rows = t.objectStore(name), keys = rows.index("byCard").getAllKeys(id);
      keys.onsuccess = () => { for (const k of keys.result) rows.delete(k); };
    }
    await new Promise      ((resolve, reject) => { t.oncomplete = () => resolve(); t.onabort = () => reject(t.error ?? new Error("the delete was cut off")); });
  }
  async getCardByNfc(uid        ) {
    return (await this.listCards()).find(c => c.nfcUid === uid) ?? null;
  }

  async putTimer(t       ) { await tx(await this.dbp, "timers", "readwrite", s => s.put(t)); }
  async replaceRun(id        , was         , next                ) {
    const t = (await this.dbp).transaction("timers", "readwrite"), rows = t.objectStore("timers"), got = rows.get(id);
    got.onsuccess = () => {
      const now                    = got.result;
      if (now && JSON.stringify(now.liveSession) === JSON.stringify(was)) rows.put({ ...now, liveSession: next });
    };
    await new Promise      ((resolve, reject) => { t.oncomplete = () => resolve(); t.onabort = () => reject(t.error ?? new Error("the write was cut off")); });
  }
  async getTimer(id        ) { return (await tx                   (await this.dbp, "timers", "readonly", s => s.get(id))) ?? null; }
  async listTimers(cardId        ) {
    const all = await getAllByIndex       (await this.dbp, "timers", "byCard", cardId);
    return all.sort((a, b) => a.order - b.order);
  }
  async deleteTimer(id        ) { await tx(await this.dbp, "timers", "readwrite", s => s.delete(id)); }

  async putSession(sess         ) { await tx(await this.dbp, "sessions", "readwrite", s => s.put(sess)); }
  async listSessions(cardId         ) {
    const db = await this.dbp;
    if (!cardId) {
      const all = await tx           (db, "sessions", "readonly", s => s.getAll());
      return all.sort((a, b) => a.startedAt - b.startedAt);
    }
    const byCard = await new Promise           ((resolve, reject) => {
      const req = db.transaction("sessions", "readonly").objectStore("sessions").index("byCard").getAll(cardId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return byCard.sort((a, b) => a.startedAt - b.startedAt);
  }

  async getSlot()                {
    const slot = await tx                  (await this.dbp, "slot", "readonly", s => s.get("current"));
    return slot ?? { cardId: null, activeTimerId: null };
  }
  async setSlot(slot      ) { await tx(await this.dbp, "slot", "readwrite", s => s.put(slot, "current")); }
}
