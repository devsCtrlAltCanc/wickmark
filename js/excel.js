/**
 * ============================================================================
 *  excel.js — esportazione e importazione delle transazioni in Excel (.xlsx)
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  - exportExcel(): crea il file "Wickmark_transazioni.xlsx" con i fogli
 *      Transazioni  → una riga per transazione, formattata, con menù a tendina
 *                    per Strumento e Transazione e il controvalore calcolato;
 *      Riepilogo   → posizione per strumento (quantità, PMC, investito...);
 *      Strumenti   → la watchlist, come riferimento;
 *      Istruzioni  → come modificare e reimportare il file.
 *  - readExcel(): legge un file .xlsx e restituisce le righe del foglio
 *    Transazioni (o del primo foglio che ha le colonne giuste). Le regole di
 *    interpretazione sono in excel-format.js.
 *
 *  LA LIBRERIA
 *  -----------
 *  ExcelJS (licenza MIT), versione fissata 4.4.0, dal CDN jsDelivr. Pesa circa
 *  1 MB, quindi NON viene caricata all'avvio dell'app ma solo la prima volta
 *  che si preme Esporta o Importa (vedi loadExcelJS).
 *  Documentazione: https://github.com/exceljs/exceljs
 * ============================================================================
 */

import { COLUMNS, mapHeaders } from "./excel-format.js";
import { computePosition, sortTrades } from "./pmc.js";

/** Indirizzo della libreria, con versione fissata. */
const EXCELJS_URL = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";

/** Righe vuote già predisposte (menù e formule) in fondo al foglio Transazioni. */
const EMPTY_ROWS = 200;

/** Colori in formato Excel (ARGB: trasparenza + rosso + verde + blu). */
const XL = {
  headerFill: "FF1E222D",
  headerText: "FFFFFFFF",
  buy: "FF1B8A7E",
  sell: "FFD84A47",
  dim: "FF787B86",
};

/** Promessa del caricamento, per non caricare la libreria due volte. */
let loading = null;

/**
 * Carica ExcelJS la prima volta che serve.
 *
 * Non è un modulo ES ma uno script "classico": aggiungo un tag <script> alla
 * pagina e aspetto che finisca di caricarsi. A quel punto la libreria è
 * disponibile come variabile globale window.ExcelJS.
 *
 * @returns {Promise<object>} La libreria ExcelJS.
 */
function loadExcelJS() {
  if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
  if (!loading) {
    // new Promise((resolve, reject) => ...) crea una Promise "a mano": si
    // chiama resolve quando la transazione riesce, reject quando fallisce.
    // Paragone C#: come TaskCompletionSource.
    loading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = EXCELJS_URL;
      script.onload = () => resolve(window.ExcelJS);
      script.onerror = () => {
        loading = null;
        reject(new Error("Impossibile caricare la libreria Excel (connessione assente?)."));
      };
      document.head.appendChild(script);
    });
  }
  return loading;
}

/**
 * Crea e fa scaricare il file Excel delle transazioni.
 *
 * @param {Array<object>} trades       Tutte le transazioni (trades.json).
 * @param {Array<object>} symbols      La watchlist (symbols.json).
 * @param {boolean}       includeFees  Opzione "commissioni nel PMC" (per il riepilogo).
 * @returns {Promise<void>}
 */
export async function exportExcel(trades, symbols, includeFees) {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  wb.creator = "Wickmark";
  wb.created = new Date();

  addOperationsSheet(wb, trades, symbols);
  addSummarySheet(wb, trades, symbols, includeFees);
  addSymbolsSheet(wb, symbols);
  addInstructionsSheet(wb);

  // writeBuffer() produce il file in memoria; poi lo faccio scaricare.
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  const today = new Date();
  const pad = n => String(n).padStart(2, "0");
  link.download = `Wickmark_transazioni_${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}.xlsx`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/**
 * Foglio "Transazioni": una riga per transazione, ordinate per strumento
 * (nell'ordine della watchlist) e poi per data.
 *
 * @param {object}        wb       Cartella di lavoro ExcelJS.
 * @param {Array<object>} trades
 * @param {Array<object>} symbols
 * @returns {void}
 */
function addOperationsSheet(wb, trades, symbols) {
  // views: blocco la prima riga (l'intestazione resta visibile scorrendo).
  const ws = wb.addWorksheet("Transazioni", { views: [{ state: "frozen", ySplit: 1 }] });

  const widths = { id: 14, symbol: 12, date: 12, time: 8, side: 12, qty: 12, price: 13,
    fees: 12, currency: 8, total: 15, note: 50 };
  ws.columns = COLUMNS.map(c => ({ header: c.title, key: c.key, width: widths[c.key] || 12 }));
  styleHeader(ws.getRow(1));

  // Ordine: strumenti come nella watchlist, poi per data.
  const order = new Map(symbols.map((s, i) => [s.id, i]));
  const sorted = sortTrades(trades).sort((a, b) =>
    (order.get(a.symbol) ?? 999) - (order.get(b.symbol) ?? 999));
  // sort() in JavaScript è "stabile": a parità di strumento resta l'ordine per data.

  const pad = n => String(n).padStart(2, "0");
  for (const t of sorted) {
    const d = new Date(t.datetime); // ora locale del dispositivo
    ws.addRow({
      id: t.id,
      symbol: t.symbol,
      // La data va scritta come "mezzanotte UTC" di quel giorno: Excel non ha
      // fusi orari e la mostra così com'è.
      date: new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())),
      time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
      side: t.side === "sell" ? "Vendita" : "Acquisto",
      qty: Number(t.qty),
      price: Number(t.price),
      fees: Number(t.fees) || 0,
      currency: t.currency || "",
      note: t.note || "",
    });
  }

  const lastDataRow = ws.rowCount;
  const lastRow = lastDataRow + EMPTY_ROWS;
  const symbolList = symbols.length > 0 ? `Strumenti!$A$2:$A$${symbols.length + 1}` : null;

  for (let r = 2; r <= lastRow; r++) {
    const row = ws.getRow(r);
    row.getCell("date").numFmt = "dd/mm/yyyy";
    row.getCell("time").numFmt = "@"; // testo, es. "15:32"
    row.getCell("qty").numFmt = "#,##0.########";
    row.getCell("price").numFmt = "#,##0.00####";
    row.getCell("fees").numFmt = "#,##0.00";
    row.getCell("total").numFmt = "#,##0.00";
    row.getCell("id").font = { color: { argb: XL.dim }, size: 9 };
    // Controvalore: acquisto = q × p + commissioni; vendita = q × p − commissioni.
    // Le lettere delle colonne seguono l'ordine di COLUMNS.
    const L = key => ws.getColumn(key).letter;
    const q = `${L("qty")}${r}`;
    const p = `${L("price")}${r}`;
    const f = `${L("fees")}${r}`;
    const s = `${L("side")}${r}`;
    row.getCell("total").value = {
      formula: `IF(OR(${q}="",${p}=""),"",IF(${s}="Vendita",${q}*${p}-N(${f}),${q}*${p}+N(${f})))`,
    };
    // Menù a tendina.
    row.getCell("side").dataValidation = {
      type: "list", allowBlank: true, formulae: ['"Acquisto,Vendita"'],
      showErrorMessage: true, errorTitle: "Acquisto/Vendita", error: "Valori ammessi: Acquisto o Vendita.",
    };
    if (symbolList) {
      row.getCell("symbol").dataValidation = {
        type: "list", allowBlank: true, formulae: [symbolList],
        showErrorMessage: true, errorTitle: "Strumento", error: "Valori ammessi: gli strumenti del foglio Strumenti.",
      };
    }
    // Colore del tipo di transazione (solo per le righe esportate).
    if (r <= lastDataRow) {
      const isSell = row.getCell("side").value === "Vendita";
      row.getCell("side").font = { bold: true, color: { argb: isSell ? XL.sell : XL.buy } };
    }
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };
}

/**
 * Foglio "Riepilogo": posizione per strumento, calcolata con pmc.js.
 * I valori sono fissi (fotografia al momento dell'esportazione).
 *
 * @param {object}        wb
 * @param {Array<object>} trades
 * @param {Array<object>} symbols
 * @param {boolean}       includeFees
 * @returns {void}
 */
function addSummarySheet(wb, trades, symbols, includeFees) {
  const ws = wb.addWorksheet("Riepilogo", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = [
    { header: "Strumento", key: "id", width: 12 },
    { header: "Nome", key: "name", width: 36 },
    { header: "Transazioni", key: "count", width: 11 },
    { header: "Quantità", key: "qty", width: 14 },
    { header: "PMC", key: "pmc", width: 14 },
    { header: "Investito", key: "cost", width: 14 },
    { header: "Utile realizzato", key: "realized", width: 16 },
    { header: "Valuta", key: "currency", width: 8 },
  ];
  styleHeader(ws.getRow(1));
  for (const s of symbols) {
    const list = trades.filter(t => t.symbol === s.id);
    if (list.length === 0) continue;
    let pos;
    try {
      pos = computePosition(list, { includeFees: includeFees });
    } catch (e) {
      ws.addRow({ id: s.id, name: "Transazioni incoerenti: " + e.message });
      continue;
    }
    ws.addRow({
      id: s.id, name: s.name, count: list.length, qty: pos.qty,
      pmc: pos.qty > 0 ? pos.pmc : null, cost: pos.qty > 0 ? pos.cost : null,
      realized: pos.realized, currency: s.currency || "",
    });
  }
  ws.getColumn("qty").numFmt = "#,##0.########";
  for (const key of ["pmc", "cost", "realized"]) ws.getColumn(key).numFmt = "#,##0.00";
  ws.addRow([]);
  const note = ws.addRow([`Calcolato da Wickmark il ${new Date().toLocaleString("it-IT")}` +
    ` (commissioni ${includeFees ? "incluse" : "escluse"} nel PMC). Questo foglio non viene importato.`]);
  note.getCell(1).font = { italic: true, color: { argb: XL.dim } };
}

/**
 * Foglio "Strumenti": la watchlist. Serve come elenco per il menù a tendina
 * della colonna Strumento; non viene importato (la watchlist si modifica
 * nell'app).
 *
 * @param {object}        wb
 * @param {Array<object>} symbols
 * @returns {void}
 */
function addSymbolsSheet(wb, symbols) {
  const ws = wb.addWorksheet("Strumenti", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = [
    { header: "Id", key: "id", width: 12 },
    { header: "Nome", key: "name", width: 36 },
    { header: "ISIN", key: "isin", width: 15 },
    { header: "Simbolo Yahoo", key: "yahoo", width: 15 },
    { header: "Valuta", key: "currency", width: 8 },
    { header: "Borsa", key: "exchange", width: 12 },
    { header: "Tipo", key: "type", width: 10 },
    { header: "Storico integrativo", key: "gap", width: 20 },
  ];
  styleHeader(ws.getRow(1));
  for (const s of symbols) {
    ws.addRow({
      id: s.id, name: s.name, isin: s.isin || "", yahoo: s.yahoo, currency: s.currency || "",
      exchange: s.exchange || "", type: s.type || "",
      gap: s.gapFill ? s.gapFill.yahoo + (s.gapFill.fx ? ` (${s.gapFill.fx})` : "") : "",
    });
  }
}

/**
 * Foglio "Istruzioni".
 *
 * @param {object} wb
 * @returns {void}
 */
function addInstructionsSheet(wb) {
  const ws = wb.addWorksheet("Istruzioni");
  ws.getColumn(1).width = 110;
  const lines = [
    ["Wickmark — file delle transazioni", true],
    [""],
    ["Come si usa", true],
    ["1. Modificare, aggiungere o cancellare righe nel foglio Transazioni, poi in Wickmark: Impostazioni → Transazioni → Importa da Excel."],
    ["2. Prima di applicare, Wickmark mostra un'anteprima: transazioni nuove, modificate, invariate e non presenti nel file."],
    ["3. Si possono anche incollare dati presi da altri fogli: le colonne si riconoscono per NOME, non per posizione."],
    [""],
    ["Colonne del foglio Transazioni", true],
    ["ID — vuoto per le righe nuove (lo genera Wickmark); da non modificare nelle righe esistenti, perché serve a riconoscerle."],
    ["Strumento — id della watchlist (es. 1QZ), oppure simbolo Yahoo (1QZ.DE) o ISIN. Menù a tendina dal foglio Strumenti."],
    ["Data — gg/mm/aaaa.   Ora — hh:mm (facoltativa: se vuota vale 12:00)."],
    ["Acquisto/Vendita — valore dal menù a tendina."],
    ["Quantità, Prezzo (per unità), Commissioni (facoltative) — numeri, con la virgola decimale."],
    ["Valuta — facoltativa (se vuota: quella dello strumento).   Nota — testo libero."],
    ["Controvalore — calcolato con una formula, solo da leggere: non viene importato."],
    [""],
    ["Gli altri fogli (Riepilogo, Strumenti, Istruzioni) sono solo informativi e non vengono importati."],
  ];
  for (const [text, bold] of lines) {
    const row = ws.addRow([text]);
    if (bold) row.getCell(1).font = { bold: true, size: 12 };
  }
}

/**
 * Stile della riga di intestazione: grassetto bianco su fondo scuro.
 *
 * @param {object} row  Riga ExcelJS.
 * @returns {void}
 */
function styleHeader(row) {
  row.eachCell(cell => {
    cell.font = { bold: true, color: { argb: XL.headerText } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL.headerFill } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  });
  row.height = 22;
}

/**
 * Legge un file .xlsx scelto dall'utente e restituisce le righe del foglio
 * con le transazioni, a partire dalla riga di intestazione.
 *
 * Quale foglio: "Transazioni" se esiste; altrimenti il primo foglio che, nelle
 * prime 20 righe, ha una riga con le colonne obbligatorie (così funziona anche
 * con fogli personali che hanno un titolo sopra la tabella).
 *
 * @param {File} file  Il file scelto con <input type="file">.
 * @returns {Promise<{sheet: string, firstRow: number, rows: Array<Array<*>>}>}
 *          rows[0] = intestazione; firstRow = numero di riga Excel dell'intestazione.
 * @throws {Error} Se nessun foglio ha le colonne richieste.
 */
export async function readExcel(file) {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());

  const sheets = wb.worksheets.slice();
  // Prima "Transazioni" (o "Operazioni", il nome dei file esportati prima
  // del 02/12/2026), poi gli altri nell'ordine del file.
  const preferred = ws => (ws.name === "Transazioni" || ws.name === "Operazioni" ? 1 : 0);
  sheets.sort((a, b) => preferred(b) - preferred(a));

  for (const ws of sheets) {
    const all = [];
    ws.eachRow({ includeEmpty: true }, (row, rowNumber) => {
      // row.values è un array che parte da 1 (la posizione 0 è vuota): lo
      // riporto a partire da 0 e converto i valori "speciali" delle celle.
      all[rowNumber - 1] = row.values.slice(1).map(cellValue);
    });
    for (let i = 0; i < Math.min(20, all.length); i++) {
      if (all[i] && mapHeaders(all[i]).missing.length === 0) {
        // Righe dalla intestazione in poi; le righe mai scritte diventano [].
        const rows = [];
        for (let j = i; j < all.length; j++) rows.push(all[j] || []);
        return { sheet: ws.name, firstRow: i + 1, rows: rows };
      }
    }
  }
  throw new Error("Nessun foglio ha le colonne richieste (Strumento, Data, Acquisto/Vendita, Quantità, Prezzo).");
}

/**
 * Converte il valore di una cella ExcelJS in un valore semplice.
 * ExcelJS restituisce oggetti per formule ({ formula, result }), testo con
 * formattazione ({ richText: [...] }) e link ({ text, hyperlink }).
 *
 * @param {*} v
 * @returns {*}
 */
function cellValue(v) {
  if (v == null || v instanceof Date || typeof v !== "object") return v;
  if ("result" in v) return v.result;
  if (Array.isArray(v.richText)) return v.richText.map(p => p.text).join("");
  if ("text" in v) return v.text;
  return null;
}
