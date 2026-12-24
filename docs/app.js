// Web app entry: starts the machine and paints it. The parts live in their own modules;
// all timing and card rules live in ../core.

import { dev, live, refreshBanked, renderAll, setRenderAll } from "./state.js";
import { forgetInk } from "./card-face.js";
import { renderDevice, showStorageFailure } from "./machine.js";
import { renderHand, restyle } from "./hand.js";
import { wakeAudio } from "./sound.js";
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
document.addEventListener("pointerdown", wakeAudio, { capture: true });

try { await renderAll(); }
catch (e) { console.error("timecards: storage unavailable", e); showStorageFailure(); }

// emblems are centred by measuring their ink, which is wrong until the webfont is here
document.fonts?.ready.then(() => { forgetInk(); restyle(); return renderAll(); }).catch(() => {});
