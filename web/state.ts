// The one Device, the last view it returned, and the shared "repaint everything" hook.

import { Device } from "../core/device.ts";
import { IdbStore } from "./idb-store.ts";
import { SupabaseStore } from "../core/supabase-store.ts";
import { elapsed } from "../core/timer.ts";
import { countsToday, dayKey } from "../core/stats.ts";
import { pressInTurn } from "./turn.ts";
import type { Storage, SlotView, Session } from "../core/types.ts";

export { inTurn } from "./turn.ts";

// Backend selection: if the user saved Supabase creds (the Setup sheet), sync there;
// otherwise keep data in this browser's IndexedDB. Opt-in — IDB is the default.
async function makeStore(): Promise<Storage> {
  const url = localStorage.getItem("tc_sb_url");
  const key = localStorage.getItem("tc_sb_key");
  if (url && key) {
    try {
      // Browser imports supabase-js from the esm.sh CDN (no bundler in this project).
      const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
      return new SupabaseStore(createClient(url, key, { auth: { persistSession: false } }));
    } catch (e) {
      console.error("Supabase sync failed; falling back to local. ", e);
    }
  }
  return new IdbStore();
}

export const dev = new Device(await makeStore());

/** The last SlotView rendered. Lets the tick and the lock guards avoid storage reads. */
export const live: { view: SlotView | null; deckIsEmpty: boolean; taps: number } = { view: null, deckIsEmpty: true, taps: 0 };

/** Every press on the machine goes through here: it is for the timer on screen. */
export const onScreen = (act: () => Promise<SlotView>) => pressInTurn(live.view?.timer?.id, () => dev.view(), act);

export const isLocked = () => !!live.view?.locked;
/** The lock protects the loaded card's setup; other cards stay editable. */
export const isFrozen = (cardId: string) => isLocked() && live.view?.card?.id === cardId;

export const todayBanked = new Map<string, number>();   // per-card banked ms since local midnight
let bankedDay = "", asked = 0;                           // the day that was worked out for
/** True when midnight has passed since todayBanked was worked out: time to repaint. If that
 *  fails it is true again half a minute later, so a storage hiccup can't leave it stale. */
export function isNewDay(now: number) {
  if (bankedDay === "" || bankedDay === dayKey(now) || Math.abs(now - asked) < 30_000) return false;
  asked = now;
  return true;
}
export const allBanked = new Map<string, number>();     // per-card banked ms, all time

/** Per-card banked totals, recomputed from one sessions list. The screen reads these, so
 *  this must run BEFORE renderDevice — otherwise the first paint shows TODAY 00:00 on a
 *  card with hours on it, and TODAY visibly drops for a moment after Save. */
export function refreshBanked(sessions: Session[], now: number) {
  bankedDay = dayKey(now);
  todayBanked.clear(); allBanked.clear();
  for (const sn of sessions) {
    const ms = elapsed(sn, now);
    allBanked.set(sn.cardId, (allBanked.get(sn.cardId) ?? 0) + ms);
    if (countsToday(sn, now)) {
      todayBanked.set(sn.cardId, (todayBanked.get(sn.cardId) ?? 0) + ms);
    }
  }
}

// app.ts owns the full repaint; modules call it through here instead of importing the entry point.
let paint: () => Promise<void> = async () => {};
export const setRenderAll = (fn: () => Promise<void>) => { paint = fn; };
export const renderAll = () => paint();
