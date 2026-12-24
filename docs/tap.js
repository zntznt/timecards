// The tap. Every source — a dragged card, a click, the keyboard — comes through here, so
// a tap always does the same thing and always looks the same.

import { dev, live, renderAll } from "./state.js";
import { $, replay, reducedMotion } from "./ui.js";
import { sndReader } from "./sound.js";
import { art } from "./card-face.js";
import { renderDevice, scoldLock } from "./machine.js";
import { markLive } from "./hand.js";
                                             

                                                                      

// Taps read, then write, the slot; two at once would both see the old state and one would
// vanish. Queue them so each sees the result of the one before.
let queue                   = Promise.resolve();

export function performTap(cardId        , source           )                                {
  const run = async ()                                => {
    let v;
    const before = live.view?.card?.id ?? null;
    live.taps++;
    try { v = await dev.tap(cardId); }
    catch (e) { console.error("tap failed", e); await renderAll(); return "refused"; }  // the card is gone
    finally { live.taps++; }
    if (v.card?.id !== cardId) { scoldLock(); return "refused"; }
    if (source === "drag") navigator.vibrate?.(18);
    sndReader();
    await renderDevice(v);
    markLive();
    contactEvent(v.card, before === cardId);
    await renderAll();         // a repeat banks a round, so the card's total may have moved
    return "tapped";
  };
  const result = queue.then(run, run);
  queue = result;
  return result;
}

const elFlood = $("flood");
let floodTimer = 0;

/** Contact: the machine jolts, the pad rings, and the card's art floods the screen. */
function contactEvent(card      , sameCard         ) {
  replay($("pad"), "struck");
  if (reducedMotion()) return;
  replay($("device"), "jolt");
  clearTimeout(floodTimer);
  elFlood.replaceChildren(art(card));
  elFlood.classList.toggle("brief", sameCard);   // a pause or resume only glances across
  replay(elFlood, "go");
  floodTimer = window.setTimeout(() => { elFlood.classList.remove("go"); elFlood.replaceChildren(); }, 1000);
}
