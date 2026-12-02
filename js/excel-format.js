/**
 * ============================================================================
 *  excel-format.js — regole del formato Excel di Wickmark (modulo "puro")
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Wickmark ha un SUO formato Excel per le transazioni: si esporta, si
 *  modifica (o ci si incollano dati presi da altri file) e si reimporta.
 *  Questo modulo contiene le REGOLE di quel formato, senza leggere né
 *  scrivere file (lo fa excel.js):
 *    - quali colonne esistono e con quali nomi vengono riconosciute;
 *    - come si leggono date, ore, numeri e "Acquisto/Vendita";
 *    - il confronto fra il file e le transazioni già presenti (anteprima:
 *      nuove, modificate, invariate, assenti dal file).
 *
 *  È un modulo PURO (niente pagina, niente rete): è provato da tests.html.
 *
 *  LE COLONNE SI RICONOSCONO PER NOME, NON PER POSIZIONE
 *  -----------------------------------------------------
 *  L'ordine delle colonne nel file non conta, maiuscole/minuscole e accenti
 *  nemmeno, e si possono aggiungere colonne proprie (vengono ignorate).
 *  Per ogni colonna sono ammessi alcuni sinonimi (vedi COLUMNS), così si
 *  possono incollare dati presi da altri fogli con intestazioni diverse.
 * ============================================================================
 */

import { parseDecimal, toLocalIso } from "./format.js";

/**
 * Colonne del foglio "Transazioni", nell'ordine in cui vengono esportate.
 *  - key: nome interno;
 *  - title: intestazione scritta nel file esportato;
 *  - aliases: altri nomi accettati in importazione;
 *  - required: obbligatoria in importazione.
 */
export const COLUMNS = [
  { key: "id", title: "ID", aliases: ["id transazione"], required: false },
  // L'ISIN viene prima del ticker: è univoco (es. GLXY potrebbe indicare sia
  // la quotazione USA sia 0P0 su Xetra, l'ISIN porta sempre allo strumento giusto).
  { key: "symbol", title: "Strumento", aliases: ["isin", "ticker", "simbolo", "symbol"], required: true },
  { key: "date", title: "Data", aliases: ["data transazione", "date"], required: true },
  { key: "time", title: "Ora", aliases: ["orario", "time"], required: false },
  // "Operazione" è il nome usato nei file esportati prima del 02/12/2026.
  { key: "side", title: "Acquisto/Vendita", aliases: ["transazione", "operazione", "acq/vend", "side"], required: true },
  { key: "qty", title: "Quantità", aliases: ["quantita", "qta", "qty", "n. titoli", "n titoli", "numero"], required: true },
  { key: "price", title: "Prezzo", aliases: ["prezzo unitario", "prezzo per share", "price"], required: true },
  { key: "fees", title: "Commissioni", aliases: ["commissione", "fees", "spese"], required: false },
  { key: "currency", title: "Valuta", aliases: ["currency"], required: false },
  { key: "total", title: "Controvalore", aliases: [], required: false }, // solo informativa (formula)
  { key: "note", title: "Nota", aliases: ["note", "broker / note", "descrizione"], required: false },
];

/**
 * Rende confrontabile un'intestazione: minuscole, senza accenti, senza "a capo",
 * spazi multipli ridotti, senza unità fra parentesi.
 * Esempio: "Quantità\n(titoli)" → "quantita".
 *
 * @param {*} text
 * @returns {string}
 */
export function normalizeHeader(text) {
  return String(text == null ? "" : text)
    .normalize("NFD").replace(/[̀-ͯ]/g, "") // toglie gli accenti (à → a)
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")  // toglie "(€)", "(titoli)" ...
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Trova, per ogni colonna conosciuta, la sua posizione nella riga di intestazione.
 *
 * @param {Array<*>} headerRow  Valori della riga di intestazione del file.
 * @returns {{map: Object<string, number>, missing: Array<string>}}
 *          map: chiave interna → indice della colonna; missing: titoli delle
 *          colonne obbligatorie non trovate.
 */
export function mapHeaders(headerRow) {
  const normalized = headerRow.map(normalizeHeader);
  const map = {};
  for (const col of COLUMNS) {
    // Provo i nomi in ordine di preferenza (prima il titolo, poi i sinonimi):
    // vince il primo che compare nel file.
    for (const name of [col.title, ...col.aliases].map(normalizeHeader)) {
      const index = normalized.indexOf(name);
      if (index >= 0) {
        map[col.key] = index;
        break;
      }
    }
  }
  const missing = COLUMNS.filter(c => c.required && map[c.key] == null).map(c => c.title);
  return { map: map, missing: missing };
}

/**
 * Legge il tipo di transazione.
 * Accetta: Acquisto/Vendita, Acq./Vend., A/V, Buy/Sell, B/S (maiuscole o minuscole).
 *
 * @param {*} value
 * @returns {"buy"|"sell"|null} null se non riconosciuto.
 */
export function parseSide(value) {
  const v = normalizeHeader(value).replace(/\./g, "");
  if (["acquisto", "acq", "a", "buy", "b", "compra", "c"].includes(v)) return "buy";
  if (["vendita", "vend", "v", "sell", "s", "vendi"].includes(v)) return "sell";
  return null;
}

/**
 * Legge una data. Excel può consegnarla in tre modi:
 *  - come oggetto Date (cella formattata come data). ATTENZIONE: la libreria
 *    la restituisce come mezzanotte UTC di quel giorno, quindi si leggono
 *    anno/mese/giorno con i metodi getUTC...;
 *  - come numero (il "numero di serie" di Excel: giorni dal 30/12/1899);
 *  - come testo: "13/11/2026", "13-11-2026", "2026-11-13".
 *
 * @param {*} value
 * @returns {{y: number, m: number, d: number}|null} Mese 1–12; null se non valida.
 */
export function parseDateCell(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return { y: value.getUTCFullYear(), m: value.getUTCMonth() + 1, d: value.getUTCDate() };
  }
  if (typeof value === "number" && value > 1 && value < 100000) {
    const ms = Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000;
    const dt = new Date(ms);
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
  }
  const s = String(value == null ? "" : value).trim();
  let match = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/.exec(s); // gg/mm/aaaa
  if (match) return validDate(Number(match[3]), Number(match[2]), Number(match[1]));
  match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);                 // aaaa-mm-gg
  if (match) return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
  return null;
}

/**
 * Controlla che anno/mese/giorno formino una data esistente (es. niente 31/02).
 *
 * @param {number} y
 * @param {number} m  1–12
 * @param {number} d
 * @returns {{y: number, m: number, d: number}|null}
 */
function validDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return { y: y, m: m, d: d };
}

/**
 * Legge un'ora: Date (Excel la dà come 30/12/1899 hh:mm UTC), frazione di
 * giorno (0,5 = 12:00) oppure testo "15:32". Vuota → 12:00 (§6.2 del brief).
 *
 * @param {*} value
 * @returns {{h: number, min: number}|null} null se presente ma non valida.
 */
export function parseTimeCell(value) {
  if (value == null || value === "") return { h: 12, min: 0 };
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return { h: value.getUTCHours(), min: value.getUTCMinutes() };
  }
  if (typeof value === "number" && value >= 0 && value < 1) {
    const total = Math.round(value * 24 * 60);
    return { h: Math.floor(total / 60) % 24, min: total % 60 };
  }
  const match = /^(\d{1,2})[:.](\d{2})/.exec(String(value).trim());
  if (match && Number(match[1]) < 24 && Number(match[2]) < 60) {
    return { h: Number(match[1]), min: Number(match[2]) };
  }
  return null;
}

/**
 * Legge un numero da una cella: numero vero oppure testo all'italiana ("212,40").
 *
 * @param {*} value
 * @returns {number} NaN se non valido.
 */
export function parseNumberCell(value) {
  if (typeof value === "number") return value;
  if (value && typeof value === "object" && typeof value.result === "number") {
    return value.result; // cella con formula: si usa il risultato
  }
  return parseDecimal(String(value == null ? "" : value).replace(/[€$]/g, ""));
}

/**
 * Trova lo strumento della watchlist indicato in una riga: si accetta l'id
 * (es. "1QZ"), il simbolo Yahoo ("1QZ.DE") oppure l'ISIN.
 *
 * @param {*}             value    Testo della colonna Strumento.
 * @param {Array<object>} symbols  Watchlist (symbols.json).
 * @returns {object|null}
 */
export function findSymbol(value, symbols) {
  const v = String(value == null ? "" : value).trim().toUpperCase();
  if (!v) return null;
  return symbols.find(s => String(s.id).toUpperCase() === v) ||
    symbols.find(s => String(s.yahoo).toUpperCase() === v) ||
    symbols.find(s => s.isin && String(s.isin).toUpperCase() === v) ||
    null;
}

/**
 * Converte le righe lette dal foglio in transazioni nel formato di trades.json.
 *
 * @param {Array<Array<*>>} rows     Righe del foglio; la PRIMA è l'intestazione.
 * @param {Array<object>}   symbols  Watchlist.
 * @param {function(): string} newId Genera l'id per le righe senza ID.
 * @returns {{trades: Array<object>, errors: Array<string>, skipped: number, generatedIds: Set<string>}}
 *          errors: messaggi "Riga N: ..." (numerazione di Excel);
 *          generatedIds: id creati per le righe che nel file non avevano ID.
 */
export function rowsToTrades(rows, symbols, newId) {
  const errors = [];
  const trades = [];
  const generatedIds = new Set();
  let skipped = 0;
  if (rows.length === 0) {
    return { trades: [], errors: ["Il foglio è vuoto."], skipped: 0, generatedIds: generatedIds };
  }
  const { map, missing } = mapHeaders(rows[0]);
  if (missing.length > 0) {
    return { trades: [], errors: [`Colonne mancanti: ${missing.join(", ")}.`], skipped: 0, generatedIds: generatedIds };
  }
  const seenIds = new Set();
  const cell = (row, key) => (map[key] == null ? null : row[map[key]]);

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const excelRow = i + 1; // numero di riga come lo vede Excel
    // Riga completamente vuota (o solo con la formula del controvalore): la salto.
    const meaningful = ["symbol", "date", "side", "qty", "price"].some(k => {
      const v = cell(row, k);
      return v != null && String(v).trim() !== "";
    });
    if (!meaningful) {
      skipped++;
      continue;
    }

    const problems = [];
    const sym = findSymbol(cell(row, "symbol"), symbols);
    if (!sym) problems.push(`strumento "${cell(row, "symbol") ?? ""}" non presente nella watchlist`);
    const date = parseDateCell(cell(row, "date"));
    if (!date) problems.push("data non valida");
    const time = parseTimeCell(cell(row, "time"));
    if (!time) problems.push("ora non valida");
    const side = parseSide(cell(row, "side"));
    if (!side) problems.push(`Acquisto/Vendita "${cell(row, "side") ?? ""}" non riconosciuto`);
    const qty = parseNumberCell(cell(row, "qty"));
    if (!(qty > 0)) problems.push("quantità non valida");
    const price = parseNumberCell(cell(row, "price"));
    if (!(price > 0)) problems.push("prezzo non valido");
    const feesRaw = cell(row, "fees");
    const fees = feesRaw == null || String(feesRaw).trim() === "" ? 0 : parseNumberCell(feesRaw);
    if (!(fees >= 0)) problems.push("commissioni non valide");

    let id = String(cell(row, "id") ?? "").trim();
    if (id && seenIds.has(id)) problems.push(`ID ripetuto (${id})`);

    if (problems.length > 0) {
      errors.push(`Riga ${excelRow}: ${problems.join("; ")}.`);
      continue;
    }
    if (!id) {
      id = newId();
      generatedIds.add(id);
    }
    seenIds.add(id);

    const trade = {
      id: id,
      symbol: sym.id,
      side: side,
      datetime: toLocalIso(new Date(date.y, date.m - 1, date.d, time.h, time.min)),
      qty: qty,
      price: price,
      fees: fees,
      currency: String(cell(row, "currency") ?? "").trim().toUpperCase() || sym.currency || "EUR",
    };
    const note = String(cell(row, "note") ?? "").trim();
    if (note) trade.note = note;
    trades.push(trade);
  }
  return { trades: trades, errors: errors, skipped: skipped, generatedIds: generatedIds };
}

/**
 * Confronta le transazioni del file con quelle già presenti in Wickmark.
 *
 * PROBABILI DOPPIONI: una riga del file SENZA ID (quindi apparentemente
 * nuova) che ha lo stesso strumento, tipo, giorno, quantità e prezzo di
 * una transazione già presente è quasi certamente la stessa transazione
 * incollata da un altro file. Finisce in "duplicates" e non viene importata.
 *
 * @param {Array<object>} fileTrades     Transazioni lette dal file.
 * @param {Array<object>} currentTrades  Transazioni attuali.
 * @param {Set<string>}   [generatedIds] Id generati per le righe senza ID.
 * @returns {{added: Array<object>, changed: Array<object>, unchanged: Array<object>,
 *            missing: Array<object>, duplicates: Array<object>}}
 *          missing = presenti in Wickmark ma NON nel file (né come doppioni).
 */
export function diffTrades(fileTrades, currentTrades, generatedIds) {
  const generated = generatedIds || new Set();
  const current = new Map(currentTrades.map(t => [t.id, t]));
  const added = [];
  const changed = [];
  const unchanged = [];
  const duplicates = [];
  const matchedByDuplicate = new Set(); // transazioni esistenti "ritrovate" come doppioni
  for (const t of fileTrades) {
    const old = current.get(t.id);
    if (old) {
      if (sameTrade(old, t)) unchanged.push(t);
      else changed.push(t);
      continue;
    }
    if (generated.has(t.id)) {
      const twin = currentTrades.find(c => !matchedByDuplicate.has(c.id) && sameOperation(c, t));
      if (twin) {
        matchedByDuplicate.add(twin.id);
        duplicates.push(t);
        continue;
      }
    }
    added.push(t);
  }
  const inFile = new Set(fileTrades.map(t => t.id));
  const missing = currentTrades.filter(t => !inFile.has(t.id) && !matchedByDuplicate.has(t.id));
  return { added: added, changed: changed, unchanged: unchanged, missing: missing, duplicates: duplicates };
}

/**
 * Dice se due transazioni sono "la stessa transazione" anche con id diversi:
 * stesso strumento, tipo, giorno, quantità e prezzo (l'ora può mancare).
 *
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function sameOperation(a, b) {
  const day = t => {
    const d = new Date(t.datetime);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  };
  const close = (x, y) => Math.abs(Number(x) - Number(y)) <= 1e-6 * Math.max(1, Math.abs(Number(x)));
  return a.symbol === b.symbol && a.side === b.side && day(a) === day(b) &&
    close(a.qty, b.qty) && close(a.price, b.price);
}

/**
 * Dice se due transazioni sono uguali (stesso istante, stessi valori).
 * I numeri si confrontano con una piccola tolleranza (i decimali passati per
 * Excel possono cambiare all'ultima cifra).
 *
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function sameTrade(a, b) {
  const close = (x, y) => Math.abs(Number(x || 0) - Number(y || 0)) < 1e-9 * Math.max(1, Math.abs(Number(x || 0)));
  return a.symbol === b.symbol && a.side === b.side &&
    Date.parse(a.datetime) === Date.parse(b.datetime) &&
    close(a.qty, b.qty) && close(a.price, b.price) && close(a.fees, b.fees) &&
    (a.currency || "") === (b.currency || "") && (a.note || "") === (b.note || "");
}
