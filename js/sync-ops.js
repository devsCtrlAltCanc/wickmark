/**
 * ============================================================================
 *  sync-ops.js — le modifiche in coda e come riapplicarle (modulo "puro")
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Quando si modifica qualcosa (si salva una transazione, si aggiunge uno
 *  strumento alla watchlist...), oltre a cambiare la copia locale si mette in
 *  CODA una descrizione della modifica, per esempio:
 *      { kind: "upsert", trade: {...} }      ← salva questa transazione
 *      { kind: "delete", id: "..." }          ← elimina quella con questo id
 *  Al momento di inviare a GitHub, sync.js rilegge il file dal repository e
 *  RIAPPLICA le modifiche in coda sopra quella versione (applyOps). Così, se
 *  un altro dispositivo ha cambiato il file nel frattempo, le modifiche di
 *  entrambi si sommano invece di sovrascriversi.
 *  Paragone: è come un "registro dei comandi" che si può rieseguire.
 *
 *  È un modulo PURO (niente pagina, rete o localStorage): è provato da tests.html.
 *
 *  I DUE FILE SINCRONIZZATI
 *  ------------------------
 *    "trades"    → trades.json    { version, trades: [...] }
 *    "watchlist" → watchlist.json { version, symbols: [...] }
 * ============================================================================
 */

/** Nome del file nel repository per ciascun tipo di dati. */
export const FILE_NAMES = {
  trades: "trades.json",
  watchlist: "watchlist.json",
};

/**
 * Documento vuoto (file non ancora creato nel repository).
 *
 * @param {"trades"|"watchlist"} file
 * @returns {object}
 */
export function emptyDoc(file) {
  return file === "trades" ? { version: 1, trades: [] } : { version: 1, symbols: [] };
}

/**
 * Applica una lista di modifiche a un documento, in ordine.
 * Il documento in ingresso non viene modificato: se ne restituisce uno nuovo.
 *
 * @param {"trades"|"watchlist"} file
 * @param {object}               doc  Documento di partenza.
 * @param {Array<object>}        ops  Modifiche.
 * @returns {object} Nuovo documento.
 */
export function applyOps(file, doc, ops) {
  // structuredClone: copia profonda, così l'originale resta intatto.
  let result = structuredClone(doc || emptyDoc(file));
  for (const op of ops) {
    result = file === "trades" ? applyTradeOp(result, op) : applyWatchlistOp(result, op);
  }
  return result;
}

/**
 * Applica una modifica a trades.json.
 *  - upsert:     aggiunge la transazione, o la sostituisce se l'id esiste già;
 *  - delete:     elimina la transazione con quell'id (se c'è ancora);
 *  - replaceAll: sostituisce l'intero elenco (import, primo collegamento).
 *
 * @param {object} doc  { version, trades }
 * @param {object} op
 * @returns {object}
 */
function applyTradeOp(doc, op) {
  const trades = Array.isArray(doc.trades) ? doc.trades : [];
  switch (op.kind) {
    case "upsert": {
      const i = trades.findIndex(t => t.id === op.trade.id);
      if (i >= 0) trades[i] = op.trade;
      else trades.push(op.trade);
      return { ...doc, trades: trades };
    }
    case "delete":
      return { ...doc, trades: trades.filter(t => t.id !== op.id) };
    case "replaceAll":
      return { version: doc.version || 1, trades: op.trades };
    default:
      return doc; // modifica sconosciuta: ignorata
  }
}

/**
 * Applica una modifica a watchlist.json.
 *  - add:        aggiunge lo strumento (se non c'è già lo stesso id o simbolo);
 *  - update:     cambia alcuni campi di uno strumento;
 *  - remove:     toglie uno strumento;
 *  - move:       lo sposta su (-1) o giù (+1);
 *  - replaceAll: sostituisce l'intera watchlist.
 *
 * @param {object} doc  { version, symbols }
 * @param {object} op
 * @returns {object}
 */
function applyWatchlistOp(doc, op) {
  const symbols = Array.isArray(doc.symbols) ? doc.symbols : [];
  switch (op.kind) {
    case "add":
      if (!symbols.some(s => s.id === op.entry.id || s.yahoo === op.entry.yahoo)) {
        symbols.push(op.entry);
      }
      return { ...doc, symbols: symbols };
    case "update": {
      const i = symbols.findIndex(s => s.id === op.id);
      if (i >= 0) symbols[i] = { ...symbols[i], ...op.changes, id: op.id };
      return { ...doc, symbols: symbols };
    }
    case "remove":
      return { ...doc, symbols: symbols.filter(s => s.id !== op.id) };
    case "move": {
      const from = symbols.findIndex(s => s.id === op.id);
      const to = from + op.delta;
      if (from >= 0 && to >= 0 && to < symbols.length) {
        const [item] = symbols.splice(from, 1);
        symbols.splice(to, 0, item);
      }
      return { ...doc, symbols: symbols };
    }
    case "replaceAll":
      return { version: doc.version || 1, symbols: op.symbols };
    default:
      return doc;
  }
}

/**
 * Messaggio di commit per un gruppo di modifiche (§7.4 del brief), es.
 *   "add buy 1QZ 5@212.4"
 *   "delete sell 0P0 30@12.4 (+2 altre)"
 *   "watchlist: add SAP"
 *
 * @param {"trades"|"watchlist"} file
 * @param {Array<object>}        ops
 * @returns {string}
 */
export function commitMessage(file, ops) {
  if (ops.length === 0) return "sync";
  const first = describeOp(file, ops[0]);
  return ops.length > 1 ? `${first} (+${ops.length - 1} altre)` : first;
}

/**
 * Descrizione breve di una singola modifica.
 *
 * @param {"trades"|"watchlist"} file
 * @param {object}               op
 * @returns {string}
 */
function describeOp(file, op) {
  const t = op.trade;
  const short = x => `${x.side} ${x.symbol} ${x.qty}@${x.price}`;
  if (file === "trades") {
    switch (op.kind) {
      case "upsert": return `${op.isNew ? "add" : "edit"} ${short(t)}`;
      case "delete": return op.trade ? `delete ${short(op.trade)}` : `delete ${op.id}`;
      case "replaceAll": return `import ${op.trades.length} trades`;
      default: return "update trades";
    }
  }
  switch (op.kind) {
    case "add": return `watchlist: add ${op.entry.id}`;
    case "update": return `watchlist: edit ${op.id}`;
    case "remove": return `watchlist: remove ${op.id}`;
    case "move": return `watchlist: move ${op.id}`;
    case "replaceAll": return `watchlist: import ${op.symbols.length} symbols`;
    default: return "update watchlist";
  }
}
