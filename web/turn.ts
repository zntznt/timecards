// One change at a time. Every change reads, then writes, over several storage calls: two at
// once would both start from the old state, and one of them would vanish. Whatever writes
// goes through here, so each change sees the result of the one before.
//
// Never call inTurn() inside inTurn(): it would wait for itself. Repainting only reads, so
// it doesn't queue.
//
// Every tab has a queue of its own but they share the storage, so the browser's lock keeps
// them apart: a restore can take seconds, and a Save in another tab must not land inside it.
// It is let go when a tab closes. Without one (a page not served over https), it is per tab.

let queue: Promise<unknown> = Promise.resolve();
export function inTurn<T>(fn: () => Promise<T>, quietly = false): Promise<T> {
  let isLate = false;
  const timer = quietly ? 0 : setTimeout(() => { isLate = true; if (++late === 1) tell(true); }, LATE_MS);
  const over = () => { clearTimeout(timer); if (isLate && --late === 0) tell(false); isLate = false; };
  const start = async () => { clearTimeout(timer); try { return await fn(); } finally { over(); } };
  const alone = () => (navigator.locks ? acrossTabs(start) : start()).finally(over);
  const result = queue.then(alone, alone);
  queue = result;
  return result;
}

/** Told true once a change has waited a second for its turn, here or in another tab, and false
 *  when all that waited are done, so that what they did is the next thing said. A change is never
 *  dropped for waiting. `quietly` is for one nobody asked for. */
const LATE_MS = 1000;
let late = 0, tell: (waiting: boolean) => void = () => {};
export const onLate = (fn: (waiting: boolean) => void) => { tell = fn; };

/** Wait for the browser's lock, and hold it while `fn` runs. Chromium can put a page away for its
 *  Back button in the middle of a change, lock and all, and one who was waiting already then
 *  waits for good. What makes it drop that page is a second request that is given up, so make
 *  one every second. Left pending it does nothing: keep the signal. */
function acrossTabs<T>(fn: () => Promise<T>): Promise<T> {
  const again = setInterval(() => {
    navigator.locks.request("timecards", { signal: AbortSignal.timeout?.(200) }, () => {}).catch(() => {});
  }, 1000);
  const enough = () => clearInterval(again);
  return navigator.locks.request("timecards", () => { enough(); return fn(); }).finally(enough) as Promise<T>;
}

/** A press on the machine is about the timer on screen, `seen`. If another one is in by the
 *  time it gets its turn, it does nothing: Save must not save a run nobody was looking at.
 *  Checked every time, as the screen can also be behind for a moment, or in a second tab. */
export function pressInTurn<V extends { timer: { id: string } | null }>(seen: string | undefined, view: () => Promise<V>, act: () => Promise<V>): Promise<V> {
  return inTurn(async () => {
    const now = await view();
    return now.timer?.id === seen ? act() : now;
  });
}
