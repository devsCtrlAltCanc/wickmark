/**
 * ============================================================================
 *  config.js — impostazioni dell'app, salvate nel browser (localStorage)
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Tiene in un unico posto le impostazioni che devono sopravvivere alla
 *  chiusura della pagina: indirizzo del Worker, ultimo timeframe scelto,
 *  ultimo simbolo aperto. Più avanti (milestone 5) anche i dati per GitHub.
 *
 *  COSA È localStorage
 *  -------------------
 *  È un piccolo archivio chiave → testo che il browser conserva per ogni sito
 *  (qui: per https://devsctrlaltcanc.github.io). I dati restano SOLO su questo
 *  dispositivo e in questo browser: non vengono inviati a nessun server.
 *  Paragone C#: come le "Settings" di un'applicazione desktop
 *  (Properties.Settings.Default), ma accessibili solo come stringhe.
 *  Per salvare un oggetto lo trasformiamo in testo JSON (JSON.stringify) e per
 *  rileggerlo facciamo il contrario (JSON.parse).
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  Gli altri moduli lo importano così:
 *      import { getConfig, setConfig } from "./config.js";
 *  "import/export" sono i MODULI ES: ogni file .js è un modulo che decide cosa
 *  rendere visibile agli altri con "export". Paragone C#: è come dichiarare
 *  "public" una classe o un metodo; ciò che non è esportato resta "private"
 *  al file.
 * ============================================================================
 */

/** Chiave sotto cui salviamo tutte le impostazioni in localStorage. */
const STORAGE_KEY = "wickmark.config";

/**
 * Valori predefiniti, usati quando un'impostazione non è mai stata salvata.
 * L'URL del Worker è volutamente vuoto: lo inserisce l'utente nelle
 * impostazioni (così il codice pubblico non dipende da un indirizzo preciso).
 */
const DEFAULTS = {
  workerUrl: "",        // es. "https://wickmark-proxy.<sottodominio>.workers.dev"
  timeframe: "1D",      // ultimo timeframe scelto sul grafico: 1H | 4H | 1D | 1W
  lastChart: null,      // ultimo grafico aperto: { symbol, fx, gapfill, gapfx }
  sideHidden: false,    // PC: true = watchlist a destra del grafico nascosta
  includeFees: true,    // true = commissioni incluse nel PMC (§6.3)
  showPmcHistory: false, // true = mostra la linea a gradini del PMC storico
  // Sincronizzazione con GitHub (milestone 5). Il token resta SOLO qui, nel
  // localStorage di questo dispositivo: non va mai nel codice né nei log.
  github: { owner: "", repo: "wickmark-data", token: "" },
};

/**
 * Legge tutte le impostazioni.
 *
 * Se in localStorage non c'è nulla (primo avvio) o il contenuto è rovinato,
 * restituisce i valori predefiniti invece di dare errore.
 *
 * @returns {object} Oggetto con tutte le chiavi di DEFAULTS.
 */
export function getConfig() {
  let saved = {};
  try {
    const text = localStorage.getItem(STORAGE_KEY); // null se la chiave non esiste
    if (text) {
      saved = JSON.parse(text);
    }
  } catch (e) {
    // JSON non valido (es. modificato a mano): ripartiamo dai predefiniti.
    console.warn("Impostazioni illeggibili, uso i valori predefiniti", e);
  }
  // Lo "spread" (...) copia le proprietà: prima i predefiniti, poi quelle
  // salvate, che sovrascrivono le precedenti con lo stesso nome.
  return { ...DEFAULTS, ...saved };
}

/**
 * Modifica una o più impostazioni e le salva subito.
 *
 * Esempio: setConfig({ timeframe: "4H" }) cambia solo il timeframe e lascia
 * invariato tutto il resto.
 *
 * @param {object} changes  Solo le impostazioni da cambiare.
 * @returns {object} Le impostazioni complete dopo la modifica.
 */
export function setConfig(changes) {
  const updated = { ...getConfig(), ...changes };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  return updated;
}

/**
 * Restituisce l'URL del Worker "ripulito" (senza "/" finale), oppure una
 * stringa vuota se non è ancora stato impostato.
 *
 * @returns {string}
 */
export function getWorkerUrl() {
  return String(getConfig().workerUrl || "").trim().replace(/\/+$/, "");
}
