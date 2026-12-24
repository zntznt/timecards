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
