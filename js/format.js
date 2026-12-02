/**
 * ============================================================================
 *  format.js — formattazione di numeri e date in italiano
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Raccoglie le funzioni che trasformano numeri e orari in testo leggibile
 *  "all'italiana": virgola decimale, punto per le migliaia, date gg/mm/aaaa.
 *  Le usano il grafico (chart.js) e, più avanti, la watchlist e il form delle
 *  transazioni, così il formato è uguale in tutta l'app.
 *
 *  È un modulo "puro": niente pagina (DOM) e niente rete.
 *
 *  Intl.NumberFormat / Intl.DateTimeFormat sono i formattatori standard di
 *  JavaScript. Paragone C#: come value.ToString("N2", new CultureInfo("it-IT")).
 * ============================================================================
 */

/** Formattatori già creati, per numero di decimali (crearli ha un costo). */
const numberFormatters = new Map();

/**
 * Formatta un numero con un numero fisso di decimali, in italiano.
 * Esempio: formatNumber(1234.5, 2) → "1.234,50".
 *
 * @param {number} value     Numero da formattare.
 * @param {number} decimals  Decimali da mostrare.
 * @returns {string} Testo formattato, oppure "–" se il valore non è un numero.
 */
export function formatNumber(value, decimals) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "–";
  }
  let fmt = numberFormatters.get(decimals);
  if (!fmt) {
    fmt = new Intl.NumberFormat("it-IT", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    numberFormatters.set(decimals, fmt);
  }
  return fmt.format(value);
}

/**
 * Formatta una variazione percentuale con segno.
 * Esempio: formatPercent(1.234) → "+1,23%"; formatPercent(-0.5) → "−0,50%".
 *
 * @param {number} value  Percentuale (1.5 significa 1,5%).
 * @returns {string}
 */
export function formatPercent(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "–";
  }
  const sign = value > 0 ? "+" : value < 0 ? "−" : ""; // "−" è il vero segno meno tipografico
  return sign + formatNumber(Math.abs(value), 2) + "%";
}

/**
 * Simbolo della valuta da mostrare accanto ai prezzi.
 *
 * @param {string|null} currency  Codice ISO (es. "EUR", "USD").
 * @returns {string} Es. "€", "$", oppure il codice stesso.
 */
export function currencySymbol(currency) {
  // Un oggetto usato come "dizionario": come Dictionary<string,string> in C#.
  const symbols = { EUR: "€", USD: "$", GBP: "£", CHF: "CHF" };
  return symbols[currency] || currency || "";
}

/**
 * Formatta una data (da secondi Unix) come gg/mm/aaaa nell'ora locale.
 *
 * @param {number} unixSeconds  Secondi dal 01/01/1970 (UTC).
 * @returns {string} Es. "30/10/2026".
 */
export function formatDate(unixSeconds) {
  // In JavaScript le date lavorano in MILLIsecondi, quindi moltiplichiamo per 1000.
  return new Date(unixSeconds * 1000).toLocaleDateString("it-IT", {
    day: "2-digit", month: "2-digit", year: "numeric",
  });
}

/**
 * Formatta data e ora (da secondi Unix) nell'ora locale.
 *
 * @param {number} unixSeconds  Secondi dal 01/01/1970 (UTC).
 * @returns {string} Es. "30/10/2026 09:00".
 */
export function formatDateTime(unixSeconds) {
  return new Date(unixSeconds * 1000).toLocaleString("it-IT", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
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

/**
 * Formatta una quantità: niente decimali inutili, fino a 8 per le crypto.
 * Esempi: 5 → "5"; 0.00123 → "0,00123"; 1234.5 → "1.234,5".
 *
 * @param {number} value
 * @returns {string}
 */
export function formatQty(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "–";
  return new Intl.NumberFormat("it-IT", { maximumFractionDigits: 8 }).format(value);
}

/**
 * Formatta un importo con segno (+/−) e valuta, per utili e perdite.
 * Esempio: formatSigned(123.4, "EUR") → "+123,40 €".
 *
 * @param {number} value
 * @param {string} currency
 * @returns {string}
 */
export function formatSigned(value, currency) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "–";
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return sign + formatNumber(Math.abs(value), 2) + " " + currencySymbol(currency);
}

/**
 * Legge un numero scritto dall'utente, accettando sia la virgola sia il
 * punto come separatore decimale.
 *   "212,40" → 212.4     "212.40" → 212.4     "1.234,50" → 1234.5
 * Regola: se c'è una virgola, è lei il separatore decimale e i punti sono
 * separatori delle migliaia (da togliere); se non c'è, il punto è decimale.
 *
 * @param {string} text
 * @returns {number} Il numero, oppure NaN ("Not a Number") se il testo non è valido.
 */
export function parseDecimal(text) {
  let s = String(text == null ? "" : text).trim().replace(/\s/g, "");
  if (s === "") return NaN;
  if (s.includes(",")) {
    s = s.replace(/\./g, "").replace(",", ".");
  }
  // Number("12abc") dà NaN, a differenza di parseFloat che leggerebbe 12.
  return /^-?\d*\.?\d+$/.test(s) ? Number(s) : NaN;
}

/**
 * Scrive un numero nel formato da mostrare dentro una casella di testo
 * (virgola decimale, senza separatore delle migliaia, senza zeri inutili).
 * Esempio: 212.4 → "212,4".
 *
 * @param {number} value
 * @returns {string}
 */
export function toInputNumber(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return String(Math.round(value * 1e8) / 1e8).replace(".", ",");
}

/**
 * Costruisce la data/ora in formato ISO 8601 CON il fuso orario del
 * dispositivo, come vuole trades.json: "2026-11-20T15:32:00+01:00".
 * (toISOString() di JavaScript darebbe invece l'ora UTC con "Z".)
 *
 * @param {Date} date
 * @returns {string}
 */
export function toLocalIso(date) {
  const pad = n => String(Math.abs(n)).padStart(2, "0"); // 5 → "05"
  // getTimezoneOffset(): minuti da aggiungere all'ora locale per avere UTC
  // (in Italia -60 d'inverno): il segno del fuso è quindi l'opposto.
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:00` +
    `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}
