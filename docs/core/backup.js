// Reading a backup file. Everything is checked before anything is written: one bad time in
// history would turn every total into NaN, and another app's file must not look restored.
//
// Only what would do harm is refused. Real exports back to the first version all pass, and
// some lack things a new one has: history from before timers has no timerId, for one.

                                                  

                                     
                                   
const isObject = (v         )                               => typeof v === "object" && v !== null && !Array.isArray(v);
const text        = v => typeof v === "string";
const id        = v => typeof v === "string" && v !== "";
// Past the biggest exact whole number, SQLite takes it but can't give it back: every total, and export, fails.
const number        = v => Number.isFinite(v) && Math.abs(v          ) <= Number.MAX_SAFE_INTEGER;
const mode        = v => v === "up" || v === "down";
const maybe = (is       )        => v => v === undefined || v === null || is(v);

const RUN        = { id, cardId: id, timerId: maybe(text), mode: maybe(mode), targetMs: maybe(number),
  startedAt: number, endedAt: maybe(number), pausedMs: number, pausedAt: maybe(number) };
const SHAPES                                                 = {
  cards: { id, name: text, category: maybe(text), color: maybe(text), nfcUid: maybe(text), createdAt: maybe(number),
    lastTimerId: maybe(text), deadline: maybe(number), deadlineKind: maybe(text), emblem: maybe(text), foil: maybe(text), texture: maybe(text) },
  timers: { id, cardId: id, name: text, mode, targetMs: maybe(number), order: maybe(number), alarmStyle: maybe(text),
    liveSession: maybe(v => !wrong(v, RUN)) },
  sessions: { ...RUN, endedAt: number },   // every version has saved one; without it, it counts until now, forever
};

/** What a file may leave out, as it would be if it hadn't. Absent, a time turns sums into NaN. */
const EMPTY_RUN = { timerId: null, mode: "up", targetMs: null, endedAt: null, pausedAt: null };
const EMPTY_CARD = { category: null, color: null, nfcUid: null };
function fill(row        , empty        ) {
  for (const [k, v] of Object.entries(empty)) (row                           )[k] ??= v;
}

/** The first field that isn't what it should be, or null. */
function wrong(v         , shape       )                {
  if (!isObject(v)) return "empty";
  return Object.keys(shape).find(k => !shape[k](v[k])) ?? null;
}

/** The backup in a file's text. Throws a sentence for a person if it isn't one, or is damaged. */
export function readBackup(file        )                  {
  let data         ;
  try { data = JSON.parse(file.replace(/^\uFEFF/, "")); }   // some editors add that mark
  catch { throw new Error("this isn't a timecards backup, or it was cut short"); }
  const no = new Error("this isn't a timecards backup");
  if (!isObject(data)) throw no;
  if (typeof data.version === "number" && data.version > 1) throw new Error("this backup was made by a newer version of timecards");
  if (!maybe(v => v === 1)(data.version)) throw no;

  const kinds = Object.keys(SHAPES)                              ;
  let records = 0, damaged = 0, where = "", field = "";
  for (const kind of kinds) {
    const rows = data[kind] ?? [];
    if (!Array.isArray(rows)) throw no;
    rows.forEach((row, i) => {
      records++;
      const bad = wrong(row, SHAPES[kind]);
      if (bad && !damaged++) { where = `${kind.slice(0, -1)} ${i + 1} of ${rows.length}`; field = bad; }
    });
  }
  // nothing in it fits: something else's file, unless it has everything an export has
  if (records === damaged && !(data.version === 1 && kinds.every(k => Array.isArray(data[k])))) throw no;
  if (damaged === 1) throw new Error(`in this backup, ${where} is damaged (${field})`);
  if (damaged) throw new Error(`in this backup, ${damaged} of ${records} records are damaged; the first is ${where} (${field})`);
  if (!maybe(number)(data.exportedAt)) throw new Error("this backup's date is damaged");
  if (!maybe(v => isObject(v) && maybe(text)(v.cardId) && maybe(text)(v.activeTimerId))(data.slot)) throw new Error("this backup's machine is damaged");

  const backup = data                              ;
  for (const c of backup.cards ?? []) fill(c, EMPTY_CARD);
  for (const t of backup.timers ?? []) if (t.liveSession) fill(t.liveSession, EMPTY_RUN);
  for (const s of backup.sessions ?? []) fill(s, EMPTY_RUN);
  if (backup.slot) fill(backup.slot, { cardId: null, activeTimerId: null });
  return backup;
}
