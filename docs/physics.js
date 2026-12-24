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
