// What a card looks like: its foil, texture, emblem and rarity. Shared by the hand, the
// card in flight, the held card and the flood across the screen.

import { el, shortDur } from "./ui.js";
import { watchFoil } from "./foil.js";
                                             

// the curated foil structures; legacy stored values alias to the nearest one
const FOILS = ["holo", "gold", "chrome", "aurora", "cracked", "galaxy", "refractor"];
const FOIL_ALIAS                         = { prism: "holo", emerald: "aurora", violet: "holo", sunset: "gold" };
const TEXTURES = ["cosmos", "waves", "rays", "pin", "ichimatsu", "lattice", "dots"];
export const DEFAULT_COLOR = "#6f7457";

function autoFoil(id        )         { // stable per-card foil treatment
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.codePointAt(0) ) | 0;
  return FOILS[Math.abs(h) % FOILS.length];
}

export const emblemOf = (c      ) => c.emblem?.trim() || ([...c.name][0]?.toUpperCase() ?? "★");

export function rarityFor(totalMs        )         { // cards level up with tracked time
  return totalMs >= 36_000_000 ? 3 : totalMs >= 3_600_000 ? 2 : 1;
}
export const starText = (n        ) => "★★★".slice(0, n) + "☆☆☆".slice(n);

/** The art itself: jewel base, foil, texture and emblem, tinted to the card's color. */
export function art(c      , cls = "")              {
  const chosen = c.foil ? FOIL_ALIAS[c.foil] ?? c.foil : null;
  const foil = chosen && FOILS.includes(chosen) ? chosen : autoFoil(c.id);
  const tx = c.texture && TEXTURES.includes(c.texture) ? c.texture : "cosmos";
  const a = el("div", `art foil-${foil} tx-${tx} ${cls}`);
  a.style.setProperty("--cat", c.color || DEFAULT_COLOR);
  const glyph = emblemOf(c);
  const medal = el("div", "medal");
  const g = el("span", "g", glyph);
  g.style.transform = `translateY(${inkShiftY(glyph)}em)`;
  medal.append(g);
  a.append(el("i", "foil"), el("i", "tx"), medal);
  watchFoil(a);
  return a;
}

/** The front of a card. */
export function cardFace(c      , totalMs        )              {
  const face = el("span", "face");
  face.style.setProperty("--cat", c.color || DEFAULT_COLOR);
  const plate = el("span", "plate");
  plate.append(el("i", "ear-room"), el("span", "nm", c.name));
  const foot = el("span", "foot");
  const n = rarityFor(totalMs);
  const stars = el("span", "stars", starText(n));
  stars.title = "stars grow with tracked time: 1 hour, then 10 hours";
  // the total leads: in a tight fan the right side of a card is under its neighbour
  foot.append(el("span", "tot", shortDur(totalMs)), stars, el("span", "cat", c.category ?? ""));
  face.append(plate, art(c), foot, el("i", "glint"));
  return face;
}

// Optical centering for medallion glyphs: the FONT's line box centers fine, but the INK
// sits low inside it (Zen Kaku reserves kana headroom; emoji have their own ideas).
// Measure the actual ink per glyph and counter-shift, in em so it holds at every size.
const inkCache = new Map                ();
function inkShiftY(glyph        )         {
  if (!inkCache.has(glyph)) {
    const px = 40;
    const ctx = document.createElement("canvas").getContext("2d") ;
    ctx.font = `900 ${px}px "Zen Kaku Gothic New", sans-serif`;
    const m = ctx.measureText(glyph);
    const box = ((m.fontBoundingBoxAscent ?? px * 0.8) - (m.fontBoundingBoxDescent ?? px * 0.2)) / 2;
    const ink = ((m.actualBoundingBoxAscent ?? box) - (m.actualBoundingBoxDescent ?? 0)) / 2;
    inkCache.set(glyph, Math.round(((ink - box) / px) * 100) / 100);
  }
  return inkCache.get(glyph) ;
}
/** Metrics measured before the webfont arrives are wrong; forget them once it lands. */
export const forgetInk = () => inkCache.clear();
