/**
 * ============================================================================
 *  api-market.js — chiamate al Worker "wickmark-proxy" (dati di mercato)
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  È l'unico file della PWA che parla con il Worker Cloudflare. Gli altri
 *  moduli chiedono "dammi le candele di SXR8.DE in 4H" e ricevono dati pronti,
 *  senza sapere come è fatto l'URL o come si aggrega il 4H.
 *  Se un giorno cambierà la fonte dei dati, si tocca solo questo file (e il Worker).
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  - legge l'indirizzo del Worker da config.js;
 *  - usa candles.js per costruire il 4H;
 *  - è usato da chart.js (e più avanti dalla watchlist per /quote).
 *
 *  async / await / fetch / Promise (spiegazione per chi viene da C#)
 *  ----------------------------------------------------------------
 *  fetch(url) avvia una richiesta HTTP e restituisce SUBITO una Promise,
 *  cioè un "risultato che arriverà" (come Task<T> in C#). Con "await" la
 *  funzione aspetta il risultato senza bloccare la pagina. Una funzione che usa
 *  await va dichiarata "async" e a sua volta restituisce una Promise.
 *  Esattamente come async/await in C#.
 * ============================================================================
 */

import { getWorkerUrl } from "./config.js";
import { aggregate4h } from "./candles.js";

/**
 * I timeframe che l'app offre e come si ottengono dal Worker.
 *  - interval: intervallo chiesto al Worker (Yahoo conosce solo 1h, 1d, 1wk);
 *  - range: quanto storico scaricare (più storico = più dati da trasferire);
 *  - aggregate4h: true se le candele da 1h vanno raggruppate a 4 a 4.
 *  - intraday: true se le candele durano meno di un giorno (serve al grafico
 *    per decidere se mostrare anche l'ora sull'asse dei tempi).
 *
 * "export const" rende la costante visibile agli altri moduli.
 */
export const TIMEFRAMES = {
  "1H": { interval: "1h", range: "6mo", aggregate4h: false, intraday: true },
  "4H": { interval: "1h", range: "1y", aggregate4h: true, intraday: true },
  "1D": { interval: "1d", range: "max", aggregate4h: false, intraday: false },
  "1W": { interval: "1wk", range: "max", aggregate4h: false, intraday: false },
};

/**
 * Errore dei dati di mercato, con un messaggio già comprensibile per l'utente.
 * Paragone C#: una classe che estende Exception.
 */
export class MarketError extends Error {
  /**
   * @param {string} message  Messaggio in italiano da mostrare.
   * @param {string} [code]   Codice breve (es. "symbol_not_found", "no_worker").
   */
  constructor(message, code) {
    super(message);
    this.code = code || "error";
  }
}

/**
 * Scarica le candele di un grafico nel timeframe richiesto.
 *
 * @param {object} req              Cosa scaricare:
 * @param {string} req.symbol       Simbolo Yahoo principale (es. "0P0.DE").
 * @param {string} req.timeframe    "1H" | "4H" | "1D" | "1W".
 * @param {string} [req.fx]         Cambio per convertire in EUR (es. "EURUSD=X").
 * @param {string} [req.gapfill]    Simbolo "storico integrativo" (es. "GLXY"), §4.2 B.
 * @param {string} [req.gapfx]      Cambio dello storico integrativo (es. "EURUSD=X").
 * @returns {Promise<object>} La risposta del Worker (vedi worker.js) con le
 *          candele già nel timeframe richiesto. Campi principali:
 *          symbol, name, currency, exchangeName, timezone, priceHint,
 *          firstTradeDate, converted, candles, primaryFrom, gapFill, gapFillError.
 * @throws {MarketError} Se il Worker non è configurato o risponde con un errore.
 */
export async function getChart(req) {
  const tf = TIMEFRAMES[req.timeframe];
  if (!tf) {
    throw new MarketError(`Timeframe sconosciuto: ${req.timeframe}`, "bad_timeframe");
  }

  // URLSearchParams costruisce la parte "?a=1&b=2" dell'URL e si occupa di
  // codificare i caratteri speciali (es. "=" in "EURUSD=X").
  const params = new URLSearchParams({ symbol: req.symbol, interval: tf.interval, range: tf.range });
  if (req.fx) params.set("fx", req.fx);
  if (req.gapfill) params.set("gapfill", req.gapfill);
  if (req.gapfx) params.set("gapfx", req.gapfx);

  const data = await callWorker("/chart?" + params.toString());

  if (tf.aggregate4h) {
    data.candles = aggregateStitched(data);
    data.interval = "4h";
  }
  data.timeframe = req.timeframe;
  return data;
}

/**
 * Aggrega in 4H una serie che può essere "cucita" (storico integrativo + principale).
 * Le due parti vengono da borse diverse, con fusi e orari di apertura diversi:
 * le aggreghiamo separatamente, ognuna con il suo fuso, e poi le riuniamo.
 *
 * @param {object} data  Risposta del Worker con candele da 1h.
 * @returns {Array<object>} Candele da 4h.
 */
function aggregateStitched(data) {
  if (!data.gapFill || data.primaryFrom == null) {
    return aggregate4h(data.candles, data.timezone);
  }
  // filter() tiene solo gli elementi che soddisfano la condizione (Where in LINQ).
  const gapPart = data.candles.filter(c => c.time < data.primaryFrom);
  const mainPart = data.candles.filter(c => c.time >= data.primaryFrom);
  const gap4h = aggregate4h(gapPart, data.gapFill.timezone);
  const main4h = aggregate4h(mainPart, data.timezone);
  // Il primo blocco principale potrebbe iniziare (in teoria) prima di primaryFrom:
  // aggiorno primaryFrom perché la linea "da qui: Xetra" cada sulla candela giusta.
  if (main4h.length > 0) {
    data.primaryFrom = main4h[0].time;
  }
  // Se un blocco dello storico integrativo finisse a cavallo, lo scarto per tenere gli
  // orari strettamente crescenti (richiesto dalla libreria dei grafici).
  const cleanGap = gap4h.filter(c => c.time < data.primaryFrom);
  return cleanGap.concat(main4h);
}

/** Numero massimo di simboli per chiamata a /quote (limite del Worker). */
const QUOTE_BATCH = 25;

/**
 * Ultimo prezzo e variazione del giorno di più simboli (per la watchlist).
 *
 * @param {Array<string>} symbols  Simboli Yahoo.
 * @returns {Promise<Map<string, object>>} Mappa simbolo → { price, change,
 *          changePercent, currency, ... }. I simboli in errore non compaiono.
 */
export async function getQuotes(symbols) {
  const result = new Map();
  // Il Worker accetta al massimo 25 simboli: se sono di più li divido in gruppi.
  for (let i = 0; i < symbols.length; i += QUOTE_BATCH) {
    const group = symbols.slice(i, i + QUOTE_BATCH);
    const params = new URLSearchParams({ symbols: group.join(",") });
    const data = await callWorker("/quote?" + params.toString());
    for (const q of data.quotes) {
      result.set(q.symbol, q);
    }
  }
  return result;
}

/**
 * Cerca strumenti per ISIN, ticker o nome.
 *
 * @param {string} query  Testo da cercare.
 * @returns {Promise<Array<object>>} [{ symbol, name, exchange, exchangeName, type, typeName }]
 */
export async function searchSymbols(query) {
  const data = await callWorker("/search?" + new URLSearchParams({ q: query }).toString());
  return data.results;
}

/**
 * Informazioni di base di un simbolo: nome, valuta, borsa, inizio dello
 * storico. Usa /chart con un periodo breve (pochi dati da scaricare).
 *
 * @param {string} symbol  Simbolo Yahoo.
 * @returns {Promise<object>} { symbol, name, currency, exchangeName, firstTradeDate }
 */
export async function getSymbolInfo(symbol) {
  const params = new URLSearchParams({ symbol: symbol, interval: "1d", range: "1mo" });
  const data = await callWorker("/chart?" + params.toString());
  return {
    symbol: data.symbol,
    name: data.name,
    currency: data.currency,
    exchangeName: data.exchangeName || data.exchange,
    firstTradeDate: data.firstTradeDate,
  };
}

/**
 * Candidati per lo "storico integrativo" di un simbolo con storico corto, già ordinati per
 * affidabilità dal Worker (vedi /gapfill-candidates in worker.js).
 *
 * @param {string} symbol  Simbolo Yahoo principale.
 * @returns {Promise<object>} { firstTradeDate, candidates: [{ symbol, name,
 *          exchangeName, currency, fx, firstTradeDate, reliability, overlapDays }] }
 */
export async function getGapfillCandidates(symbol) {
  return callWorker("/gapfill-candidates?" + new URLSearchParams({ symbol: symbol }).toString());
}

/**
 * Verifica che all'indirizzo indicato risponda davvero il Worker di Wickmark.
 * Usato dalle impostazioni ("Verifica").
 *
 * @param {string} workerUrl  Indirizzo da provare (senza "/" finale).
 * @returns {Promise<object>} Le informazioni del Worker ({ name, version, endpoints }).
 * @throws {MarketError} Se non risponde o non è il Worker giusto.
 */
export async function pingWorker(workerUrl) {
  const info = await callWorker("/", workerUrl);
  if (info.name !== "wickmark-proxy") {
    throw new MarketError("All'indirizzo indicato risponde un servizio diverso da wickmark-proxy", "wrong_service");
  }
  return info;
}

/**
 * Chiama un endpoint del Worker e restituisce il JSON della risposta.
 * Trasforma ogni tipo di problema (rete assente, errore del Worker, risposta
 * strana) in un MarketError con un messaggio chiaro.
 *
 * @param {string} path         Percorso con parametri, es. "/chart?symbol=...".
 * @param {string} [baseUrl]    Indirizzo del Worker; se assente usa quello salvato.
 * @returns {Promise<object>} Il JSON della risposta.
 * @throws {MarketError}
 */
async function callWorker(path, baseUrl) {
  const base = baseUrl || getWorkerUrl();
  if (!base) {
    throw new MarketError("Indirizzo del Worker non impostato: si imposta nelle impostazioni (⚙).", "no_worker");
  }

  let response;
  try {
    response = await fetch(base + path);
  } catch (e) {
    // fetch "lancia" un errore solo se la richiesta non è proprio partita o
    // non è tornata: rete assente, indirizzo sbagliato, CORS rifiutato.
    throw new MarketError("Worker non raggiungibile: verificare la connessione e l'indirizzo nelle impostazioni.", "network");
  }

  let data;
  try {
    data = await response.json(); // interpreta il corpo della risposta come JSON
  } catch (e) {
    throw new MarketError(`Risposta non valida dal Worker (status ${response.status})`, "bad_response");
  }

  // response.ok è true per gli status 200–299. Il Worker, in caso di errore,
  // risponde con { error, message, detail } (vedi worker.js).
  if (!response.ok) {
    throw new MarketError(data.message || data.error || `Errore ${response.status}`, data.error);
  }
  return data;
}
