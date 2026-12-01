/**
 * ============================================================================
 *  ui-chart.js — la vista "Grafico"
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Costruisce la schermata del grafico: casella del simbolo, pulsanti dei
 *  timeframe (1H 4H 1D 1W), barra delle informazioni (nome, borsa, valuta,
 *  apertura/massimo/minimo/chiusura della candela sotto il dito) e il grafico.
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  - app.js chiama renderChartView() quando l'indirizzo è "#/chart?...";
 *  - i dati arrivano da api-market.js, il disegno lo fa chart.js;
 *  - l'ultimo timeframe e l'ultimo simbolo si salvano con config.js.
 *
 *  L'indirizzo della pagina descrive cosa mostrare, per esempio:
 *    #/chart?symbol=SXR8.DE
 *    #/chart?symbol=0P0.DE&gapfill=GLXY&gapfx=EURUSD=X   (con tappabuchi)
 *    #/chart?symbol=COIN&fx=EURUSD=X                     (convertito in EUR)
 *  Così ogni grafico ha un suo link, che si può salvare nei preferiti.
 * ============================================================================
 */

import { getConfig, setConfig } from "./config.js";
import { getChart, TIMEFRAMES, MarketError } from "./api-market.js";
import { WickChart } from "./chart.js";
import { formatNumber, formatPercent, formatDate, currencySymbol } from "./format.js";

/**
 * Disegna la vista del grafico dentro un contenitore.
 *
 * @param {HTMLElement}     root    Il contenitore della vista (<main id="view">).
 * @param {URLSearchParams} params  Parametri dell'indirizzo (symbol, fx, gapfill, gapfx).
 * @returns {function(): void} Funzione di "pulizia" che app.js chiama quando si
 *          cambia vista (distrugge il grafico e libera la memoria).
 */
export function renderChartView(root, params) {
  // --- 1. Cosa mostrare ------------------------------------------------------
  // Se l'indirizzo non indica un simbolo, riapro l'ultimo grafico visto.
  const config = getConfig();
  let request = readRequest(params);
  if (!request && config.lastChart) {
    request = config.lastChart;
  }
  let timeframe = TIMEFRAMES[config.timeframe] ? config.timeframe : "1D";

  // --- 2. Struttura HTML della vista ------------------------------------------
  // I "template literal" (testo fra apici inversi `...`) possono andare a capo
  // e contenere espressioni ${...}. Paragone C#: come le stringhe $@"...".
  root.innerHTML = `
    <section class="chart-view">
      <div class="toolbar">
        <form class="symbol-form" autocomplete="off">
          <input name="symbol" type="text" inputmode="text" autocapitalize="characters"
                 spellcheck="false" placeholder="Simbolo Yahoo"
                 aria-label="Simbolo Yahoo">
          <button type="submit" class="btn">Apri</button>
        </form>
        <div class="tf-group" role="group" aria-label="Timeframe">
          ${Object.keys(TIMEFRAMES).map(tf =>
            `<button type="button" class="tf-btn" data-tf="${tf}">${tf}</button>`).join("")}
        </div>
      </div>
      <div class="infobar">
        <div class="info-title">
          <strong class="info-symbol"></strong>
          <span class="info-name"></span>
        </div>
        <div class="info-meta"></div>
        <div class="info-ohlc"></div>
      </div>
      <div class="chart-wrap">
        <div class="chart"></div>
        <div class="chart-message" hidden></div>
      </div>
    </section>`;

  // querySelector trova il primo elemento che corrisponde a un selettore CSS
  // (come document.getElementById, ma più flessibile).
  const form = root.querySelector(".symbol-form");
  const input = form.querySelector("input");
  const tfButtons = root.querySelectorAll(".tf-btn");
  const elSymbol = root.querySelector(".info-symbol");
  const elName = root.querySelector(".info-name");
  const elMeta = root.querySelector(".info-meta");
  const elOhlc = root.querySelector(".info-ohlc");
  const elMessage = root.querySelector(".chart-message");

  let lastData = null;   // ultimi dati ricevuti
  let loadCounter = 0;   // per ignorare risposte "vecchie" (vedi load())

  const chart = new WickChart(root.querySelector(".chart"), {
    // Quando il dito passa su una candela mostro i suoi valori; quando esce
    // dal grafico torno a mostrare l'ultima candela.
    onHover: candle => showOhlc(candle),
  });

  // --- 3. Eventi ---------------------------------------------------------------
  // addEventListener collega una funzione a un evento (come "+=" in C#).
  form.addEventListener("submit", event => {
    event.preventDefault(); // impedisce al form di ricaricare la pagina
    const symbol = input.value.trim().toUpperCase();
    if (!symbol) return;
    // Cambio l'indirizzo: app.js se ne accorge e ridisegna la vista.
    location.hash = "#/chart?symbol=" + encodeURIComponent(symbol);
  });

  tfButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      timeframe = btn.dataset.tf; // dataset legge gli attributi data-... (qui data-tf)
      setConfig({ timeframe: timeframe });
      load();
    });
  });

  // --- 4. Primo caricamento ---------------------------------------------------
  if (request) {
    input.value = request.symbol;
    load();
  } else {
    showMessage("Scrivi un simbolo Yahoo e premi “Apri”.\nEsempi: SXR8.DE, BTC-EUR, 1QZ.DE");
    updateTfButtons();
  }

  /**
   * Scarica e mostra i dati per il simbolo e il timeframe correnti.
   *
   * @returns {Promise<void>}
   */
  async function load() {
    updateTfButtons();
    // Se l'utente cambia timeframe velocemente partono più richieste: con
    // questo contatore teniamo solo la risposta dell'ULTIMA, altrimenti una
    // risposta lenta arrivata dopo potrebbe sovrascrivere quella giusta.
    const myLoad = ++loadCounter;
    showMessage("Caricamento…", true);
    try {
      const data = await getChart({ ...request, timeframe: timeframe });
      if (myLoad !== loadCounter) return; // nel frattempo è partita un'altra richiesta

      if (data.candles.length === 0) {
        showMessage(`Nessuna candela per ${request.symbol} in ${timeframe}.`);
        return;
      }
      lastData = data;
      hideMessage();
      chart.show(data);
      showInfo(data);
      showOhlc(null);
      setConfig({ lastChart: request }); // la prossima volta riapro questo grafico
    } catch (err) {
      if (myLoad !== loadCounter) return;
      // Gli errori previsti (MarketError) hanno già un messaggio chiaro.
      const text = err instanceof MarketError ? err.message : "Errore imprevisto: " + err.message;
      console.error(err);
      showMessage(text, false, err.code === "no_worker");
    }
  }

  /** Evidenzia il pulsante del timeframe attivo. @returns {void} */
  function updateTfButtons() {
    tfButtons.forEach(btn => btn.classList.toggle("active", btn.dataset.tf === timeframe));
  }

  /**
   * Compila la barra delle informazioni (nome, borsa, valuta, avvisi).
   *
   * @param {object} data  Risposta di getChart().
   * @returns {void}
   */
  function showInfo(data) {
    elSymbol.textContent = data.symbol;
    elName.textContent = data.name || "";

    // Pezzi di testo e "badge" (etichette colorate) da mettere nella riga.
    const parts = [escapeHtml(data.exchangeName || data.exchange || ""), escapeHtml(data.currency || "")];
    if (data.converted) {
      parts.push(`<span class="badge badge-fx" title="Prezzi convertiti con il cambio ${escapeHtml(data.fx)}">` +
        `${escapeHtml(data.originalCurrency)}→EUR</span>`);
    }
    if (data.gapFill && data.primaryFrom != null && data.gapFill.count > 0) {
      const g = data.gapFill;
      const fxText = g.fx ? ` ${escapeHtml(g.originalCurrency)}→EUR` : "";
      // Ultima candela del tappabuchi: quella subito prima della prima principale.
      const firstMain = data.candles.findIndex(c => c.time >= data.primaryFrom);
      const lastGap = data.candles[firstMain - 1];
      parts.push(`<span class="badge badge-gap" title="Fino a questa data le candele (sbiadite) sono di ${escapeHtml(g.symbol)}">` +
        `fino al ${formatDate(lastGap.time)}: ${escapeHtml(g.symbol)}${fxText}</span>`);
    } else if (data.firstTradeDate && isRecent(data.firstTradeDate)) {
      // Storico breve senza tappabuchi: avviso lieve (§4.2 B).
      parts.push(`<span class="badge badge-info" title="Prima di questa data Yahoo non ha candele per ${escapeHtml(data.symbol)}">` +
        `storico dal ${formatDate(data.firstTradeDate)}</span>`);
    }
    if (data.gapFillError) {
      parts.push(`<span class="badge badge-warn" title="${escapeHtml(data.gapFillError.message)}">tappabuchi non disponibile</span>`);
    }
    elMeta.innerHTML = parts.filter(p => p).join(" · ");
  }

  /**
   * Mostra apertura, massimo, minimo, chiusura e variazione di una candela.
   * Se candle è null mostra l'ultima candela disponibile.
   *
   * @param {object|null} candle  Candela originale (orario UTC) oppure null.
   * @returns {void}
   */
  function showOhlc(candle) {
    if (!lastData || lastData.candles.length === 0) {
      elOhlc.textContent = "";
      return;
    }
    const list = lastData.candles;
    const c = candle || list[list.length - 1];
    const d = typeof lastData.priceHint === "number" ? lastData.priceHint : 2;

    // Variazione rispetto alla chiusura della candela precedente.
    const index = list.indexOf(c);
    const prev = index > 0 ? list[index - 1] : null;
    const change = prev ? (c.close - prev.close) / prev.close * 100 : null;
    const cls = c.close >= c.open ? "up" : "down";
    const cur = currencySymbol(lastData.currency);

    elOhlc.innerHTML =
      `<span>A <b class="${cls}">${formatNumber(c.open, d)}</b></span>` +
      `<span>M <b class="${cls}">${formatNumber(c.high, d)}</b></span>` +
      `<span>m <b class="${cls}">${formatNumber(c.low, d)}</b></span>` +
      `<span>C <b class="${cls}">${formatNumber(c.close, d)} ${escapeHtml(cur)}</b></span>` +
      (change == null ? "" : `<span class="${change >= 0 ? "up" : "down"}">${formatPercent(change)}</span>`);
  }

  /**
   * Mostra un messaggio sopra il grafico (caricamento, errore, istruzioni).
   *
   * @param {string}  text          Testo (gli "a capo" \n vengono rispettati).
   * @param {boolean} [soft]        true = messaggio leggero (es. "Caricamento…")
   *                                che lascia intravedere il grafico sotto.
   * @param {boolean} [linkSettings] true = aggiunge il link alle impostazioni.
   * @returns {void}
   */
  function showMessage(text, soft, linkSettings) {
    elMessage.hidden = false;
    elMessage.classList.toggle("soft", !!soft); // "!!" trasforma qualsiasi valore in true/false
    elMessage.textContent = text;
    if (linkSettings) {
      const a = document.createElement("a");
      a.href = "#/settings";
      a.className = "btn";
      a.textContent = "Apri le impostazioni";
      elMessage.appendChild(document.createElement("br"));
      elMessage.appendChild(a);
    }
  }

  /** Nasconde il messaggio sopra il grafico. @returns {void} */
  function hideMessage() {
    elMessage.hidden = true;
  }

  // La funzione restituita viene chiamata da app.js quando si lascia la vista.
  return () => {
    loadCounter++;     // eventuali risposte in arrivo verranno ignorate
    chart.destroy();
  };
}

/**
 * Legge dai parametri dell'indirizzo cosa mostrare.
 *
 * @param {URLSearchParams} params
 * @returns {object|null} { symbol, fx, gapfill, gapfx } oppure null se manca il simbolo.
 */
function readRequest(params) {
  const symbol = (params.get("symbol") || "").trim().toUpperCase();
  if (!symbol) return null;
  const req = { symbol: symbol };
  // Copio solo i parametri presenti (gli altri restano assenti, non vuoti).
  for (const key of ["fx", "gapfill", "gapfx"]) {
    const value = (params.get(key) || "").trim().toUpperCase();
    if (value) req[key] = value;
  }
  return req;
}

/**
 * Dice se una data (secondi Unix) è negli ultimi 2 anni: in quel caso lo
 * storico è "breve" e lo segnaliamo all'utente.
 *
 * @param {number} unixSeconds
 * @returns {boolean}
 */
function isRecent(unixSeconds) {
  const twoYears = 2 * 365 * 86400;
  return Date.now() / 1000 - unixSeconds < twoYears;
}

/**
 * Rende sicuro un testo prima di inserirlo come HTML: trasforma i caratteri
 * speciali (< > & " ') nei loro codici, così un nome strano ricevuto da Yahoo
 * non può "iniettare" codice nella pagina.
 *
 * @param {*} value  Valore da mostrare.
 * @returns {string} Testo sicuro.
 */
export function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
