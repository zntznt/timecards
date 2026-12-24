// One change at a time. Every change reads, then writes, over several storage calls: two at
// once would both start from the old state, and one of them would vanish. Whatever writes
// goes through here, so each change sees the result of the one before.
//
// Never call inTurn() inside inTurn(): it would wait for itself. Repainting only reads, so
// it doesn't queue.

let queue                   = Promise.resolve();
export function inTurn   (fn                  )             {
  const result = queue.then(fn, fn);
  queue = result;
  return result;
}

/** A press on the machine is about the timer on screen, `seen`. If another one is in by the
 *  time it gets its turn, it does nothing: Save must not save a run nobody was looking at.
 *  Checked every time, as the screen can also be behind for a moment, or in a second tab. */
export function pressInTurn                                            (seen                    , view                  , act                  )             {
  return inTurn(async () => {
    const now = await view();
    return now.timer?.id === seen ? act() : now;
  });
}
