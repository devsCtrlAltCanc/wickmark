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
import { exportSymbolsJson, importSymbolsJson, getSymbols } from "./store.js";
import { openSheet } from "./ui-sheet.js";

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
          <button type="submit" class="btn btn-primary">Verifica e salva</button>
        </div>
        <p class="result worker-result" role="status"></p>
      </form>

      <div class="card">
        <h2>Watchlist</h2>
        <div class="row">
          <button type="button" class="btn export-symbols">Esporta watchlist</button>
          <label class="btn import-label">
            Importa watchlist
            <input type="file" accept=".json,application/json" class="import-symbols" hidden>
          </label>
        </div>
        <p class="result symbols-result" role="status"></p>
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
    // Per far "scaricare" un file creato dal programma: lo metto in un Blob
    // (un file in memoria), creo un link temporaneo che punta lì e lo clicco.
    const blob = new Blob([exportSymbolsJson()], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "watchlist.json";
    link.click();
    URL.revokeObjectURL(link.href); // libero la memoria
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
}

/**
 * Mostra l'esito di un'operazione, colorato.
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
