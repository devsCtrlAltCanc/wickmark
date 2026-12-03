/**
 * ============================================================================
 *  ui-trade-form.js — inserimento, modifica ed elenco delle transazioni
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  - openTradeForm(): pannello dal basso per registrare (o modificare) un
 *    acquisto o una vendita SULLO STRUMENTO APERTO (come TradingView: prima
 *    si sceglie lo strumento dalla watchlist, poi si preme "+"): Compra/Vendi,
 *    data e ora, quantità, prezzo, commissioni, nota. Mentre si scrive mostra l'ANTEPRIMA
 *    ("nuovo PMC: …") e blocca le vendite oltre la quantità posseduta.
 *  - openTradeList(): pannello con il riepilogo della posizione e l'elenco
 *    delle transazioni di uno strumento (tutte, o solo quelle di una candela);
 *    toccando una transazione si apre il form per modificarla o eliminarla.
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  - salva con store.js (saveTrade / deleteTrade), che ricontrolla tutto con pmc.js;
 *  - aperto dal pulsante "+" del grafico (ui-chart.js), dal riepilogo delle
 *    transazioni e dal tocco su una candela con transazioni.
 * ============================================================================
 */

import { findById, getTrades, getPosition, saveTrade, deleteTrade } from "./store.js";
import { computePosition, previewTrade, sortTrades, tradeTime, PmcError } from "./pmc.js";
import { getConfig } from "./config.js";
import { getQuotes } from "./api-market.js";
import { openSheet, showToast } from "./ui-sheet.js";
import { addFromSearchResult } from "./ui-symbol-search.js";
import {
  formatNumber, formatQty, formatSigned, formatPercent, formatDateTime, currencySymbol,
  parseDecimal, toInputNumber, toLocalIso, escapeHtml,
} from "./format.js";

/**
 * Apre il form di una transazione.
 *
 * Lo strumento è fisso: quello indicato da symbolId (o pendingSymbol), oppure
 * quello della transazione da modificare.
 *
 * @param {object} options
 * @param {string} [options.symbolId]      Strumento (id della watchlist).
 * @param {object} [options.pendingSymbol] Simbolo aperto sul grafico ma NON ancora in
 *        watchlist: { symbol, name, exchangeName, currency }. Al salvataggio
 *        viene aggiunto alla watchlist.
 * @param {object} [options.trade]         Transazione da modificare (se assente: nuova).
 * @param {number} [options.defaultPrice]  Prezzo proposto (es. ultima chiusura del grafico).
 * @returns {void}
 */
export function openTradeForm(options) {
  const opts = options || {};
  const editing = opts.trade || null;
  // Strumento su cui si registra: fisso per tutta la vita del pannello.
  const entry = findById(editing ? editing.symbol : opts.symbolId);
  const pending = !entry && opts.pendingSymbol ? opts.pendingSymbol : null;
  if (!entry && !pending) {
    showToast("Prima occorre aprire uno strumento dalla watchlist.");
    return;
  }
  const symbolLabel = entry ? entry.id : pending.symbol;
  const symbolName = entry ? (entry.name || entry.yahoo) : (pending.name || "");

  // Valori iniziali dei campi.
  let side = editing ? editing.side : "buy";
  const now = new Date();
  const when = editing ? new Date(editing.datetime) : now;
  const pad = n => String(n).padStart(2, "0");
  const dateValue = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
  const timeValue = `${pad(when.getHours())}:${pad(when.getMinutes())}`;

  // --- Struttura del form ------------------------------------------------------
  const body = document.createElement("form");
  body.className = "trade-form";
  body.autocomplete = "off";
  body.innerHTML = `
    <p class="trade-symbol">
      <b>${escapeHtml(symbolLabel)}</b> <span>${escapeHtml(symbolName)}</span>
      ${pending ? `<small>· verrà aggiunto alla watchlist</small>` : ""}
    </p>

    <div class="side-toggle-group" role="group" aria-label="Tipo di transazione">
      <button type="button" class="side-btn side-buy" data-side="buy">Compra</button>
      <button type="button" class="side-btn side-sell" data-side="sell">Vendi</button>
    </div>

    <div class="field-row">
      <label class="field">
        <span>Data</span>
        <input type="date" name="date" required>
      </label>
      <label class="field">
        <span>Ora <small>(facoltativa)</small></span>
        <input type="time" name="time">
      </label>
    </div>

    <div class="field-row">
      <label class="field">
        <span>Quantità <button type="button" class="link-btn all-btn" hidden>tutto</button></span>
        <input type="text" name="qty" inputmode="decimal" placeholder="0" required>
      </label>
      <label class="field">
        <span>Prezzo <small class="price-cur"></small></span>
        <input type="text" name="price" inputmode="decimal" placeholder="0,00" required>
      </label>
    </div>

    <div class="field-row">
      <label class="field">
        <span>Commissioni</span>
        <input type="text" name="fees" inputmode="decimal" placeholder="0,00">
      </label>
      <label class="field">
        <span>Nota</span>
        <input type="text" name="note" maxlength="200">
      </label>
    </div>

    <div class="trade-preview" aria-live="polite"></div>

    <div class="row trade-actions">
      <button type="submit" class="btn btn-save"></button>
      ${editing ? `<button type="button" class="btn btn-danger btn-delete">Elimina</button>` : ""}
    </div>`;

  // Riferimenti ai campi (form.elements.nome restituisce il campo con quel name).
  const f = body.elements;
  const preview = body.querySelector(".trade-preview");
  const saveBtn = body.querySelector(".btn-save");
  const allBtn = body.querySelector(".all-btn");
  const priceCur = body.querySelector(".price-cur");

  f.date.value = dateValue;
  f.time.value = timeValue;
  if (editing) {
    f.qty.value = toInputNumber(Number(editing.qty));
    f.price.value = toInputNumber(Number(editing.price));
    f.fees.value = editing.fees ? toInputNumber(Number(editing.fees)) : "";
    f.note.value = editing.note || "";
  }

  // Diventa true appena si cambia qualcosa: da quel momento un tocco fuori dal
  // pannello o Esc non fanno perdere i dati (vedi hasUnsavedData in ui-sheet.js).
  let changed = false;
  body.addEventListener("input", () => { changed = true; });

  const sheet = openSheet({
    title: editing ? "Modifica transazione" : "Nuova transazione",
    body: body,
    hasUnsavedData: () => changed,
  });

  // Invio dentro un campo: di norma il browser invierebbe il form, cioè
  // registrerebbe la transazione. Qui passa al campo successivo (dopo l'ultimo,
  // al pulsante): si registra solo con il pulsante.
  const fields = [...body.querySelectorAll("input")];
  body.addEventListener("keydown", event => {
    const i = fields.indexOf(event.target);
    if (event.key !== "Enter" || i < 0) return;
    event.preventDefault();
    (fields[i + 1] || saveBtn).focus();
  });

  // Il prezzo proposto viene sostituito automaticamente solo finché l'utente
  // non lo ha toccato.
  let priceTouched = !!editing;
  f.price.addEventListener("input", () => { priceTouched = true; });

  // --- Eventi -----------------------------------------------------------------
  body.querySelectorAll(".side-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      side = btn.dataset.side;
      changed = true;
      update();
    });
  });
  // "input" scatta a ogni carattere: l'anteprima si aggiorna mentre si scrive.
  for (const name of ["date", "time", "qty", "price", "fees"]) {
    f[name].addEventListener("input", update);
  }
  allBtn.addEventListener("click", () => {
    const pos = currentPosition();
    f.qty.value = toInputNumber(pos.qty);
    changed = true;
    update();
  });

  body.addEventListener("submit", async event => {
    event.preventDefault();
    const result = buildTrade();
    if (result.error) {
      showPreviewError(result.error);
      return;
    }
    saveBtn.disabled = true;
    try {
      let trade = result.trade;
      if (pending) {
        // Il simbolo del grafico non era in watchlist: lo aggiungo ora.
        const added = await addFromSearchResult(pending, null);
        trade = { ...trade, symbol: added.id };
      }
      saveTrade(trade);
      sheet.close();
      showToast(editing ? "Transazione modificata" : (side === "buy" ? "Acquisto registrato" : "Vendita registrata"));
    } catch (err) {
      showPreviewError(err instanceof PmcError ? err.message : "Errore: " + err.message);
      saveBtn.disabled = false;
    }
  });

  const deleteBtn = body.querySelector(".btn-delete");
  if (deleteBtn) {
    deleteBtn.addEventListener("click", () => {
      if (!confirm("Eliminare questa transazione?")) return;
      try {
        deleteTrade(editing.id);
        sheet.close();
        showToast("Transazione eliminata");
      } catch (err) {
        showPreviewError(err instanceof PmcError
          ? "Non si può eliminare: " + err.message
          : "Errore: " + err.message);
      }
    });
  }

  if (!editing) suggestDefaults();
  update();
  f.qty.focus();

  // --- Funzioni interne ---------------------------------------------------------

  /**
   * Lo strumento del pannello.
   * @returns {{id: string|null, yahoo: string, currency: string|null}}
   */
  function currentSymbol() {
    if (pending) {
      return { id: null, yahoo: pending.symbol, currency: pending.currency || "EUR" };
    }
    return { id: entry.id, yahoo: entry.yahoo, currency: entry.currency };
  }

  /**
   * Posizione attuale dello strumento scelto (senza la transazione in modifica).
   * @returns {object}
   */
  function currentPosition() {
    const sym = currentSymbol();
    if (!sym.id) return { qty: 0, pmc: 0 };
    const others = getTrades(sym.id).filter(t => !editing || t.id !== editing.id);
    try {
      return computePosition(others, { includeFees: getConfig().includeFees !== false });
    } catch (e) {
      return { qty: 0, pmc: 0 };
    }
  }

  /**
   * Propone prezzo (ultimo prezzo) e commissioni (quelle dell'ultima
   * transazione su questo strumento: spesso il broker ha una commissione fissa).
   * @returns {Promise<void>}
   */
  async function suggestDefaults() {
    const sym = currentSymbol();
    if (sym.id) {
      const last = sortTrades(getTrades(sym.id)).pop(); // pop() = ultimo elemento
      f.fees.value = last && last.fees ? toInputNumber(Number(last.fees)) : "";
    }
    if (priceTouched) return;
    if (opts.defaultPrice != null) {
      f.price.value = toInputNumber(opts.defaultPrice);
      update();
      return;
    }
    f.price.value = "";
    try {
      const quotes = await getQuotes([sym.yahoo]);
      const q = quotes.get(sym.yahoo);
      if (q && q.price != null && !priceTouched) {
        f.price.value = toInputNumber(q.price);
        update();
      }
    } catch (e) {
      // Prezzo non disponibile: l'utente lo scrive a mano.
    }
  }

  /**
   * Legge i campi e costruisce la transazione nel formato di trades.json.
   * @returns {{trade?: object, error?: string}}
   */
  function buildTrade() {
    const qty = parseDecimal(f.qty.value);
    const price = parseDecimal(f.price.value);
    const fees = f.fees.value.trim() === "" ? 0 : parseDecimal(f.fees.value);
    if (!f.date.value) return { error: "Data mancante." };
    if (!(qty > 0)) return { error: "La quantità deve essere maggiore di zero." };
    if (!(price > 0)) return { error: "Il prezzo deve essere maggiore di zero." };
    if (!(fees >= 0)) return { error: "Commissioni non valide." };

    // Data e ora locali → ISO con fuso orario. Senza ora: le 12:00 (§6.2).
    const [y, m, d] = f.date.value.split("-").map(Number);
    const [hh, mm] = (f.time.value || "12:00").split(":").map(Number);
    const datetime = toLocalIso(new Date(y, m - 1, d, hh, mm));
    if (Date.parse(datetime) > Date.now() + 60000) {
      return { error: "La data è nel futuro." };
    }

    const sym = currentSymbol();
    const trade = {
      id: editing ? editing.id : undefined,
      symbol: sym.id || "__pending__",
      side: side,
      datetime: datetime,
      qty: qty,
      price: price,
      fees: fees,
      currency: sym.currency || "EUR",
      note: f.note.value.trim() || undefined,
    };
    if (!trade.id) delete trade.id;     // "delete" toglie una proprietà dall'oggetto
    if (!trade.note) delete trade.note;
    return { trade: trade };
  }

  /**
   * Aggiorna aspetto (Compra/Vendi), pulsante "tutto" e anteprima.
   * @returns {void}
   */
  function update() {
    body.querySelectorAll(".side-btn").forEach(b => b.classList.toggle("active", b.dataset.side === side));
    saveBtn.className = "btn btn-save " + (side === "buy" ? "btn-buy" : "btn-sell");
    saveBtn.textContent = editing ? "Salva modifiche" : (side === "buy" ? "Registra acquisto" : "Registra vendita");
    const sym = currentSymbol();
    priceCur.textContent = sym.currency ? `(${currencySymbol(sym.currency)})` : "";

    const pos = currentPosition();
    allBtn.hidden = !(side === "sell" && pos.qty > 0);

    const result = buildTrade();
    if (result.error) {
      // Mentre si sta ancora scrivendo non mostro errori: solo la posizione attuale.
      preview.className = "trade-preview";
      preview.innerHTML = pos.qty > 0
        ? `Posizione attuale: ${formatQty(pos.qty)} · PMC ${formatNumber(pos.pmc, 2)} ${escapeHtml(currencySymbol(sym.currency))}`
        : "Nessuna posizione aperta.";
      return;
    }
    const others = sym.id ? getTrades(sym.id).filter(t => !editing || t.id !== editing.id) : [];
    const t = { ...result.trade, id: editing ? editing.id : "__preview__" };
    try {
      const p = previewTrade(others, t, { includeFees: getConfig().includeFees !== false });
      const cur = currencySymbol(sym.currency);
      const gross = t.qty * t.price;
      preview.className = "trade-preview";
      if (side === "buy") {
        preview.innerHTML =
          `Controvalore: <b>${formatNumber(gross + t.fees, 2)} ${escapeHtml(cur)}</b><br>` +
          `Nuovo PMC: <b>${formatNumber(p.after.pmc, 2)} ${escapeHtml(cur)}</b>` +
          (p.before.qty > 0 ? ` <small>(prima ${formatNumber(p.before.pmc, 2)})</small>` : "") + `<br>` +
          `Quantità: ${formatQty(p.before.qty)} → <b>${formatQty(p.after.qty)}</b>`;
      } else {
        const gain = p.after.realized - p.before.realized;
        preview.innerHTML =
          `Incasso: <b>${formatNumber(gross - t.fees, 2)} ${escapeHtml(cur)}</b><br>` +
          `Utile realizzato: <b class="${gain >= 0 ? "up" : "down"}">${formatSigned(gain, sym.currency)}</b><br>` +
          `Quantità: ${formatQty(p.before.qty)} → <b>${formatQty(p.after.qty)}</b>` +
          (p.after.qty > 0 ? ` · PMC invariato ${formatNumber(p.after.pmc, 2)}` : " · posizione chiusa");
      }
    } catch (err) {
      showPreviewError(err instanceof PmcError ? err.message : String(err.message));
    }
  }

  /**
   * Mostra un errore (in rosso) nell'area dell'anteprima. Il salvataggio
   * resta comunque bloccato: store.saveTrade() ricontrolla tutto.
   * @param {string} message
   * @returns {void}
   */
  function showPreviewError(message) {
    preview.className = "trade-preview error";
    preview.textContent = message;
  }
}

/**
 * Apre il riepilogo della posizione e l'elenco delle transazioni di uno strumento.
 *
 * @param {string} symbolId
 * @param {object} [options]
 * @param {Array<string>} [options.tradeIds]  Mostra solo queste transazioni
 *        (es. quelle di una candela toccata sul grafico).
 * @param {string} [options.title]            Titolo del pannello.
 * @param {number} [options.lastPrice]        Ultimo prezzo, per il P/L non realizzato.
 * @returns {void}
 */
export function openTradeList(symbolId, options) {
  const opts = options || {};
  const entry = findById(symbolId);
  if (!entry) return;
  const cur = entry.currency;

  const body = document.createElement("div");
  body.className = "trade-list";
  const sheet = openSheet({ title: opts.title || `Transazioni ${entry.id}`, body: body, tall: true });

  /** Disegna il contenuto (anche dopo ogni modifica). @returns {void} */
  function render() {
    let pos;
    try {
      pos = getPosition(symbolId);
    } catch (err) {
      pos = null;
    }
    let trades = sortTrades(getTrades(symbolId)).reverse(); // dalla più recente
    if (opts.tradeIds) {
      trades = trades.filter(t => opts.tradeIds.includes(t.id));
    }

    let summary = "";
    if (pos && !opts.tradeIds) {
      const unreal = pos.qty > 0 && opts.lastPrice != null ? (opts.lastPrice - pos.pmc) * pos.qty : null;
      const unrealPct = unreal != null && pos.pmc > 0 ? (opts.lastPrice / pos.pmc - 1) * 100 : null;
      summary = `
        <dl class="position-summary">
          <dt>Quantità</dt><dd>${formatQty(pos.qty)}</dd>
          <dt>PMC</dt><dd>${pos.qty > 0 ? formatNumber(pos.pmc, 2) + " " + escapeHtml(currencySymbol(cur)) : "–"}</dd>
          <dt>Investito</dt><dd>${pos.qty > 0 ? formatNumber(pos.cost, 2) + " " + escapeHtml(currencySymbol(cur)) : "–"}</dd>
          ${unreal != null ? `<dt>P/L non realizzato</dt><dd class="${unreal >= 0 ? "up" : "down"}">${formatSigned(unreal, cur)} (${formatPercent(unrealPct)})</dd>` : ""}
          <dt>Utile realizzato</dt><dd class="${pos.realized >= 0 ? "up" : "down"}">${formatSigned(pos.realized, cur)}</dd>
        </dl>`;
    }

    // Niente pulsante "nuova transazione" qui: si registra con il "+" del grafico.
    body.innerHTML = summary + `<ul class="trades"></ul>`;
    const list = body.querySelector(".trades");
    if (trades.length === 0) {
      list.innerHTML = `<li class="hint">Nessuna transazione registrata.</li>`;
    }
    for (const t of trades) {
      const li = document.createElement("li");
      const isBuy = t.side === "buy";
      li.innerHTML = `
        <button type="button" class="trade-row">
          <span class="trade-side ${isBuy ? "up" : "down"}">${isBuy ? "Acquisto" : "Vendita"}</span>
          <span class="trade-main">${formatQty(Number(t.qty))} @ ${formatNumber(Number(t.price), 2)} ${escapeHtml(currencySymbol(t.currency))}</span>
          <span class="trade-date">${formatDateTime(tradeTime(t))}</span>
          <span class="trade-extra">${t.fees ? "comm. " + formatNumber(Number(t.fees), 2) : ""}${t.note ? (t.fees ? " · " : "") + escapeHtml(t.note) : ""}</span>
        </button>`;
      li.querySelector(".trade-row").addEventListener("click", () => {
        sheet.close();
        openTradeForm({ trade: t });
      });
      list.appendChild(li);
    }
  }

  render();
}
