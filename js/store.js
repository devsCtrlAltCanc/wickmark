/**
 * ============================================================================
 *  store.js — i dati dell'utente: watchlist (symbols.json)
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
 *  Per ora (milestone 3) i dati stanno solo nel localStorage di questo
 *  dispositivo. Alla milestone 5 verranno sincronizzati con il repo privato
 *  wickmark-data su GitHub; alla 4 qui arriveranno anche le operazioni.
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
  return doc.symbols[index];
}

/**
 * Toglie uno strumento dalla watchlist.
 * (Alla milestone 4: le operazioni registrate su questo strumento NON vengono
 *  cancellate; se lo si riaggiunge con lo stesso id ricompaiono.)
 *
 * @param {string} id
 * @returns {void}
 */
export function removeSymbol(id) {
  const doc = readDoc();
  doc.symbols = doc.symbols.filter(s => s.id !== id);
  writeDoc(doc);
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
  return doc.symbols.length;
}
