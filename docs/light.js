// Where the light falls on a card's foil. Pure maths, tested by `node web/light.test.ts`.
//
// One lamp hangs above the top left of the page, the way the machine is shaded. A card in
// the air really moves and tilts under it. A resting card is lit by the pointer or, on a
// phone, by how the phone is held.

/** Tilt in radians, as CSS rotateX and rotateY; the lamp, in card widths from its centre. */
                                                                       

export const REST        = { tx: 0, ty: 0, lx: -1.4, ly: -1.5 };

const clamp = (n        , m        ) => Number.isFinite(n) ? Math.max(-m, Math.min(m, n)) : 0;
const rad = (deg        , most = 40) => clamp(deg, most) * Math.PI / 180;

export function flightLight(tiltX        , tiltY        , x        , y        , w        , h        , vw        , vh        )        {
  return { tx: rad(tiltX), ty: rad(tiltY), lx: clamp((vw * 0.3 - x) / w, 4), ly: clamp((vh * -0.15 - y) / h, 4) };
}

/** 0 to 1 across the card. The foil leans toward the pointer. */
export function pointerLight(gx        , gy        )        {
  return { ...REST, tx: clamp(0.3 - gy, 1) * 0.55, ty: clamp(gx - 0.35, 1) * 0.55 };
}

const REACH = 35;   // degrees
                                                   
const turn = (a        , b        ) => ((a - b + 540) % 360 + 360) % 360 - 180;   // shortest way round

export function phoneLight(beta               , gamma               , zero      , angle        )        {
  if (!Number.isFinite(beta) || !Number.isFinite(gamma)) return REST;
  const b = turn(beta , zero.beta), g = turn(gamma , zero.gamma);
  // The sensors stay with the phone while the screen turns. `up`: the screen's top edge
  // comes toward you. `side`: its right edge goes away.
  const [up, side] = angle === 90 ? [-g, b] : angle === 180 ? [-b, -g] : angle === 270 ? [g, -b] : [b, g];
  return { ...REST, tx: 0 - rad(up, REACH), ty: rad(side, REACH) };
}

/** Neutral is where the phone was, until you lean past the light's reach. Then it comes
 *  along, so lying down doesn't leave the light stuck at one end. */
export function leash(beta        , gamma        , zero      )       {
  return { beta: beta - clamp(turn(beta, zero.beta), REACH), gamma: gamma - clamp(turn(gamma, zero.gamma), REACH) };
}

const LAST = 3, ENOUGH = 24, SLOW_MS = 24;
/** 0 draws at full sharpness. Each step down is taken only when most recent frames ran long. */
export function nextQuality(q        , recentMs          )         {
  if (recentMs.length < ENOUGH) return q;
  const slow = recentMs.filter(ms => ms > SLOW_MS).length;
  return slow > recentMs.length * 0.6 ? Math.min(LAST, q + 1) : q;
}
