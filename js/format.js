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
 *  operazioni, così il formato è uguale in tutta l'app.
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
