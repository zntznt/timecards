// Pure motion maths: springs, the pad's contact gate, and its magnetic pull.
// No DOM, so it is testable with `node web/physics.test.ts`.

                                              

const STEP = 1 / 240;      // fixed substep keeps stiff springs stable at any frame rate
const MAX_DT = 1 / 15;     // a background tab can hand us seconds; never integrate them

export function springStep(s        , target        , stiffness        , damping        , dt        )         {
  let { x, v } = s;
  for (let left = Math.min(Math.max(dt, 0), MAX_DT); left > 0; left -= STEP) {
    const h = Math.min(left, STEP);
    v += (-stiffness * (x - target) - damping * v) * h;
    x += v * h;
  }
  return { x, v };
}

/** One tap per touch: taps on contact, then only re-arms once the card has left. */
export function padContact(armed         , touching         )                                   {
  return { armed: !touching, tap: armed && touching };
}

/** How strongly the pad draws a card in: 0 at and beyond the radius, `strength` at its heart. */
export function pull(distance        , radius        , strength        )         {
  if (distance >= radius) return 0;
  return strength * (1 - distance / radius) ** 2;
}

                                      
                                                      // centre and half-size

/** How far out the pad notices a card. */
export const padReach = (pad     ) => Math.max(pad.w, pad.h) * 2.3;

/** Where the pad draws a card to while the hand holds it here. */
export function drawn(hand       , pad     )        {
  const p = pull(Math.hypot(hand.x - pad.x, hand.y - pad.y), padReach(pad), 0.6);
  return { x: hand.x + (pad.x - hand.x) * p, y: hand.y + (pad.y - hand.y) * p };
}

/** Is the card on the pad? Leaving takes more than arriving, and after a tap the HAND has
 *  to leave too, far enough that the pad would not simply draw the card back in. Without
 *  that, a card held still at the edge is released, re-armed and pulled in again, forever. */
export function touching(armed         , card       , hand              , pad     )          {
  const slack = armed ? 0.95 : 1.25;
  const over = (p       ) => Math.abs(p.x - pad.x) < pad.w * slack && Math.abs(p.y - pad.y) < pad.h * slack;
  return over(card) || (!armed && !!hand && over(drawn(hand, pad)));
}

/** How far a sheet is pulled before it tears, in px. Higher resists more. */
export const TEAR_AT = 90;
/** The pull that tears when the hand has `room` px left below it: a long receipt can end at the
 *  bottom of the screen. Never under 20, so a press that slips (14) is still a press. */
export const tearAt = (room        ) => Math.max(20, Math.min(TEAR_AT, room - 8));
/** Paper held at the mouth with its loose end pulled by dx, dy: a slight stretch, a lean
 *  towards the hand (degrees, turning about the mouth), and whether it has torn. `at` is
 *  shorter when there is little room left to pull. Pushing it up does nothing. */
export function tear(dx        , dy        , at = TEAR_AT)                                                   {
  if (-dy > Math.abs(dx)) return { torn: false, stretch: 0, lean: 0 };
  const far = Math.hypot(dx, dy);
  return { torn: far >= at, stretch: 0.05 * Math.min(1, far / at), lean: Math.max(-12, Math.min(12, -dx * 0.08)) };
}
