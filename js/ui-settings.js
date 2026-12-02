/**
 * ============================================================================
 *  ui-settings.js — il pannello "Impostazioni"
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  - Dati di mercato: indirizzo del Worker Cloudflare, con verifica.
 *  - Watchlist: esporta / importa il file watchlist.json (backup, o per copiare
 *    la watchlist su un altro dispositivo finché non arriva la sincronizzazione
 *    con GitHub della milestone 5). Il contenuto ha il formato di
 *    symbols.json descritto nel §6.1 del brief.
 *  - Transazioni: commissioni nel PMC sì/no; esporta / importa in EXCEL (il
 *    formato di Wickmark, vedi excel.js) con anteprima prima di applicare;
 *    backup / ripristino in JSON (trades.json).
 *  - Informazioni: versione e crediti (la licenza della libreria dei grafici
 *    chiede di citare TradingView).
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  - si apre con openSettings(): dall'ingranaggio in alto e dai link
 *    "impostazioni" nei messaggi (app.js li collega tutti con data-open="settings");
 *  - è un pannello SOPRA la schermata corrente (come la scheda strumento):
 *    si chiude con ✕, toccando fuori o con Esc, e si torna dov'eri;
 *  - salva con config.js e store.js; verifica il Worker con api-market.js.
 * ============================================================================
 */

import { getConfig, setConfig } from "./config.js";
import { pingWorker } from "./api-market.js";
import {
  exportSymbolsJson, importSymbolsJson, getSymbols,
  exportTradesJson, importTradesJson, getTrades, notifyTradesChanged, replaceTrades,
} from "./store.js";
import { openSheet, showToast } from "./ui-sheet.js";
import { exportExcel, readExcel } from "./excel.js";
import { rowsToTrades, diffTrades } from "./excel-format.js";
import { escapeHtml } from "./format.js";

/**
 * Apre il pannello delle impostazioni sopra la schermata corrente.
 *
 * @returns {void}
 */
export function openSettings() {
  const config = getConfig();
  const workerUrlBefore = config.workerUrl || "";

  // Il contenuto del pannello: un <div> con i tre riquadri.
  const root = document.createElement("div");
  root.className = "settings-panel";
  root.innerHTML = `
      <form class="card settings-form" autocomplete="off">
        <h2>Dati di mercato</h2>
        <label for="worker-url">Indirizzo del Worker Cloudflare</label>
        <input id="worker-url" name="workerUrl" type="url" inputmode="url" spellcheck="false"
               placeholder="https://wickmark-proxy.<sottodominio>.workers.dev">
        <div class="row row-top">
          <button type="submit" class="btn btn-primary btn-block">Verifica e salva</button>
        </div>
        <p class="result worker-result" role="status"></p>
      </form>

      <div class="card">
        <h2>Watchlist</h2>
        <div class="row btn-pair">
          <button type="button" class="btn export-symbols">Esporta watchlist</button>
          <label class="btn import-label">
            Importa watchlist
            <input type="file" accept=".json,application/json" class="import-symbols" hidden>
          </label>
        </div>
        <p class="result symbols-result" role="status"></p>
      </div>

      <div class="card">
        <h2>Transazioni</h2>
        <label class="check">
          <input type="checkbox" class="include-fees">
          <span>Includi le commissioni nel PMC</span>
        </label>
        <div class="row row-top btn-pair">
          <button type="button" class="btn export-excel">Esporta in Excel</button>
          <label class="btn import-label">
            Importa da Excel
            <input type="file" accept=".xlsx" class="import-excel" hidden>
          </label>
        </div>
        <div class="row row-top btn-pair">
          <button type="button" class="btn export-trades">Backup JSON</button>
          <label class="btn import-label">
            Ripristina JSON
            <input type="file" accept=".json,application/json" class="import-trades" hidden>
          </label>
        </div>
        <p class="result trades-result" role="status"></p>
      </div>

      <div class="card">
        <h2>Informazioni</h2>
        <!-- La riga "Grafici: TradingView..." è OBBLIGATORIA: la licenza della
             libreria dei grafici chiede di citare TradingView con un link. -->
        <p class="hint">
          Wickmark — <i>Your tradeprint on every chart.</i><br>
          Grafici: <a href="https://www.tradingview.com/" target="_blank" rel="noopener">TradingView</a>
          Lightweight Charts™ — Copyright © 2025 TradingView, Inc., licenza Apache 2.0.
        </p>
      </div>`;

  openSheet({
    title: "Impostazioni",
    body: root,
    // Alla chiusura: se l'indirizzo del Worker è cambiato, ridisegno la
    // schermata sotto (es. il grafico che diceva "Worker non impostato").
    // Lanciare a mano l'evento "hashchange" fa ripartire il router di app.js.
    onClose: () => {
      if ((getConfig().workerUrl || "") !== workerUrlBefore) {
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      }
    },
  });

  // --- Worker -----------------------------------------------------------------
  const form = root.querySelector(".settings-form");
  const input = form.querySelector("#worker-url");
  const workerResult = form.querySelector(".worker-result");
  // "value" è il testo dentro la casella: lo inizializzo con quello salvato.
  input.value = config.workerUrl || "";

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const url = input.value.trim().replace(/\/+$/, "");
    if (!/^https?:\/\//.test(url)) {
      showResult(workerResult, "L'indirizzo deve iniziare con https://", false);
      return;
    }
    showResult(workerResult, "Verifica in corso…", null);
    try {
      const info = await pingWorker(url);
      setConfig({ workerUrl: url });
      showResult(workerResult, `✓ Worker raggiungibile (versione ${info.version}). Impostazione salvata.`, true);
    } catch (err) {
      showResult(workerResult, "✗ " + err.message + " L'impostazione NON è stata salvata.", false);
    }
  });

  // --- Watchlist: export / import ------------------------------------------
  const symbolsResult = root.querySelector(".symbols-result");

  root.querySelector(".export-symbols").addEventListener("click", () => {
    downloadText("watchlist.json", exportSymbolsJson());
    showResult(symbolsResult, `✓ File watchlist.json scaricato (${getSymbols().length} strumenti).`, true);
  });

  root.querySelector(".import-symbols").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = ""; // così si può reimportare lo stesso file
    if (!file) return;
    const current = getSymbols().length;
    if (current > 0 && !confirm(`La watchlist attuale (${current} strumenti) verrà sostituita. Continuare?`)) {
      return;
    }
    try {
      const text = await file.text(); // legge il file scelto come testo
      const count = importSymbolsJson(text);
      showResult(symbolsResult, `✓ Importati ${count} strumenti.`, true);
    } catch (err) {
      showResult(symbolsResult, "✗ " + err.message + " La watchlist NON è stata modificata.", false);
    }
  });

  // --- Transazioni ----------------------------------------------------------
  const tradesResult = root.querySelector(".trades-result");
  const feesBox = root.querySelector(".include-fees");
  feesBox.checked = getConfig().includeFees !== false;
  feesBox.addEventListener("change", () => {
    setConfig({ includeFees: feesBox.checked });
    notifyTradesChanged(); // PMC da ricalcolare ovunque (grafico, watchlist)
  });

  // Excel: esportazione.
  root.querySelector(".export-excel").addEventListener("click", async event => {
    const btn = event.currentTarget;
    btn.disabled = true;
    showResult(tradesResult, "Preparo il file Excel…", null);
    try {
      await exportExcel(getTrades(), getSymbols(), getConfig().includeFees !== false);
      showResult(tradesResult, `✓ File Excel scaricato (${getTrades().length} transazioni).`, true);
    } catch (err) {
      showResult(tradesResult, "✗ " + err.message, false);
    } finally {
      btn.disabled = false;
    }
  });

  // Excel: importazione → lettura, controllo, anteprima (pannello a parte).
  root.querySelector(".import-excel").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    showResult(tradesResult, "Leggo il file…", null);
    try {
      const sheet = await readExcel(file);
      const parsed = rowsToTrades(sheet.rows, getSymbols(), () => crypto.randomUUID());
      // Gli errori vengono numerati dalla riga di intestazione: li riporto
      // ai numeri di riga veri del foglio.
      const offset = sheet.firstRow - 1;
      parsed.errors = parsed.errors.map(e => e.replace(/^Riga (\d+)/, (m, n) => `Riga ${Number(n) + offset}`));
      showResult(tradesResult, "", null);
      openImportPreview(file.name, sheet.sheet, parsed);
    } catch (err) {
      showResult(tradesResult, "✗ " + err.message, false);
    }
  });

  root.querySelector(".export-trades").addEventListener("click", () => {
    downloadText("trades.json", exportTradesJson());
    showResult(tradesResult, `✓ File trades.json scaricato (${getTrades().length} transazioni).`, true);
  });

  root.querySelector(".import-trades").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    const current = getTrades().length;
    if (current > 0 && !confirm(`Le transazioni attuali (${current}) verranno sostituite. Continuare?`)) {
      return;
    }
    try {
      const count = importTradesJson(await file.text());
      showResult(tradesResult, `✓ Importate ${count} transazioni.`, true);
    } catch (err) {
      showResult(tradesResult, "✗ " + err.message + " Le transazioni NON sono state modificate.", false);
    }
  });
}

/**
 * Pannello di anteprima dell'importazione da Excel: mostra gli errori
 * (se ci sono) oppure il confronto con le transazioni attuali e chiede come
 * applicare il file.
 *
 * @param {string} fileName   Nome del file (solo da mostrare).
 * @param {string} sheetName  Foglio letto.
 * @param {{trades: Array<object>, errors: Array<string>}} parsed  Risultato di rowsToTrades.
 * @returns {void}
 */
function openImportPreview(fileName, sheetName, parsed) {
  const body = document.createElement("div");
  body.className = "import-preview";
  const sheet = openSheet({ title: "Importa da Excel", body: body, tall: parsed.errors.length > 0 });
  const head = `<p class="hint">${escapeHtml(fileName)} · foglio "${escapeHtml(sheetName)}"</p>`;

  if (parsed.errors.length > 0) {
    // Con errori non si importa nulla: meglio correggere il file e riprovare.
    const shown = parsed.errors.slice(0, 30);
    body.innerHTML = head + `
      <p class="error-title">✗ ${parsed.errors.length} ${parsed.errors.length === 1 ? "riga non valida" : "righe non valide"}:
         correggi il file e riprova. Nulla è stato importato.</p>
      <ul class="import-errors">${shown.map(e => `<li>${escapeHtml(e)}</li>`).join("")}</ul>
      ${parsed.errors.length > shown.length ? `<p class="hint">… e altre ${parsed.errors.length - shown.length}.</p>` : ""}`;
    return;
  }

  const diff = diffTrades(parsed.trades, getTrades(), parsed.generatedIds);
  // I probabili doppioni non si importano.
  const dupIds = new Set(diff.duplicates.map(t => t.id));
  const toImport = parsed.trades.filter(t => !dupIds.has(t.id));
  body.innerHTML = head + `
    <dl class="position-summary">
      <dt>Transazioni nel file</dt><dd>${parsed.trades.length}</dd>
      <dt>Nuove</dt><dd>${diff.added.length}</dd>
      <dt>Modificate</dt><dd>${diff.changed.length}</dd>
      <dt>Invariate</dt><dd>${diff.unchanged.length}</dd>
      ${diff.duplicates.length ? `<dt>Probabili doppioni (saltati)</dt><dd>${diff.duplicates.length}</dd>` : ""}
      <dt>In Wickmark ma non nel file</dt><dd>${diff.missing.length}</dd>
    </dl>
    <p class="hint missing-hint"></p>
    <p class="result import-result" role="status"></p>
    <div class="row import-actions"></div>`;

  const actions = body.querySelector(".import-actions");
  const result = body.querySelector(".import-result");
  const nothingToDo = diff.added.length === 0 && diff.changed.length === 0 && diff.missing.length === 0;

  /**
   * Applica l'importazione.
   * @param {boolean} removeMissing  true = elimina anche le transazioni non presenti nel file.
   */
  const apply = removeMissing => {
    const fileIds = new Set(toImport.map(t => t.id));
    const missingIds = new Set(diff.missing.map(t => t.id));
    // Tengo le transazioni attuali che il file non sostituisce (tranne quelle
    // "mancanti", se l'utente ha scelto di eliminarle).
    const kept = getTrades().filter(t => !fileIds.has(t.id) && !(removeMissing && missingIds.has(t.id)));
    try {
      replaceTrades(kept.concat(toImport));
      sheet.close();
      // n === 1 ? singolare : plurale (es. "1 nuova", "3 nuove").
      const word = (n, one, many) => `${n} ${n === 1 ? one : many}`;
      const parts = [word(diff.added.length, "nuova", "nuove"), word(diff.changed.length, "modificata", "modificate")];
      if (removeMissing && diff.missing.length) parts.push(word(diff.missing.length, "eliminata", "eliminate"));
      showToast("Importazione completata: " + parts.join(", "));
    } catch (err) {
      result.className = "result error";
      result.textContent = "✗ " + err.message + " Nulla è stato importato.";
    }
  };

  const addButton = (text, cls, handler) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn " + cls;
    b.textContent = text;
    b.addEventListener("click", handler);
    actions.appendChild(b);
  };

  if (nothingToDo) {
    body.querySelector(".missing-hint").textContent = "Il file coincide con i dati attuali: non c'è nulla da importare.";
    addButton("Chiudi", "", () => sheet.close());
  } else if (diff.missing.length > 0) {
    const one = diff.missing.length === 1;
    body.querySelector(".missing-hint").textContent = (one
      ? "1 transazione presente in Wickmark non è nel file. Puoi eliminarla"
      : `${diff.missing.length} transazioni presenti in Wickmark non sono nel file. Puoi eliminarle`) +
      " (il file diventa l'elenco completo) oppure " + (one ? "tenerla" : "tenerle") +
      " e importare solo nuove e modificate.";
    addButton(one ? "Importa e tienila" : "Importa e tienile", "btn-primary", () => apply(false));
    addButton(one ? "Importa ed eliminala" : `Importa ed elimina le ${diff.missing.length}`, "btn-danger", () => {
      if (confirm(one ? "Eliminare la transazione non presente nel file?"
        : `Eliminare ${diff.missing.length} transazioni non presenti nel file?`)) apply(true);
    });
  } else {
    addButton("Importa", "btn-primary", () => apply(false));
  }
}

/**
 * Fa "scaricare" al browser un file creato dal programma.
 * Il testo viene messo in un Blob (un file in memoria); poi si crea un link
 * temporaneo che punta lì e lo si "clicca".
 *
 * @param {string} fileName  Nome del file proposto.
 * @param {string} text      Contenuto.
 * @returns {void}
 */
function downloadText(fileName, text) {
  const blob = new Blob([text], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(link.href); // libero la memoria
}

/**
 * Mostra l'esito di una transazione, colorato.
 *
 * @param {HTMLElement}  el    Paragrafo dove scrivere.
 * @param {string}       text  Messaggio.
 * @param {boolean|null} ok    true = verde, false = rosso, null = neutro.
 * @returns {void}
 */
function showResult(el, text, ok) {
  el.textContent = text;
  el.classList.toggle("ok", ok === true);
  el.classList.toggle("error", ok === false);
}
