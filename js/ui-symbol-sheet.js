/**
 * ============================================================================
 *  ui-symbol-sheet.js — scheda (impostazioni) di uno strumento della watchlist
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Pannello con i dati di uno strumento e le sue impostazioni:
 *    - dati: simbolo Yahoo, borsa, valuta, ISIN, inizio dello storico;
 *    - STORICO INTEGRATIVO (§4.2 B del brief): con cosa riempire il periodo in cui la
 *      quotazione principale non ha candele. L'app propone i candidati
 *      ordinati per affidabilità, ma decide l'utente (anche "Nessuno");
 *    - posizione nella watchlist (su / giù) e rimozione.
 *
 *  Si apre dal pulsante "⋯" sul grafico, oppure da solo subito dopo aver
 *  aggiunto uno strumento con storico corto.
 * ============================================================================
 */

import { getGapfillCandidates, getSymbolInfo } from "./api-market.js";
import { findById, updateSymbol, removeSymbol, moveSymbol, getSymbols } from "./store.js";
import { openSheet, showToast } from "./ui-sheet.js";
import { formatDate, escapeHtml } from "./format.js";

/** Uno storico che inizia meno di 2 anni fa è considerato "corto". */
const SHORT_HISTORY_SECONDS = 2 * 365 * 86400;

/**
 * Dice se uno storico è "corto" (inizia meno di 2 anni fa).
 *
 * @param {number|null} firstTradeDate  Inizio dello storico (secondi Unix).
 * @returns {boolean}
 */
export function isShortHistory(firstTradeDate) {
  return !!firstTradeDate && Date.now() / 1000 - firstTradeDate < SHORT_HISTORY_SECONDS;
}

/**
 * Apre la scheda di uno strumento.
 *
 * @param {string}  id                       Id dello strumento in symbols.json.
 * @param {object}  [options]
 * @param {boolean} [options.preselectBest]  true = se non c'è ancora uno storico integrativo,
 *        preseleziona il candidato più affidabile (usato subito dopo l'aggiunta).
 * @returns {void}
 */
export function openSymbolSheet(id, options) {
  const opts = options || {};
  const entry = findById(id);
  if (!entry) return;

  const body = document.createElement("div");
  body.className = "symbol-sheet";
  body.innerHTML = `
    <p class="symbol-sheet-name">${escapeHtml(entry.name || "")}</p>
    <dl class="symbol-details">
      <dt>Simbolo Yahoo</dt><dd>${escapeHtml(entry.yahoo)}</dd>
      <dt>Borsa · valuta</dt><dd>${escapeHtml([entry.exchange, entry.currency].filter(x => x).join(" · ") || "–")}</dd>
      <dt>ISIN</dt><dd>${escapeHtml(entry.isin || "–")}</dd>
      <dt>Storico dal</dt><dd class="first-trade">…</dd>
    </dl>

    <h3>Storico integrativo</h3>
    <p class="hint">
      Se la quotazione principale ha uno storico breve, il periodo precedente si può riempire
      con un'altra quotazione dello stesso strumento (es. la quotazione USA convertita in EUR).
      Sul grafico quelle candele appaiono sbiadite. <b>Affidabilità</b> = quante volte, negli
      ultimi mesi, il prezzo principale del giorno è caduto dentro la candela del candidato.
    </p>
    <div class="gap-options"><p class="hint">Cerco i candidati…</p></div>
    <div class="row">
      <button type="button" class="btn btn-primary save-gap" disabled>Salva storico integrativo</button>
    </div>

    <h3>Watchlist</h3>
    <div class="row">
      <button type="button" class="btn move-up">↑ Sposta su</button>
      <button type="button" class="btn move-down">↓ Sposta giù</button>
      <button type="button" class="btn btn-danger remove">Togli dalla watchlist</button>
    </div>`;

  const sheet = openSheet({ title: entry.id, body: body, tall: true });
  const optionsBox = body.querySelector(".gap-options");
  const saveBtn = body.querySelector(".save-gap");

  // --- Pulsanti della watchlist ----------------------------------------------
  body.querySelector(".move-up").addEventListener("click", () => {
    moveSymbol(id, -1);
    showToast(`${id} spostato in su (posizione ${positionOf(id)})`);
  });
  body.querySelector(".move-down").addEventListener("click", () => {
    moveSymbol(id, +1);
    showToast(`${id} spostato in giù (posizione ${positionOf(id)})`);
  });
  body.querySelector(".remove").addEventListener("click", () => {
    // confirm() mostra una finestra OK/Annulla del browser e restituisce true/false.
    if (confirm(`Togliere ${id} dalla watchlist?`)) {
      removeSymbol(id);
      sheet.close();
      showToast(`${id} tolto dalla watchlist`);
    }
  });

  // --- Storico integrativo ------------------------------------------------------------
  loadCandidates();

  /**
   * Chiede al Worker i candidati e disegna le opzioni (pulsanti "radio",
   * cioè scelta singola).
   * @returns {Promise<void>}
   */
  async function loadCandidates() {
    let data;
    try {
      // Promise.all aspetta entrambe le richieste, partite in parallelo.
      const [cands, info] = await Promise.all([getGapfillCandidates(entry.yahoo), getSymbolInfo(entry.yahoo)]);
      data = cands;
      data.firstTradeDate = info.firstTradeDate ?? cands.firstTradeDate;
    } catch (err) {
      optionsBox.innerHTML = `<p class="hint error">${escapeHtml(err.message)}</p>`;
      return;
    }

    body.querySelector(".first-trade").textContent =
      data.firstTradeDate ? formatDate(data.firstTradeDate) + (isShortHistory(data.firstTradeDate) ? " (breve)" : "") : "–";

    // Elenco delle opzioni: "Nessuno" + candidati del Worker. Se lo storico integrativo
    // attuale non è fra i candidati (es. scelto in passato) lo aggiungo comunque.
    const candidates = data.candidates.slice();
    const current = entry.gapFill;
    if (current && !candidates.some(c => c.symbol === current.yahoo)) {
      candidates.push({ symbol: current.yahoo, fx: current.fx, name: "(scelta attuale)", reliability: null });
    }

    // Quale opzione è selezionata all'apertura.
    let selected = current ? current.yahoo : "";
    if (!current && opts.preselectBest && candidates.length > 0 && candidates[0].reliability != null &&
        candidates[0].nameMatch !== false) {
      selected = candidates[0].symbol;
    }

    optionsBox.innerHTML = "";
    optionsBox.appendChild(makeOption("", "Nessuno",
      "Prima dell'inizio dello storico il grafico resta vuoto.", selected === ""));
    for (const c of candidates) {
      const parts = [c.exchangeName, c.fx ? `${c.currency}→EUR` : c.currency,
        c.firstTradeDate ? "storico dal " + formatDate(c.firstTradeDate) : null];
      const score = c.reliability == null ? "affidabilità n.d." : `affidabilità ${c.reliability}%`;
      // Nome diverso dallo strumento: probabilmente un ticker riusato da
      // un'altra società (vedi worker.js, /gapfill-candidates).
      const warning = c.nameMatch === false ? "⚠ nome diverso: lo storico potrebbe essere di un'altra società. " : "";
      optionsBox.appendChild(makeOption(c.symbol, `${c.symbol} — ${score}`,
        warning + [c.name, parts.filter(x => x).join(" · ")].filter(x => x).join(" — "), c.symbol === selected));
    }
    if (candidates.length === 0) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = isShortHistory(data.firstTradeDate)
        ? "Nessun candidato con uno storico più lungo."
        : "Lo storico è già lungo: lo storico integrativo non serve.";
      optionsBox.appendChild(p);
    }

    saveBtn.disabled = false;
    saveBtn.addEventListener("click", () => {
      const checked = optionsBox.querySelector("input:checked");
      const cand = checked ? candidates.find(c => c.symbol === checked.value) : null;
      const gapFill = cand ? { yahoo: cand.symbol, fx: cand.fx || null } : null;
      updateSymbol(id, { gapFill: gapFill });
      sheet.close();
      showToast(gapFill ? `Storico integrativo di ${id}: ${gapFill.yahoo}` : `${id}: nessuno storico integrativo`);
    });
  }

  /**
   * Crea una riga di scelta (radio button con etichetta e descrizione).
   *
   * @param {string}  value    Simbolo del candidato ("" = nessuno).
   * @param {string}  label    Testo principale.
   * @param {string}  detail   Testo secondario.
   * @param {boolean} checked  Se è l'opzione selezionata.
   * @returns {HTMLElement}
   */
  function makeOption(value, label, detail, checked) {
    const el = document.createElement("label");
    el.className = "gap-option";
    el.innerHTML = `
      <input type="radio" name="gapfill" value="${escapeHtml(value)}" ${checked ? "checked" : ""}>
      <span><b>${escapeHtml(label)}</b><small>${escapeHtml(detail)}</small></span>`;
    return el;
  }
}

/**
 * Posizione (da 1) di uno strumento nella watchlist.
 *
 * @param {string} id
 * @returns {number}
 */
function positionOf(id) {
  return getSymbols().findIndex(s => s.id === id) + 1;
}
