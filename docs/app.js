// Web app entry: starts the machine and paints it. The parts live in their own modules;
// all timing and card rules live in ../core.

import { dev, inTurn, live, refreshBanked, renderAll, setRenderAll } from "./state.js";
import { art, forgetInk } from "./card-face.js";
import { startFoil } from "./foil.js";
import { resumeTilt } from "./tilt.js";
import { $, el } from "./ui.js";
import { renderDevice, showStorageFailure } from "./machine.js";
import { renderHand, restyle } from "./hand.js";
import { prepareAudio, wakeAudio } from "./sound.js";
import "./motion.js";
import "./paper.js";

/** Full repaint: ONE storage fetch feeds both halves, and the banked totals are filled
 *  before the screen reads them. */
setRenderAll(async () => {
  const data = await dev.statsData();
  live.deckIsEmpty = data.cards.length === 0;
  refreshBanked(data.sessions, data.now);
  await renderDevice();
  renderHand(data.cards);
});

// Any real gesture is a chance to un-suspend the audio hardware (browsers only let us
// resume from one). Capture phase so a handler that stops propagation can't hide it. It also gets the
// audio start-up out of the way before a card is moving.
// (A finger only counts as a gesture once it lifts.)
for (const type of ["pointerdown", "pointerup", "keydown"]) document.addEventListener(type, wakeAudio, { capture: true });

try {
  await renderAll();
  // closing the page in the middle of a change can leave it half done
  if (await inTurn(() => dev.settle(), true).catch(() => false)) await renderAll();
}
catch (e) { console.error("timecards: storage unavailable", e); showStorageFailure(); }

// emblems are centred by measuring their ink, which is wrong until the webfont is here
document.fonts?.ready.then(async () => { forgetInk(); restyle(); await renderAll(); whenIdle(rehearse); }).catch(() => {});

/** The first tap is the worst moment to lay out a glyph or a card's art for the first time.
 *  Do it once, out of sight, while nothing is happening. */
async function rehearse() {
  prepareAudio();
  startFoil(resumeTilt);
  const card = (await dev.listCards())[0];
  if (!card) return;
  const box = el("div", "rehearsal", "❚❚▶↻✎▲▼0123456789:.");
  for (const cls of ["pad-art", "flood"]) { const w = el("div", cls); w.append(art(card)); box.append(w); }
  $("device").append(box);
  void box.offsetWidth;
  box.remove();
}
function whenIdle(fn            ) {
  if (window.requestIdleCallback) requestIdleCallback(fn, { timeout: 3000 }); else setTimeout(fn, 600);   // Safari
}
