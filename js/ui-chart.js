/**
 * ============================================================================
 *  ui-chart.js — la vista "Grafico"
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Costruisce la schermata del grafico, con la logica di TradingView:
 *    - in alto il SIMBOLO: toccandolo si apre la ricerca per cambiarlo;
 *    - la STELLA aggiunge/toglie il simbolo dalla watchlist;
 *    - "⋯" apre la scheda dello strumento (storico integrativo, posizione, rimozione);
 *    - i pulsanti dei timeframe 1H 4H 1D 1W;
 *    - accanto al simbolo, la variazione del giorno (la stessa della watchlist);
 *    - ogni minuto l'ultima candela, il prezzo e il P/L si aggiornano da soli;
 *    - sotto, le righe con nome, borse e periodi (storico integrativo compreso) e i
 *      valori della candela sotto il dito (apertura, massimo, minimo, chiusura);
 *    - sul PC, a destra, la watchlist (nascondibile con il pulsante in alto a destra);
 *    - le TRANSAZIONI dello strumento: marker sulle candele, linea del PMC,
 *      PMC storico (facoltativo), riga con posizione e P/L, pulsante "+"
 *      per registrare una transazione. Toccando una candela con transazioni si
 *      apre il loro elenco.
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  - app.js chiama renderChartView() quando l'indirizzo è "#/chart?...";
 *  - i dati arrivano da api-market.js, il disegno lo fa chart.js;
 *  - lo storico integrativo di ogni strumento è in symbols.json (store.js);
 *  - l'ultimo timeframe e l'ultimo simbolo si salvano con config.js.
 *
 *  L'indirizzo della pagina dice quale simbolo mostrare:
 *    #/chart?symbol=SXR8.DE
 *  Se il simbolo è nella watchlist, lo storico integrativo viene preso da lì.
 *  Si può anche forzarlo nell'indirizzo (utile per prove):
 *    #/chart?symbol=0P0.DE&gapfill=GLXY&gapfx=EURUSD=X
 *    #/chart?symbol=COIN&fx=EURUSD=X            (titolo USA convertito in EUR)
 * ============================================================================
 */

import { getConfig, setConfig } from "./config.js";
import { getChart, getQuotes, TIMEFRAMES, MarketError } from "./api-market.js";
import { WickChart } from "./chart.js";
import { findByYahoo, removeSymbol, getTrades, SYMBOLS_CHANGED, TRADES_CHANGED } from "./store.js";
import { computePosition, sortTrades, tradeTime } from "./pmc.js";
import { locateInCandles, applyLivePrice } from "./candles.js";
import { openTradeForm, openTradeList } from "./ui-trade-form.js";
import { createWatchlistPanel } from "./ui-watchlist.js";
import { openSymbolSearch, addFromSearchResult } from "./ui-symbol-search.js";
import { openSymbolSheet, isShortHistory } from "./ui-symbol-sheet.js";
import { showToast } from "./ui-sheet.js";
import {
  formatNumber, formatPercent, formatDate, formatQty, formatSigned, currencySymbol, escapeHtml,
} from "./format.js";

/** Ogni quanto riscaricare le candele "in silenzio", come minimo e di norma (ms). */
const RELOAD_MIN_MS = 5 * 60 * 1000;   // se manca una candela (nuova ora, nuovo giorno...)
const RELOAD_MS = 15 * 60 * 1000;      // altrimenti: per massimi e minimi esatti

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
  const fromUrl = readUrlRequest(params);
  const urlRequest = fromUrl || config.lastChart || null;
  let timeframe = TIMEFRAMES[config.timeframe] ? config.timeframe : "1D";
  let request = urlRequest ? resolveRequest(urlRequest) : null;

  // --- 2. Struttura HTML della vista ------------------------------------------
  // I "template literal" (testo fra apici inversi `...`) possono andare a capo
  // e contenere espressioni ${...}. Paragone C#: come le stringhe $@"...".
  root.innerHTML = `
    <section class="chart-view">
      <div class="chart-main">
        <div class="toolbar">
          <button type="button" class="symbol-btn" title="Cambia simbolo">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none"
                 stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
              <circle cx="10.5" cy="10.5" r="6.5"/><line x1="15.5" y1="15.5" x2="21" y2="21"/>
            </svg>
            <span class="symbol-btn-text">Cerca</span>
          </button>
          <button type="button" class="icon-btn star-btn" hidden></button>
          <button type="button" class="icon-btn more-btn" hidden aria-label="Impostazioni dello strumento"
                  title="Impostazioni dello strumento">⋯</button>
          <div class="tf-group" role="group" aria-label="Timeframe">
            ${Object.keys(TIMEFRAMES).map(tf =>
              `<button type="button" class="tf-btn" data-tf="${tf}">${tf}</button>`).join("")}
          </div>
          <!-- Solo PC: mostra/nasconde la watchlist a destra -->
          <button type="button" class="icon-btn side-toggle">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor"
                 stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/>
              <line x1="15" y1="4" x2="15" y2="20"/></svg>
          </button>
        </div>
        <div class="infobar">
          <div class="info-title">
            <strong class="info-symbol"></strong>
            <span class="info-change" title="Variazione rispetto alla chiusura del giorno precedente"></span>
            <span class="info-name"></span>
          </div>
          <div class="info-lines"></div>
          <!-- Riga della posizione: tutta toccabile (apre riepilogo e transazioni);
               a destra l'interruttore del PMC storico (icona a gradini). -->
          <div class="info-position" hidden>
            <button type="button" class="position-btn" title="Riepilogo e transazioni">
              <span class="position-text"></span>
              <svg class="chevron" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none"
                   stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="9 6 15 12 9 18"/></svg>
            </button>
            <button type="button" class="icon-btn pmc-history-btn">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor"
                   stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
                <polyline points="3 18 8 18 8 13 14 13 14 8 21 8"/></svg>
            </button>
          </div>
          <div class="info-warning" hidden></div>
          <div class="info-ohlc"></div>
        </div>
        <div class="chart-wrap">
          <div class="chart"></div>
          <div class="chart-message" hidden></div>
          <!-- Pulsante "+" fisso: nuova transazione su questo strumento -->
          <button type="button" class="fab" aria-label="Nuova transazione" title="Nuova transazione">+</button>
        </div>
      </div>
      <aside class="chart-side"></aside>
    </section>`;

  // querySelector trova il primo elemento che corrisponde a un selettore CSS
  // (come document.getElementById, ma più flessibile).
  const symbolBtn = root.querySelector(".symbol-btn");
  const symbolBtnText = root.querySelector(".symbol-btn-text");
  const starBtn = root.querySelector(".star-btn");
  const moreBtn = root.querySelector(".more-btn");
  const tfButtons = root.querySelectorAll(".tf-btn");
  const elSymbol = root.querySelector(".info-symbol");
  const elChange = root.querySelector(".info-change");
  const elName = root.querySelector(".info-name");
  const elLines = root.querySelector(".info-lines");
  const elOhlc = root.querySelector(".info-ohlc");
  const elMessage = root.querySelector(".chart-message");
  const elPosition = root.querySelector(".info-position");
  const positionBtn = root.querySelector(".position-btn");
  const positionText = root.querySelector(".position-text");
  const historyBtn = root.querySelector(".pmc-history-btn");
  const elWarning = root.querySelector(".info-warning");

  let lastData = null;   // ultimi dati ricevuti
  let lastQuote = null;  // ultima quotazione del simbolo (aggiornata ogni minuto)
  let loadedAt = 0;      // quando sono state chieste le ultime candele (ms)
  let loading = false;   // true = caricamento in corso
  let hovered = null;    // candela sotto il dito/mouse (null = nessuna)
  let loadCounter = 0;   // per ignorare risposte "vecchie" (vedi load())
  let tradesByCandle = new Map(); // indice candela → transazioni di quella candela

  const chart = new WickChart(root.querySelector(".chart"), {
    // Quando il dito passa su una candela mostro i suoi valori; quando esce
    // dal grafico torno a mostrare l'ultima candela.
    onHover: candle => {
      hovered = candle;
      showOhlc(candle);
    },
    // Tocco su una candela con transazioni → elenco di quelle transazioni.
    onCandleClick: index => {
      const list = tradesByCandle.get(index);
      const entry = request && findByYahoo(request.symbol);
      if (!list || !entry) return;
      openTradeList(entry.id, {
        tradeIds: list.map(t => t.id),
        title: `Transazioni del ${formatDate(lastData.candles[index].time)}`,
      });
    },
  });

  // Watchlist a destra (visibile solo su schermi larghi: lo decide il CSS).
  const sidePanel = createWatchlistPanel(root.querySelector(".chart-side"), {
    activeSymbol: request ? request.symbol : null,
    // La watchlist scarica i prezzi ogni minuto (anche sul telefono, dove è
    // nascosta): riuso gli stessi numeri, così le due percentuali coincidono.
    onQuotes: quotes => {
      if (request && quotes.has(request.symbol)) onQuote(quotes.get(request.symbol));
    },
  });

  // --- 3. Eventi ---------------------------------------------------------------
  // addEventListener collega una funzione a un evento (come "+=" in C#).
  symbolBtn.addEventListener("click", () => openSymbolSearch());

  starBtn.addEventListener("click", () => toggleWatchlist());

  moreBtn.addEventListener("click", () => {
    const entry = request && findByYahoo(request.symbol);
    if (entry) openSymbolSheet(entry.id);
  });

  // Mostra/nasconde la watchlist a destra (solo PC). La scelta viene ricordata.
  const view = root.querySelector(".chart-view");
  const sideToggle = root.querySelector(".side-toggle");
  const applySide = hidden => {
    view.classList.toggle("side-hidden", hidden); // il CSS nasconde la colonna
    sideToggle.classList.toggle("active", !hidden);
    sideToggle.title = hidden ? "Mostra la watchlist" : "Nascondi la watchlist";
    sideToggle.setAttribute("aria-label", sideToggle.title);
  };
  applySide(config.sideHidden);
  sideToggle.addEventListener("click", () => {
    const hidden = !view.classList.contains("side-hidden");
    setConfig({ sideHidden: hidden });
    applySide(hidden);
  });

  // Pulsante "+": nuova transazione, con lo strumento del grafico già scelto
  // e l'ultimo prezzo come prezzo proposto.
  root.querySelector(".fab").addEventListener("click", () => {
    const entry = request && findByYahoo(request.symbol);
    openTradeForm({
      symbolId: entry ? entry.id : undefined,
      pendingSymbol: !entry && request && lastData
        ? { symbol: request.symbol, name: lastData.name, exchangeName: lastData.exchangeName, currency: lastData.currency }
        : undefined,
      defaultPrice: currentPrice(),
    });
  });

  // Riga della posizione → riepilogo ed elenco delle transazioni.
  positionBtn.addEventListener("click", () => {
    const entry = request && findByYahoo(request.symbol);
    if (!entry) return;
    openTradeList(entry.id, { lastPrice: currentPrice() });
  });

  // PMC storico acceso/spento (scelta ricordata).
  historyBtn.addEventListener("click", () => {
    setConfig({ showPmcHistory: !getConfig().showPmcHistory });
    showTrades();
  });

  // Transazioni aggiunte, modificate o eliminate → ridisegno marker e PMC.
  const onTradesChanged = () => showTrades();
  window.addEventListener(TRADES_CHANGED, onTradesChanged);

  tfButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      timeframe = btn.dataset.tf; // dataset legge gli attributi data-... (qui data-tf)
      setConfig({ timeframe: timeframe });
      load();
    });
  });

  // Se la watchlist cambia (es. nuovo storico integrativo scelto nella scheda), ricalcolo
  // la richiesta e ricarico il grafico solo se lo storico integrativo è cambiato.
  const onSymbolsChanged = () => {
    if (!urlRequest) return;
    const updated = resolveRequest(urlRequest);
    const changed = updated.gapfill !== request.gapfill || updated.gapfx !== request.gapfx;
    request = updated;
    updateToolbar();
    if (changed) {
      load();
    } else {
      showTrades(); // es. strumento appena aggiunto: ora ha un id per le transazioni
    }
  };
  window.addEventListener(SYMBOLS_CHANGED, onSymbolsChanged);

  // Simbolo NON in watchlist: la sua quotazione la chiedo a parte, ogni minuto.
  const refreshOwnQuote = async () => {
    if (!request || document.hidden || findByYahoo(request.symbol)) return;
    try {
      const quotes = await getQuotes([request.symbol]);
      if (quotes.has(request.symbol)) onQuote(quotes.get(request.symbol));
    } catch (err) {
      // Dato accessorio: se manca, gli errori di rete li segnala già il grafico.
      console.warn("Variazione del giorno non disponibile:", err.message);
    }
  };
  const quoteTimer = setInterval(refreshOwnQuote, 60 * 1000);
  refreshOwnQuote();

  // --- 4. Primo caricamento ---------------------------------------------------
  updateToolbar();
  if (request) {
    load();
  } else {
    updateTfButtons();
    showMessage("Per aprire un simbolo: “Cerca” in alto,\noppure la watchlist.");
  }

  /**
   * Aggiorna simbolo, stella e pulsante "⋯" nella barra in alto.
   * @returns {void}
   */
  function updateToolbar() {
    if (!request) return;
    symbolBtnText.textContent = request.symbol;
    const inList = !!findByYahoo(request.symbol);
    starBtn.hidden = false;
    starBtn.textContent = inList ? "★" : "☆";
    starBtn.classList.toggle("starred", inList);
    starBtn.setAttribute("aria-label", inList ? "Togli dalla watchlist" : "Aggiungi alla watchlist");
    starBtn.title = starBtn.getAttribute("aria-label");
    moreBtn.hidden = !inList;
  }

  /**
   * Aggiunge o toglie il simbolo corrente dalla watchlist (pulsante stella).
   * @returns {Promise<void>}
   */
  async function toggleWatchlist() {
    const existing = findByYahoo(request.symbol);
    if (existing) {
      if (confirm(`Togliere ${existing.id} dalla watchlist?`)) {
        removeSymbol(existing.id);
        showToast(`${existing.id} tolto dalla watchlist`);
      }
      return;
    }
    starBtn.disabled = true;
    try {
      const entry = await addFromSearchResult({
        symbol: request.symbol,
        name: lastData && lastData.name,
        exchangeName: lastData && lastData.exchangeName,
        type: null,
      }, null);
      if (entry.shortHistory) {
        openSymbolSheet(entry.id, { preselectBest: true });
      } else {
        showToast(`${entry.id} aggiunto alla watchlist`);
      }
    } catch (err) {
      showToast(err.message);
    } finally {
      starBtn.disabled = false;
    }
  }

  /**
   * Scarica e mostra i dati per il simbolo e il timeframe correnti.
   *
   * @param {boolean} [silent]  true = aggiornamento automatico: niente messaggi,
   *        zoom e posizione invariati; se fallisce resta il grafico attuale.
   * @returns {Promise<void>}
   */
  async function load(silent) {
    loading = true;
    loadedAt = Date.now();
    updateTfButtons();
    // Se l'utente cambia timeframe velocemente partono più richieste: con
    // questo contatore teniamo solo la risposta dell'ULTIMA, altrimenti una
    // risposta lenta arrivata dopo potrebbe sovrascrivere quella giusta.
    const myLoad = ++loadCounter;
    if (!silent) showMessage("Caricamento…", true);
    try {
      const data = await getChart({ ...request, timeframe: timeframe });
      if (myLoad !== loadCounter) return; // nel frattempo è partita un'altra richiesta

      if (data.candles.length === 0) {
        if (silent) return;
        showMessage(`Nessuna candela per ${request.symbol} in ${timeframe}.`);
        return;
      }
      // Le candele possono avere qualche minuto (cache del Worker): ci porto
      // dentro l'ultimo prezzo già noto.
      applyLivePrice(data, lastQuote, Date.now() / 1000);
      lastData = data;
      hovered = null;
      hideMessage();
      chart.show(data, silent);
      showInfo(data);
      showTrades();
      showOhlc(null);
      setConfig({ lastChart: urlRequest }); // la prossima volta riapro questo grafico
    } catch (err) {
      if (myLoad !== loadCounter) return;
      if (silent) {
        console.warn("Candele non aggiornate:", err.message);
        return;
      }
      // Gli errori previsti (MarketError) hanno già un messaggio chiaro.
      const text = err instanceof MarketError ? err.message : "Errore imprevisto: " + err.message;
      console.error(err);
      showMessage(text, false, err.code === "no_worker");
    } finally {
      if (myLoad === loadCounter) loading = false;
    }
  }

  /**
   * È arrivata una nuova quotazione del simbolo: aggiorno la variazione del
   * giorno, l'ultima candela, il P/L e, quando serve, riscarico le candele.
   *
   * @param {object} q  Quotazione ricevuta da getQuotes().
   * @returns {void}
   */
  function onQuote(q) {
    lastQuote = q;
    showDayChange(q);
    // Durante un caricamento non tocco nulla: ci pensa load() alla fine.
    if (!lastData || loading) return;

    const result = applyLivePrice(lastData, q, Date.now() / 1000);
    if (result === "updated") chart.updateLast();
    if (result === "added") chart.show(lastData, true);
    showTrades();
    showOhlc(hovered);

    const age = Date.now() - loadedAt;
    const incomplete = result === "added" || result === "missing";
    if (age > RELOAD_MS || (incomplete && age > RELOAD_MIN_MS)) load(true);
  }

  /**
   * Ultimo prezzo conosciuto: la quotazione (la stessa della watchlist) se è
   * nella valuta del grafico, altrimenti l'ultima chiusura.
   *
   * @returns {number|null}
   */
  function currentPrice() {
    if (!lastData || lastData.candles.length === 0) return null;
    const usable = lastQuote && lastQuote.price != null && !lastData.converted &&
      lastQuote.currency === lastData.currency;
    return usable ? lastQuote.price : lastData.candles[lastData.candles.length - 1].close;
  }

  /** Evidenzia il pulsante del timeframe attivo. @returns {void} */
  function updateTfButtons() {
    tfButtons.forEach(btn => btn.classList.toggle("active", btn.dataset.tf === timeframe));
  }

  /**
   * Compila le righe informative: nome, poi una riga per ogni "fonte" delle
   * candele con il periodo coperto. Esempio con storico integrativo:
   *    GLXY · NasdaqGS · USD→EUR · dal 16/05/2025 al 30/10/2026
   *    XETRA · EUR · dal 02/11/2026 a oggi
   *
   * @param {object} data  Risposta di getChart().
   * @returns {void}
   */
  function showInfo(data) {
    elSymbol.textContent = data.symbol;
    elName.textContent = data.name || "";
    const weekly = data.interval === "1wk";
    const lines = [];

    const hasGap = data.gapFill && data.primaryFrom != null && data.gapFill.count > 0;
    if (hasGap) {
      const g = data.gapFill;
      const firstMain = data.candles.findIndex(c => c.time >= data.primaryFrom);
      const firstGap = data.candles[0];
      const lastGap = data.candles[firstMain - 1];
      lines.push([
        g.symbol,
        g.exchangeName,
        g.fx ? `${g.originalCurrency}→EUR` : g.originalCurrency,
        periodLabel(firstGap.time, lastGap.time, weekly),
      ]);
      lines.push([
        data.exchangeName || data.exchange,
        currencyLabel(data),
        periodLabel(data.primaryFrom, null, weekly),
      ]);
    } else {
      const parts = [data.exchangeName || data.exchange, currencyLabel(data)];
      if (data.firstTradeDate && isShortHistory(data.firstTradeDate)) {
        parts.push(`storico dal ${formatDate(data.firstTradeDate)}`);
      }
      lines.push(parts);
    }
    if (data.gapFillError) {
      lines.push([`storico integrativo ${request.gapfill} non disponibile: ${data.gapFillError.message}`]);
    }

    // Ogni riga: i pezzi non vuoti uniti da " · ".
    elLines.innerHTML = lines
      .map(parts => `<div>${parts.filter(p => p).map(escapeHtml).join(" · ")}</div>`)
      .join("");
  }

  /**
   * Calcola e disegna tutto ciò che riguarda le transazioni dello strumento:
   * marker, linea del PMC, PMC storico, riga della posizione e avvisi.
   *
   * @returns {void}
   */
  function showTrades() {
    const entry = request && findByYahoo(request.symbol);
    const trades = entry ? getTrades(entry.id) : [];
    tradesByCandle = new Map();
    elWarning.hidden = true;

    if (!lastData || !entry || trades.length === 0) {
      chart.setOverlay(null);
      elPosition.hidden = true;
      return;
    }

    // 1) Posizione e storia del PMC (pmc.js).
    let pos;
    try {
      pos = computePosition(trades, { includeFees: getConfig().includeFees !== false });
    } catch (err) {
      // Non dovrebbe succedere (store.js non salva dati incoerenti), ma se i
      // dati arrivano da un import rovinato lo segnalo invece di bloccarmi.
      chart.setOverlay(null);
      elPosition.hidden = true;
      elWarning.hidden = false;
      elWarning.textContent = "⚠ Transazioni incoerenti: " + err.message;
      return;
    }

    // 2) Ogni transazione → indice della candela che la contiene.
    const candles = lastData.candles;
    const sorted = sortTrades(trades);
    const tzOfCandle = time =>
      (lastData.gapFill && lastData.primaryFrom != null && time < lastData.primaryFrom)
        ? lastData.gapFill.timezone : lastData.timezone;
    const indexes = locateInCandles(candles, sorted.map(tradeTime), lastData.interval, tzOfCandle, lastData.timezone);

    // 3) Raggruppo per candela e per lato: più transazioni nella stessa candela
    //    diventano un solo marker con quantità sommata e prezzo medio (§7.1).
    let outside = 0; // transazioni prima dell'inizio delle candele
    const groups = new Map(); // "indice|lato" → { index, side, qty, amount }
    sorted.forEach((t, i) => {
      const index = indexes[i];
      if (index < 0) {
        outside++;
        return;
      }
      if (!tradesByCandle.has(index)) tradesByCandle.set(index, []);
      tradesByCandle.get(index).push(t);
      const key = index + "|" + t.side;
      const g = groups.get(key) || { index: index, side: t.side, qty: 0, amount: 0 };
      g.qty += Number(t.qty);
      g.amount += Number(t.qty) * Number(t.price);
      groups.set(key, g);
    });
    const decimals = typeof lastData.priceHint === "number" ? lastData.priceHint : 2;
    const markers = [];
    // Pallino al prezzo esatto di ogni singola transazione (dentro la candela).
    sorted.forEach((t, i) => {
      if (indexes[i] >= 0) {
        markers.push({ index: indexes[i], side: t.side, price: Number(t.price) });
      }
    });
    // Una freccia per ogni gruppo (candela + lato), SENZA testo: con acquisti
    // frequenti le scritte si sovrapponevano. Il dettaglio (quantità, prezzo)
    // si vede toccando la candela, che apre l'elenco delle sue transazioni.
    for (const g of groups.values()) {
      // .values() restituisce i valori della Map (come Dictionary.Values in C#).
      markers.push({ index: g.index, side: g.side, text: "" });
    }

    // 4) PMC storico: il PMC in vigore su ogni candela, dalla prima transazione in poi.
    const history = new Array(candles.length).fill(null);
    let stepIndex = 0;
    let current = null;
    const stepIndexes = locateInCandles(candles, pos.steps.map(s => s.time), lastData.interval, tzOfCandle, lastData.timezone);
    for (let i = 0; i < candles.length; i++) {
      // Applico tutte le transazioni che cadono in questa candela (o prima).
      while (stepIndex < pos.steps.length && stepIndexes[stepIndex] <= i) {
        const s = pos.steps[stepIndex];
        current = s.qty > 0 ? s.pmc : null;
        stepIndex++;
      }
      history[i] = current;
    }

    const showHistory = !!getConfig().showPmcHistory;
    chart.setOverlay({
      markers: markers,
      pmc: pos.qty > 0 ? pos.pmc : null,
      history: history,
      showHistory: showHistory,
    });

    // 5) Riga della posizione: quantità, PMC, P/L non realizzato.
    const cur = lastData.currency;
    const last = currentPrice();
    if (pos.qty > 0) {
      const pl = (last - pos.pmc) * pos.qty;
      const plPct = (last / pos.pmc - 1) * 100;
      positionText.innerHTML =
        `${formatQty(pos.qty)} · PMC ${formatNumber(pos.pmc, decimals)} ${escapeHtml(currencySymbol(cur))} · ` +
        `<span class="${pl >= 0 ? "up" : "down"}">${formatSigned(pl, cur)} (${formatPercent(plPct)})</span>`;
    } else {
      positionText.innerHTML = `Posizione chiusa · realizzato <span class="${pos.realized >= 0 ? "up" : "down"}">` +
        `${formatSigned(pos.realized, cur)}</span>`;
    }
    historyBtn.classList.toggle("active", showHistory);
    // aria-pressed: dice ai lettori di schermo se l'interruttore è acceso.
    historyBtn.setAttribute("aria-pressed", String(showHistory));
    historyBtn.title = showHistory ? "Nascondi il PMC storico" : "Mostra il PMC storico";
    historyBtn.setAttribute("aria-label", historyBtn.title);
    elPosition.hidden = false;

    // 6) Avviso forte (§4.2 B): transazioni prima dell'inizio delle candele.
    //    Solo su 1D e 1W, che caricano tutto lo storico: su 1H/4H il periodo
    //    caricato è volutamente limitato (6–12 mesi), quindi non è un problema.
    const fullHistory = lastData.interval === "1d" || lastData.interval === "1wk";
    if (outside > 0 && fullHistory) {
      elWarning.hidden = false;
      elWarning.textContent = `⚠ ${outside} ${outside === 1 ? "transazione è precedente" : "transazioni sono precedenti"} ` +
        `alla prima candela e non ${outside === 1 ? "compare" : "compaiono"} sul grafico` +
        (lastData.gapFill ? "." : ": si può scegliere uno storico integrativo dal pulsante ⋯.");
    }
  }

  /**
   * Mostra accanto al simbolo la variazione del giorno: ultimo prezzo rispetto
   * alla chiusura precedente, qualunque sia il timeframe del grafico.
   *
   * @param {object} q  Quotazione ricevuta da getQuotes().
   * @returns {void}
   */
  function showDayChange(q) {
    const pct = q.changePercent;
    elChange.textContent = pct == null ? "" : formatPercent(pct);
    elChange.className = "info-change " + (pct >= 0 ? "up" : "down");
  }

  /**
   * Mostra apertura, massimo, minimo e chiusura di una candela.
   * Se candle è null mostra l'ultima candela disponibile.
   * La variazione della candela compare solo quando se ne indica una: per
   * l'ultima c'è già la variazione del giorno accanto al simbolo, e due
   * percentuali quasi uguali confondono.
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
    const index = candle ? list.indexOf(c) : -1;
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
      a.href = "#";
      a.dataset.open = "settings"; // app.js apre il pannello delle impostazioni
      a.className = "btn";
      a.textContent = "Impostazioni";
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
    window.removeEventListener(SYMBOLS_CHANGED, onSymbolsChanged);
    window.removeEventListener(TRADES_CHANGED, onTradesChanged);
    clearInterval(quoteTimer);
    sidePanel.destroy();
    chart.destroy();
  };
}

/**
 * Legge dai parametri dell'indirizzo cosa mostrare.
 *
 * @param {URLSearchParams} params
 * @returns {object|null} { symbol, fx?, gapfill?, gapfx? } oppure null se manca il simbolo.
 */
function readUrlRequest(params) {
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
 * Completa la richiesta con lo storico integrativo salvato nella watchlist, se
 * l'indirizzo non ne indica già uno.
 *
 * @param {object} req  Richiesta letta dall'indirizzo.
 * @returns {object} { symbol, fx, gapfill, gapfx } (i campi assenti valgono undefined).
 */
function resolveRequest(req) {
  const result = { ...req };
  if (!req.gapfill) {
    const entry = findByYahoo(req.symbol);
    if (entry && entry.gapFill && entry.gapFill.yahoo) {
      result.gapfill = entry.gapFill.yahoo;
      result.gapfx = entry.gapFill.fx || undefined;
    }
  }
  return result;
}

/**
 * Testo della valuta: "EUR", oppure "EUR (USD→EUR)" se i prezzi sono convertiti.
 *
 * @param {object} data  Risposta di getChart().
 * @returns {string}
 */
function currencyLabel(data) {
  return data.converted ? `${data.originalCurrency}→EUR` : (data.currency || "");
}

/**
 * Testo di un periodo, es. "dal 16/05/2025 al 30/10/2026" oppure
 * "dal 02/11/2026 a oggi". Sul settimanale ogni candela è una settimana:
 * "dalla settimana del 12/05/2025 alla settimana del 26/10/2026".
 *
 * @param {number}      from    Inizio (secondi Unix).
 * @param {number|null} to      Fine (secondi Unix), oppure null = "a oggi".
 * @param {boolean}     weekly  true se il grafico è settimanale.
 * @returns {string}
 */
function periodLabel(from, to, weekly) {
  const start = (weekly ? "dalla settimana del " : "dal ") + formatDate(from);
  if (to == null) {
    return start + " a oggi";
  }
  return start + (weekly ? " alla settimana del " : " al ") + formatDate(to);
}
