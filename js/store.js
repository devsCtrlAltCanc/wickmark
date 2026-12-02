/**
 * ============================================================================
 *  store.js — i dati dell'utente: watchlist (symbols.json) e transazioni (trades.json)
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Tiene l'elenco degli strumenti della watchlist, nel formato di symbols.json
 *  (§6.1 del brief):
 *
 *    { "version": 1, "symbols": [ { "id": "1QZ", "name": "Coinbase (Xetra)",
 *      "isin": "US19260Q1076", "yahoo": "1QZ.DE", "currency": "EUR",
 *      "exchange": "Xetra", "type": "stock", "gapFill": null } ] }
 *
 *  L'ordine dell'array è l'ordine in cui le righe compaiono nella watchlist.
 *  gapFill = "storico integrativo" scelto dall'utente, es. { "yahoo": "GLXY", "fx": "EURUSD=X" }.
 *
 *  Le TRANSAZIONI hanno il formato di trades.json (§6.2 del brief):
 *
 *    { "version": 1, "trades": [ { "id": "uuid", "symbol": "1QZ", "side": "buy",
 *      "datetime": "2026-11-20T15:32:00+01:00", "qty": 5, "price": 212.40,
 *      "fees": 1.00, "currency": "EUR", "note": "..." } ] }
 *
 *  "symbol" è l'id dello strumento nella watchlist (symbols[].id).
 *
 *  I dati stanno nel localStorage del dispositivo (così l'app funziona anche
 *  senza rete) e, se configurata, vengono sincronizzati con il repository
 *  privato su GitHub: ogni modifica viene anche registrata nella coda di
 *  sync-queue.js (recordChange) e poi inviata da sync.js.
 *
 *  AVVISARE GLI ALTRI MODULI DEI CAMBIAMENTI
 *  -----------------------------------------
 *  Quando la watchlist cambia (aggiunta, rimozione, storico integrativo modificato)
 *  questo modulo "lancia" l'evento "wickmark:symbols-changed" sulla finestra.
 *  Chi deve aggiornarsi (watchlist, grafico) lo ascolta con
 *      window.addEventListener("wickmark:symbols-changed", funzione)
 *  Paragone C#: è un evento pubblico a cui gli altri si iscrivono con "+=".
 * ============================================================================
 */

import { computePosition } from "./pmc.js";
import { getConfig } from "./config.js";
import { recordChange } from "./sync-queue.js";

/** Chiave del localStorage che contiene symbols.json. */
const SYMBOLS_KEY = "wickmark.symbols";

/** Nome dell'evento lanciato a ogni modifica della watchlist. */
export const SYMBOLS_CHANGED = "wickmark:symbols-changed";

/** Tipi di strumento ammessi (§6.1). */
export const SYMBOL_TYPES = ["crypto", "stock", "etf", "etc", "commodity"];

/**
 * Legge il documento symbols.json dal localStorage.
 *
 * @returns {{version: number, symbols: Array<object>}}
 */
function readDoc() {
  try {
    const text = localStorage.getItem(SYMBOLS_KEY);
    if (text) {
      const doc = JSON.parse(text);
      if (doc && Array.isArray(doc.symbols)) {
        return doc;
      }
    }
  } catch (e) {
    console.warn("symbols.json locale illeggibile: riparto da una watchlist vuota", e);
  }
  return { version: 1, symbols: [] };
}

/**
 * Salva il documento e avvisa gli altri moduli.
 *
 * @param {{version: number, symbols: Array<object>}} doc
 * @returns {void}
 */
function writeDoc(doc) {
  localStorage.setItem(SYMBOLS_KEY, JSON.stringify(doc));
  // CustomEvent = evento con un nome scelto da noi. dispatchEvent lo "lancia".
  window.dispatchEvent(new CustomEvent(SYMBOLS_CHANGED));
}

/**
 * Tutti gli strumenti della watchlist, nell'ordine scelto dall'utente.
 *
 * @returns {Array<object>} Una COPIA dell'elenco: modificarla non cambia i
 *          dati salvati (per quello si usano addSymbol, updateSymbol, ...).
 */
export function getSymbols() {
  // structuredClone fa una copia "profonda" (anche degli oggetti annidati).
  return structuredClone(readDoc().symbols);
}

/**
 * Cerca uno strumento per simbolo Yahoo (es. "0P0.DE").
 *
 * @param {string} yahoo
 * @returns {object|null}
 */
export function findByYahoo(yahoo) {
  // find() restituisce il primo elemento che soddisfa la condizione
  // (come FirstOrDefault in LINQ), oppure undefined.
  return getSymbols().find(s => s.yahoo === yahoo) || null;
}

/**
 * Cerca uno strumento per id (il "ticker utente", es. "0P0").
 *
 * @param {string} id
 * @returns {object|null}
 */
export function findById(id) {
  return getSymbols().find(s => s.id === id) || null;
}

/**
 * Aggiunge uno strumento in fondo alla watchlist.
 * Se l'id è già usato ne crea uno unico aggiungendo "-2", "-3", ...
 *
 * @param {object} entry  Strumento nel formato di symbols.json (id facoltativo).
 * @returns {object} Lo strumento salvato (con l'id definitivo).
 */
export function addSymbol(entry) {
  const doc = readDoc();
  const existing = doc.symbols.find(s => s.yahoo === entry.yahoo);
  if (existing) {
    return existing; // già presente: non lo duplico
  }
  const base = entry.id || makeId(entry.yahoo);
  let id = base;
  let n = 2;
  while (doc.symbols.some(s => s.id === id)) {
    id = `${base}-${n}`;
    n++;
  }
  const saved = {
    id: id,
    name: entry.name || entry.yahoo,
    isin: entry.isin || null,
    yahoo: entry.yahoo,
    currency: entry.currency || null,
    exchange: entry.exchange || null,
    type: SYMBOL_TYPES.includes(entry.type) ? entry.type : "stock",
    gapFill: entry.gapFill || null,
  };
  doc.symbols.push(saved);
  writeDoc(doc);
  recordChange("watchlist", { kind: "add", entry: saved });
  return saved;
}

/**
 * Modifica alcuni campi di uno strumento.
 * Esempio: updateSymbol("0P0", { gapFill: { yahoo: "GLXY", fx: "EURUSD=X" } })
 *
 * @param {string} id       Id dello strumento.
 * @param {object} changes  Solo i campi da cambiare.
 * @returns {object|null} Lo strumento aggiornato, o null se non esiste.
 */
export function updateSymbol(id, changes) {
  const doc = readDoc();
  const index = doc.symbols.findIndex(s => s.id === id);
  if (index < 0) return null;
  doc.symbols[index] = { ...doc.symbols[index], ...changes, id: id };
  writeDoc(doc);
  recordChange("watchlist", { kind: "update", id: id, changes: changes });
  return doc.symbols[index];
}

/**
 * Toglie uno strumento dalla watchlist.
 * (Alla milestone 4: le transazioni registrate su questo strumento NON vengono
 *  cancellate; se lo si riaggiunge con lo stesso id ricompaiono.)
 *
 * @param {string} id
 * @returns {void}
 */
export function removeSymbol(id) {
  const doc = readDoc();
  doc.symbols = doc.symbols.filter(s => s.id !== id);
  writeDoc(doc);
  recordChange("watchlist", { kind: "remove", id: id });
}

/**
 * Sposta uno strumento in su (delta = -1) o in giù (delta = +1) nella lista.
 *
 * @param {string} id
 * @param {number} delta  -1 = su, +1 = giù.
 * @returns {void}
 */
export function moveSymbol(id, delta) {
  const doc = readDoc();
  const from = doc.symbols.findIndex(s => s.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= doc.symbols.length) return;
  // splice(indice, quanti) toglie elementi e li restituisce in un array;
  // splice(indice, 0, elemento) inserisce senza togliere nulla.
  const [item] = doc.symbols.splice(from, 1);
  doc.symbols.splice(to, 0, item);
  writeDoc(doc);
  recordChange("watchlist", { kind: "move", id: id, delta: delta });
}

/**
 * Propone un id leggibile a partire dal simbolo Yahoo:
 * "1QZ.DE" → "1QZ", "BTC-EUR" → "BTC-EUR", "GC=F" → "GC=F".
 *
 * @param {string} yahoo
 * @returns {string}
 */
export function makeId(yahoo) {
  const dot = yahoo.indexOf(".");
  return dot > 0 ? yahoo.slice(0, dot) : yahoo;
}

/**
 * Restituisce symbols.json come testo, pronto da salvare in un file.
 *
 * @returns {string} JSON indentato (leggibile).
 */
export function exportSymbolsJson() {
  return JSON.stringify(readDoc(), null, 2);
}

/**
 * Sostituisce la watchlist con il contenuto di un file symbols.json.
 * Controlla che ogni strumento abbia almeno "id" e "yahoo".
 *
 * @param {string} text  Contenuto del file.
 * @returns {number} Numero di strumenti importati.
 * @throws {Error} Se il file non è valido (in quel caso non cambia nulla).
 */
export function importSymbolsJson(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error("Il file non è un JSON valido.");
  }
  if (!doc || !Array.isArray(doc.symbols)) {
    throw new Error("Manca l'elenco \"symbols\".");
  }
  const ids = new Set();
  for (const s of doc.symbols) {
    if (!s || typeof s.id !== "string" || typeof s.yahoo !== "string" || !s.id || !s.yahoo) {
      throw new Error("Ogni strumento deve avere \"id\" e \"yahoo\".");
    }
    if (ids.has(s.id)) {
      throw new Error(`Id ripetuto: ${s.id}`);
    }
    ids.add(s.id);
    if (s.gapFill && typeof s.gapFill.yahoo !== "string") {
      throw new Error(`gapFill non valido per ${s.id}`);
    }
  }
  writeDoc({ version: doc.version || 1, symbols: doc.symbols });
  recordChange("watchlist", { kind: "replaceAll", symbols: doc.symbols });
  return doc.symbols.length;
}


// ===========================================================================
//  TRANSAZIONI (trades.json)
// ===========================================================================

/** Chiave del localStorage che contiene trades.json. */
const TRADES_KEY = "wickmark.trades";

/** Nome dell'evento lanciato a ogni modifica delle transazioni. */
export const TRADES_CHANGED = "wickmark:trades-changed";

/**
 * Legge trades.json dal localStorage.
 *
 * @returns {{version: number, trades: Array<object>}}
 */
function readTradesDoc() {
  try {
    const text = localStorage.getItem(TRADES_KEY);
    if (text) {
      const doc = JSON.parse(text);
      if (doc && Array.isArray(doc.trades)) {
        return doc;
      }
    }
  } catch (e) {
    console.warn("trades.json locale illeggibile", e);
  }
  return { version: 1, trades: [] };
}

/**
 * Salva trades.json e avvisa gli altri moduli.
 *
 * @param {{version: number, trades: Array<object>}} doc
 * @returns {void}
 */
function writeTradesDoc(doc) {
  localStorage.setItem(TRADES_KEY, JSON.stringify(doc));
  window.dispatchEvent(new CustomEvent(TRADES_CHANGED));
}

/**
 * Transazioni registrate, tutte oppure di un solo strumento.
 *
 * @param {string} [symbolId]  Id dello strumento (es. "1QZ"); se assente: tutte.
 * @returns {Array<object>} Copia dell'elenco, nell'ordine di inserimento.
 */
export function getTrades(symbolId) {
  const all = structuredClone(readTradesDoc().trades);
  return symbolId ? all.filter(t => t.symbol === symbolId) : all;
}

/**
 * Posizione attuale di uno strumento (quantità, PMC, utile realizzato...),
 * calcolata con pmc.js rispettando l'opzione "commissioni nel PMC".
 *
 * @param {string} symbolId
 * @returns {object} Risultato di computePosition (vedi pmc.js).
 */
export function getPosition(symbolId) {
  return computePosition(getTrades(symbolId), { includeFees: getConfig().includeFees !== false });
}

/**
 * Salva una transazione nuova (senza id) o modificata (con id).
 *
 * Prima di salvare ricalcola TUTTE le transazioni dello strumento: se con
 * questa modifica una vendita supera la quantità posseduta, lancia un errore
 * (PmcError) e non salva nulla (§6.3: "la transazione non viene salvata").
 *
 * @param {object} trade  Transazione nel formato di trades.json.
 * @returns {object} La transazione salvata (con id).
 * @throws {PmcError} Se la transazione rende incoerente lo storico.
 */
export function saveTrade(trade) {
  const doc = readTradesDoc();
  const saved = { ...trade };
  if (!saved.id) {
    // crypto.randomUUID() genera un identificativo unico (come Guid.NewGuid() in C#).
    saved.id = crypto.randomUUID();
  }
  const others = doc.trades.filter(t => t.id !== saved.id);
  const sameSymbol = others.filter(t => t.symbol === saved.symbol).concat([saved]);
  computePosition(sameSymbol, { includeFees: getConfig().includeFees !== false }); // lancia PmcError se non valida

  const index = doc.trades.findIndex(t => t.id === saved.id);
  if (index >= 0) {
    doc.trades[index] = saved;
  } else {
    doc.trades.push(saved);
  }
  writeTradesDoc(doc);
  recordChange("trades", { kind: "upsert", trade: saved, isNew: index < 0 });
  return saved;
}

/**
 * Elimina una transazione. Anche qui si ricontrolla lo storico: eliminare un
 * acquisto può rendere "scoperta" una vendita successiva.
 *
 * @param {string} id
 * @returns {void}
 * @throws {PmcError} Se senza questa transazione lo storico diventa incoerente.
 */
export function deleteTrade(id) {
  const doc = readTradesDoc();
  const trade = doc.trades.find(t => t.id === id);
  if (!trade) return;
  const remaining = doc.trades.filter(t => t.id !== id);
  computePosition(remaining.filter(t => t.symbol === trade.symbol), { includeFees: getConfig().includeFees !== false });
  doc.trades = remaining;
  writeTradesDoc(doc);
  recordChange("trades", { kind: "delete", id: id, trade: trade });
}

/**
 * Restituisce trades.json come testo, pronto da salvare in un file.
 *
 * @returns {string}
 */
export function exportTradesJson() {
  return JSON.stringify(readTradesDoc(), null, 2);
}

/**
 * Sostituisce TUTTE le transazioni con il contenuto di un file trades.json.
 * Controlla il formato di ogni transazione e, strumento per strumento, che lo
 * storico sia coerente (nessuna vendita oltre la quantità posseduta).
 *
 * @param {string} text  Contenuto del file.
 * @returns {number} Numero di transazioni importate.
 * @throws {Error} Se il file non è valido (in quel caso non cambia nulla).
 */
export function importTradesJson(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error("Il file non è un JSON valido.");
  }
  if (!doc || !Array.isArray(doc.trades)) {
    throw new Error("Manca l'elenco \"trades\".");
  }
  const ids = new Set();
  for (const t of doc.trades) {
    const ok = t && typeof t.id === "string" && typeof t.symbol === "string" &&
      (t.side === "buy" || t.side === "sell") && !Number.isNaN(Date.parse(t.datetime)) &&
      Number(t.qty) > 0 && Number(t.price) > 0;
    if (!ok) {
      throw new Error("Transazione non valida: " + JSON.stringify(t).slice(0, 120));
    }
    if (ids.has(t.id)) throw new Error(`Id ripetuto: ${t.id}`);
    ids.add(t.id);
  }
  // Controllo di coerenza per ogni strumento (lancia PmcError se qualcosa non torna).
  const bySymbol = new Map();
  for (const t of doc.trades) {
    if (!bySymbol.has(t.symbol)) bySymbol.set(t.symbol, []);
    bySymbol.get(t.symbol).push(t);
  }
  for (const [symbol, list] of bySymbol) {
    try {
      computePosition(list, { includeFees: getConfig().includeFees !== false });
    } catch (err) {
      throw new Error(`${symbol}: ${err.message}`);
    }
  }
  writeTradesDoc({ version: doc.version || 1, trades: doc.trades });
  recordChange("trades", { kind: "replaceAll", trades: doc.trades });
  return doc.trades.length;
}

/**
 * Avvisa gli altri moduli che le transazioni vanno ricalcolate anche se non
 * sono cambiate (es. è cambiata l'opzione "commissioni nel PMC").
 *
 * @returns {void}
 */
export function notifyTradesChanged() {
  window.dispatchEvent(new CustomEvent(TRADES_CHANGED));
}

/**
 * Sostituisce l'intero elenco delle transazioni con quello indicato (usato
 * dall'import da Excel dopo l'anteprima). Prima controlla, strumento per
 * strumento, che lo storico sia coerente: se non lo è non cambia nulla.
 *
 * @param {Array<object>} trades  Elenco completo, nel formato di trades.json.
 * @returns {void}
 * @throws {Error} Messaggio "STRUMENTO: ..." se una vendita supera il posseduto.
 */
export function replaceTrades(trades) {
  const bySymbol = new Map();
  for (const t of trades) {
    if (!bySymbol.has(t.symbol)) bySymbol.set(t.symbol, []);
    bySymbol.get(t.symbol).push(t);
  }
  for (const [symbol, list] of bySymbol) {
    try {
      computePosition(list, { includeFees: getConfig().includeFees !== false });
    } catch (err) {
      throw new Error(`${symbol}: ${err.message}`);
    }
  }
  writeTradesDoc({ version: 1, trades: trades });
  recordChange("trades", { kind: "replaceAll", trades: trades });
}

// ===========================================================================
//  ACCESSO PER LA SINCRONIZZAZIONE (usato solo da sync.js)
// ===========================================================================

/**
 * Documento locale completo di un file sincronizzato.
 *
 * @param {"trades"|"watchlist"} file
 * @returns {object} { version, trades } oppure { version, symbols }.
 */
export function getLocalDoc(file) {
  return structuredClone(file === "trades" ? readTradesDoc() : readDoc());
}

/**
 * Sostituisce la copia locale con quella arrivata da GitHub, SENZA
 * registrare una modifica da inviare (altrimenti la rimanderemmo indietro).
 * Lancia comunque l'evento di modifica, così grafico e watchlist si aggiornano.
 *
 * @param {"trades"|"watchlist"} file
 * @param {object}               doc
 * @returns {void}
 */
export function setLocalDocFromSync(file, doc) {
  if (file === "trades") {
    writeTradesDoc({ version: doc.version || 1, trades: Array.isArray(doc.trades) ? doc.trades : [] });
  } else {
    writeDoc({ version: doc.version || 1, symbols: Array.isArray(doc.symbols) ? doc.symbols : [] });
  }
}
