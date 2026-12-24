// The card editor: an index card pulled up from the desk.

import { dev, inTurn, renderAll } from "./state.js";
import { $, isoDate, reducedMotion } from "./ui.js";
import { sndSheet, sndTick } from "./sound.js";
import { dealIn } from "./hand.js";
import { rescueUndo } from "./undo.js";
                                                           

const elCardEditor = $                   ("card-editor");

// ── the index-card editors: pulled up from the desk, tossed away on close ──
function openEditor(dlg                   ) { dlg.showModal(); sndSheet(1); }
let closing = false;
async function closeEditor(dlg                   ) {
  if (!dlg.open || closing) return;
  closing = true;
  try {
    const card = dlg.querySelector(".index-card")               ;
    sndSheet(-1);
    if (!reducedMotion()) {
      card.classList.add("away");
      await new Promise(r => setTimeout(r, 300));
      card.classList.remove("away");
    }
  } finally {
    closing = false;
    rescueUndo();
    dlg.close();
  }
}
// Esc = the same toss-away, not an instant vanish
elCardEditor.addEventListener("cancel", (e) => { e.preventDefault(); closeEditor(elCardEditor); });

let editingCardId                = null;
// Which opening of the editor this is, and which one is being saved. A save can wait its turn
// while the editor stays up: a second press must not save twice, nor close a later opening.
let opening = 0, saving = 0;
$("c-emblem-chips").addEventListener("click", (e) => {
  const b = (e.target               ).closest("button");
  if (b) { sndTick(); $                  ("c-emblem").value = b.textContent ?? ""; }
});

export function openCardEditor(card             ) {
  editingCardId = card?.id ?? null;
  opening++;
  $("card-title").textContent = card ? "Edit card" : "New card";
  $                  ("c-name").value = card?.name ?? "";
  $                  ("c-category").value = card?.category ?? "";
  $                  ("c-color").value = card?.color ?? "#6f7457";
  $                  ("c-emblem").value = card?.emblem ?? "";
  const foilRadio = elCardEditor.querySelector(`input[name=cfoil][value="${card?.foil ?? ""}"]`)                           ;
  (foilRadio ?? elCardEditor.querySelector('input[name=cfoil][value=""]')                    ).checked = true;
  const texRadio = elCardEditor.querySelector(`input[name=ctexture][value="${card?.texture ?? ""}"]`)                           ;
  (texRadio ?? elCardEditor.querySelector('input[name=ctexture][value=""]')                    ).checked = true;
  $                  ("c-deadline").value = card?.deadline ? isoDate(card.deadline) : "";
  const dk = card?.deadlineKind ?? "until";
  (elCardEditor.querySelector(`input[name=dkind][value=${dk}]`)                    ).checked = true;
  openEditor(elCardEditor);
}
$("card-cancel").onclick = () => closeEditor(elCardEditor);
$                 ("card-form").onsubmit = async (e) => {
  e.preventDefault();
  const nameEl = $                  ("c-name");
  const name = nameEl.value.trim();
  if (!name) {
    // A whitespace-only name passes `required` but fails our trim, and the form used
    // to just return — the save key did nothing, with nothing said. Empty the field
    // so the browser's own "please fill this in" bubble fires on the right input.
    nameEl.value = "";
    nameEl.reportValidity();
    return;
  }
  const category = $                  ("c-category").value.trim() || null;
  const color = $                  ("c-color").value;
  const emblem = $                  ("c-emblem").value.trim() || null;
  const foil = (elCardEditor.querySelector("input[name=cfoil]:checked")                    )?.value || null;
  const texture = (elCardEditor.querySelector("input[name=ctexture]:checked")                    )?.value || null;
  const dateStr = $                  ("c-deadline").value;
  const deadline = dateStr ? new Date(dateStr + "T00:00").getTime() : null;
  const deadlineKind = (elCardEditor.querySelector("input[name=dkind]:checked")                    ).value                ;
  if (saving === opening) return;
  const id = editingCardId, mine = saving = opening;
  const fresh = await inTurn(async () => {
    if (id) {
      await dev.renameCard(id, name);
      await dev.configureCard(id, { category, color, deadline, deadlineKind, emblem, foil, texture });
      return null;
    }
    const c = await dev.createCard(name, { category: category ?? undefined, color,
      emblem: emblem ?? undefined, foil: foil ?? undefined, texture: texture ?? undefined });
    if (deadline) await dev.configureCard(c.id, { deadline, deadlineKind });
    return c.id;   // it joins the hand; only a tap loads or starts anything
  }).catch(err => { if (saving === mine) saving = 0; throw err; });
  if (mine === opening) await closeEditor(elCardEditor);
  await renderAll();
  if (fresh) dealIn(fresh);
};
