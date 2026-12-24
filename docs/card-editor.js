// The card editor: an index card pulled up from the desk.

import { dev, renderAll } from "./state.js";
import { $, isoDate, reducedMotion } from "./ui.js";
import { sndSheet, sndTick } from "./sound.js";
import { dealIn } from "./hand.js";
                                                           

const elCardEditor = $                   ("card-editor");

// ── the index-card editors: pulled up from the desk, tossed away on close ──
function openEditor(dlg                   ) { dlg.showModal(); sndSheet(1); }
async function closeEditor(dlg                   ) {
  const card = dlg.querySelector(".index-card")               ;
  sndSheet(-1);
  if (!reducedMotion()) {
    card.classList.add("away");
    await new Promise(r => setTimeout(r, 300));
    card.classList.remove("away");
  }
  dlg.close();
}
// Esc = the same toss-away, not an instant vanish
elCardEditor.addEventListener("cancel", (e) => { e.preventDefault(); closeEditor(elCardEditor); });

let editingCardId                = null;
$("c-emblem-chips").addEventListener("click", (e) => {
  const b = (e.target               ).closest("button");
  if (b) { sndTick(); $                  ("c-emblem").value = b.textContent ?? ""; }
});

export function openCardEditor(card             ) {
  editingCardId = card?.id ?? null;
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
  let fresh                = null;
  if (editingCardId) {
    await dev.renameCard(editingCardId, name);
    await dev.configureCard(editingCardId, { category, color, deadline, deadlineKind, emblem, foil, texture });
  } else {
    const c = await dev.createCard(name, { category: category ?? undefined, color,
      emblem: emblem ?? undefined, foil: foil ?? undefined, texture: texture ?? undefined });
    if (deadline) await dev.configureCard(c.id, { deadline, deadlineKind });
    fresh = c.id;   // it joins the hand; only a tap loads or starts anything
  }
  await closeEditor(elCardEditor);
  await renderAll();
  if (fresh) dealIn(fresh);
};
