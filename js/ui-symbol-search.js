/**
 * ============================================================================
 *  ui-symbol-search.js — ricerca dei simboli e aggiunta alla watchlist
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Apre un pannello con una casella di ricerca, come la "Ricerca simboli" di
 *  TradingView. Si scrive un ticker, un nome o un ISIN; per ogni risultato:
 *    - tocco sulla riga → apre il grafico di quel simbolo;
 *    - tocco su "+"     → lo aggiunge alla watchlist (✓ = già presente).
 *  Se lo strumento aggiunto ha uno storico corto, si apre subito la sua scheda
 *  per scegliere lo "storico integrativo" (§4.2 B del brief).
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  - aperto da ui-chart.js (tocco sul simbolo) e ui-watchlist.js (pulsante +);
 *  - cerca con api-market.searchSymbols(), salva con store.addSymbol();
 *  - apre la scheda strumento di ui-symbol-sheet.js.
 * ============================================================================
 */

import { searchSymbols, getSymbolInfo, MarketError } from "./api-market.js";
import { addSymbol, findByYahoo, removeSymbol } from "./store.js";
import { openSheet, showToast } from "./ui-sheet.js";
import { openSymbolSheet, isShortHistory } from "./ui-symbol-sheet.js";
import { escapeHtml } from "./format.js";

/** Attesa dopo l'ultimo tasto premuto prima di cercare (millisecondi). */
const SEARCH_DELAY_MS = 350;

/** Formato di un codice ISIN: 2 lettere, 9 caratteri, 1 cifra di controllo. */
const ISIN_REGEX = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;

/**
 * Apre il pannello di ricerca.
 *
 * @param {string} [initialQuery]  Testo con cui precompilare la ricerca.
 * @returns {void}
 */
export function openSymbolSearch(initialQuery) {
  const body = document.createElement("div");
  body.className = "search";
  body.innerHTML = `
    <input type="search" class="search-input" placeholder="Ticker, nome o ISIN"
           autocapitalize="characters" spellcheck="false" aria-label="Cerca simbolo">
    <p class="hint">
      Azioni USA quotate su Xetra: conviene cercare il <b>ticker tedesco</b> (es. 1QZ),
      perché con l'ISIN Yahoo di solito non mostra la quotazione Xetra.
    </p>
    <ul class="search-results"></ul>`;

  const input = body.querySelector(".search-input");
  const list = body.querySelector(".search-results");
  const sheet = openSheet({ title: "Cerca simbolo", body: body, tall: true });

  let timer = null;   // timer dell'attesa fra un tasto e la ricerca
  let counter = 0;    // per ignorare risposte arrivate fuori ordine
  let lastQuery = "";

  // "input" scatta a ogni carattere digitato. Non cerco subito: aspetto che
  // l'utente smetta di scrivere per SEARCH_DELAY_MS ("debounce"), così non
  // parte una richiesta per ogni lettera.
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(runSearch, SEARCH_DELAY_MS);
  });

  input.value = initialQuery || "";
  input.focus();
  if (input.value) runSearch();

  /**
   * Esegue la ricerca con il testo attuale e mostra i risultati.
   * @returns {Promise<void>}
   */
  async function runSearch() {
    const q = input.value.trim();
    lastQuery = q;
    if (q.length < 1) {
      list.innerHTML = "";
      return;
    }
    const my = ++counter;
    list.innerHTML = `<li class="search-status">Ricerca…</li>`;
    try {
      const results = await searchSymbols(q);
      if (my !== counter) return;
      renderResults(results);
    } catch (err) {
      if (my !== counter) return;
      list.innerHTML = `<li class="search-status error">${escapeHtml(err.message)}</li>`;
    }
  }

  /**
   * Disegna l'elenco dei risultati.
   * @param {Array<object>} results
   * @returns {void}
   */
  function renderResults(results) {
    list.innerHTML = "";
    if (results.length === 0) {
      list.innerHTML = `<li class="search-status">Nessun risultato.</li>`;
      return;
    }
    for (const r of results) {
      const li = document.createElement("li");
      li.className = "search-row";
      li.innerHTML = `
        <button type="button" class="search-open">
          <span class="search-symbol">${escapeHtml(r.symbol)}</span>
          <span class="search-name">${escapeHtml(r.name || "")}</span>
          <span class="search-meta">${escapeHtml([r.exchangeName, r.typeName].filter(x => x).join(" · "))}</span>
        </button>
        <button type="button" class="icon-btn search-add"></button>`;
      const addBtn = li.querySelector(".search-add");
      updateAddButton(addBtn, r.symbol);

      li.querySelector(".search-open").addEventListener("click", () => {
        location.hash = "#/chart?symbol=" + encodeURIComponent(r.symbol);
      });
      addBtn.addEventListener("click", () => toggleWatchlist(r, addBtn));
      list.appendChild(li);
    }
  }

  /**
   * Aggiunge o toglie un risultato dalla watchlist.
   *
   * @param {object}      r    Risultato della ricerca.
   * @param {HTMLElement} btn  Il pulsante +/✓ da aggiornare.
   * @returns {Promise<void>}
   */
  async function toggleWatchlist(r, btn) {
    const existing = findByYahoo(r.symbol);
    if (existing) {
      removeSymbol(existing.id);
      updateAddButton(btn, r.symbol);
      showToast(`${existing.id} tolto dalla watchlist`);
      return;
    }
    btn.disabled = true;
    try {
      const entry = await addFromSearchResult(r, ISIN_REGEX.test(lastQuery.toUpperCase()) ? lastQuery.toUpperCase() : null);
      updateAddButton(btn, r.symbol);
      if (entry.shortHistory) {
        // Storico corto: apro subito la scheda per scegliere lo storico integrativo.
        sheet.close();
        openSymbolSheet(entry.id, { preselectBest: true });
      } else {
        showToast(`${entry.id} aggiunto alla watchlist`);
      }
    } catch (err) {
      showToast(err instanceof MarketError ? err.message : "Errore: " + err.message);
    } finally {
      // "finally" viene eseguito sempre, sia dopo try sia dopo catch (come in C#).
      btn.disabled = false;
    }
  }
}

/**
 * Aggiorna l'aspetto del pulsante +/✓ di un risultato.
 *
 * @param {HTMLElement} btn
 * @param {string}      symbol  Simbolo Yahoo.
 * @returns {void}
 */
function updateAddButton(btn, symbol) {
  const inList = !!findByYahoo(symbol);
  btn.textContent = inList ? "✓" : "+";
  btn.classList.toggle("in-list", inList);
  btn.setAttribute("aria-label", inList ? "Togli dalla watchlist" : "Aggiungi alla watchlist");
  btn.title = btn.getAttribute("aria-label");
}

/**
 * Crea la voce di symbols.json per un risultato di ricerca e la salva.
 * Chiede al Worker valuta, borsa e inizio dello storico.
 *
 * @param {object}      r     Risultato della ricerca.
 * @param {string|null} isin  ISIN cercato dall'utente, se la ricerca era per ISIN.
 * @returns {Promise<object>} La voce salvata, con in più shortHistory (true/false).
 */
export async function addFromSearchResult(r, isin) {
  const info = await getSymbolInfo(r.symbol);
  const entry = addSymbol({
    name: r.name || info.name,
    isin: isin,
    yahoo: info.symbol || r.symbol,
    currency: info.currency,
    exchange: info.exchangeName || r.exchangeName,
    type: mapYahooType(r.type),
    gapFill: null,
  });
  return { ...entry, shortHistory: isShortHistory(info.firstTradeDate) };
}

/**
 * Converte il tipo di Yahoo nel tipo di symbols.json (§6.1).
 *
 * @param {string|null} yahooType  Es. "EQUITY", "ETF", "CRYPTOCURRENCY".
 * @returns {string} crypto | stock | etf | etc | commodity
 */
function mapYahooType(yahooType) {
  // "switch" funziona come in C#.
  switch (yahooType) {
    case "CRYPTOCURRENCY": return "crypto";
    case "ETF":
    case "MUTUALFUND": return "etf";
    case "FUTURE": return "commodity";
    default: return "stock";
  }
}
