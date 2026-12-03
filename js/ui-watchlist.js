/**
 * ============================================================================
 *  ui-watchlist.js — la watchlist (elenco degli strumenti seguiti)
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Come la watchlist di TradingView: una riga per strumento con ticker, nome,
 *  ultimo prezzo e variazione del giorno. Toccando una riga si apre il grafico.
 *  Il pulsante "+" apre la ricerca per aggiungere nuovi simboli.
 *  Per gli strumenti posseduti compare una terza riga con quantità, PMC e
 *  P/L non realizzato (in valuta e in %), calcolati da pmc.js.
 *
 *  La stessa lista compare in due posti:
 *    - sul telefono, come schermata a sé (#/watchlist), da cui si apre il grafico;
 *    - sul PC, come colonna a destra del grafico (creata da ui-chart.js).
 *  Per questo il "pezzo" riutilizzabile è createWatchlistPanel().
 *
 *  I prezzi si aggiornano ogni 60 secondi finché la lista è visibile.
 * ============================================================================
 */

import { getSymbols, getPosition, SYMBOLS_CHANGED, TRADES_CHANGED } from "./store.js";
import { getQuotes } from "./api-market.js";
import { getWorkerUrl } from "./config.js";
import { openSymbolSearch } from "./ui-symbol-search.js";
import { formatNumber, formatPercent, formatQty, formatSigned, currencySymbol, escapeHtml } from "./format.js";

/** Ogni quanti millisecondi aggiornare i prezzi. */
const REFRESH_MS = 60 * 1000;

/**
 * Vista "Watchlist" a schermo intero (route #/watchlist).
 *
 * @param {HTMLElement} root  Contenitore della vista.
 * @returns {function(): void} Funzione di pulizia.
 */
export function renderWatchlistView(root) {
  const section = document.createElement("section");
  section.className = "watchlist-view";
  root.appendChild(section);
  const panel = createWatchlistPanel(section, { activeSymbol: null });
  return () => panel.destroy();
}

/**
 * Crea la watchlist dentro un contenitore.
 *
 * @param {HTMLElement} container
 * @param {object}      options
 * @param {string|null} options.activeSymbol  Simbolo Yahoo da evidenziare
 *                                            (quello aperto nel grafico).
 * @param {function(Map<string, object>): void} [options.onQuotes]  Chiamata a
 *        ogni aggiornamento dei prezzi: il grafico la usa per mostrare la
 *        stessa variazione della watchlist.
 * @returns {{destroy: function(): void, setActive: function(string): void}}
 */
export function createWatchlistPanel(container, options) {
  let activeSymbol = options.activeSymbol;
  let quotes = new Map(); // ultimi prezzi ricevuti: simbolo → quotazione

  const panel = document.createElement("div");
  panel.className = "watchlist";
  panel.innerHTML = `
    <div class="watchlist-header">
      <h2>Watchlist</h2>
      <button type="button" class="icon-btn watchlist-add" aria-label="Aggiungi simbolo" title="Aggiungi simbolo">+</button>
    </div>
    <div class="watchlist-columns" aria-hidden="true">
      <span>Simbolo</span><span>Ultimo</span><span>Var%</span>
    </div>
    <ul class="watchlist-rows"></ul>
    <p class="watchlist-status"></p>`;
  container.appendChild(panel);

  const rows = panel.querySelector(".watchlist-rows");
  const status = panel.querySelector(".watchlist-status");
  panel.querySelector(".watchlist-add").addEventListener("click", () => openSymbolSearch());

  // Ridisegno quando la watchlist cambia (aggiunte, rimozioni, spostamenti).
  const onChange = () => {
    render();
    refreshQuotes();
  };
  window.addEventListener(SYMBOLS_CHANGED, onChange);
  // Le transazioni cambiano quantità, PMC e P/L: basta ridisegnare.
  const onTrades = () => render();
  window.addEventListener(TRADES_CHANGED, onTrades);

  // setInterval(funzione, ms) ripete la funzione ogni "ms" millisecondi
  // (come un System.Timers.Timer in C#). clearInterval lo ferma.
  const timer = setInterval(refreshQuotes, REFRESH_MS);
  // Tornando sull'app (es. sbloccando il telefono) aggiorno subito, senza
  // aspettare il minuto successivo.
  document.addEventListener("visibilitychange", refreshQuotes);

  render();
  refreshQuotes();

  /**
   * Disegna le righe con i dati disponibili (i prezzi possono arrivare dopo).
   * @returns {void}
   */
  function render() {
    const symbols = getSymbols();
    rows.innerHTML = "";

    if (symbols.length === 0) {
      rows.innerHTML = `
        <li class="watchlist-empty">
          La watchlist è vuota.<br>
          Con <b>+</b> si cerca un simbolo da aggiungere; in alternativa si importa
          una watchlist dalle <a href="#" data-open="settings">impostazioni</a>.
        </li>`;
      return;
    }

    for (const s of symbols) {
      const q = quotes.get(s.yahoo);
      const li = document.createElement("li");
      // <a> invece di un pulsante: è un vero link, quindi funzionano anche
      // "apri in una nuova scheda" e il tasto indietro.
      const a = document.createElement("a");
      a.className = "watchlist-row" + (s.yahoo === activeSymbol ? " active" : "");
      a.href = "#/chart?symbol=" + encodeURIComponent(s.yahoo);

      let price = "–";
      let change = "";
      let changeClass = "";
      if (q && q.price != null) {
        const decimals = q.price >= 1000 ? 2 : q.price >= 1 ? 2 : 4;
        price = formatNumber(q.price, decimals) + " " + currencySymbol(q.currency);
        if (q.changePercent != null) {
          change = formatPercent(q.changePercent);
          changeClass = q.changePercent >= 0 ? "up" : "down";
        }
      }
      a.innerHTML = `
        <span class="wl-main">
          <span class="wl-id">${escapeHtml(s.id)}</span>
          <span class="wl-name">${escapeHtml(s.name || s.yahoo)}</span>
        </span>
        <span class="wl-price">${escapeHtml(price)}</span>
        <span class="wl-change ${changeClass}">${escapeHtml(change)}</span>
        ${positionLine(s, q)}`;
      li.appendChild(a);
      rows.appendChild(li);
    }
  }

  /**
   * Scarica i prezzi aggiornati di tutta la watchlist e ridisegna.
   * @returns {Promise<void>}
   */
  async function refreshQuotes() {
    const symbols = getSymbols();
    // document.hidden = true quando la scheda del browser non è visibile:
    // in quel caso non serve scaricare nulla.
    if (symbols.length === 0 || document.hidden || !getWorkerUrl()) {
      status.textContent = symbols.length > 0 && !getWorkerUrl() ? "Prezzi non disponibili: indirizzo del Worker non impostato." : "";
      return;
    }
    try {
      quotes = await getQuotes(symbols.map(s => s.yahoo));
      status.textContent = "";
      render();
      if (options.onQuotes) options.onQuotes(quotes);
    } catch (err) {
      status.textContent = "Prezzi non aggiornati: " + err.message;
    }
  }

  return {
    destroy() {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshQuotes);
      window.removeEventListener(SYMBOLS_CHANGED, onChange);
      window.removeEventListener(TRADES_CHANGED, onTrades);
      panel.remove();
    },
    setActive(symbol) {
      activeSymbol = symbol;
      render();
    },
  };
}

/**
 * Terza riga di una voce della watchlist: posizione posseduta.
 * Esempio: "5 · PMC 198,35 €        +123,45 €   +12,30%"
 * Vuota se lo strumento non è posseduto.
 *
 * @param {object}      s  Strumento della watchlist.
 * @param {object|null} q  Ultima quotazione (per il P/L), se disponibile.
 * @returns {string} HTML della riga.
 */
function positionLine(s, q) {
  let pos;
  try {
    pos = getPosition(s.id);
  } catch (e) {
    return `<span class="wl-position down">transazioni incoerenti</span>`;
  }
  if (!(pos.qty > 0)) return "";
  const cur = s.currency || (q && q.currency);
  let pl = "";
  let plPct = "";
  let cls = "";
  if (q && q.price != null) {
    const value = (q.price - pos.pmc) * pos.qty;
    pl = formatSigned(value, cur);
    plPct = formatPercent((q.price / pos.pmc - 1) * 100);
    cls = value >= 0 ? "up" : "down";
  }
  return `
    <span class="wl-position">${formatQty(pos.qty)} · PMC ${formatNumber(pos.pmc, 2)} ${escapeHtml(currencySymbol(cur))}</span>
    <span class="wl-pl ${cls}">${escapeHtml(pl)}</span>
    <span class="wl-pl ${cls}">${escapeHtml(plPct)}</span>`;
}
