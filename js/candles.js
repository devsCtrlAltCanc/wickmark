/**
 * ============================================================================
 *  candles.js — elaborazioni sulle candele (modulo "puro")
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Contiene i calcoli sulle serie di candele che il Worker non fa:
 *    - aggregate4h(): costruisce le candele da 4 ore partendo da quelle da
 *      1 ora (Yahoo non fornisce il 4H, §5.2 del brief).
 *    - locateInCandles(): trova la candela che contiene un certo orario;
 *    - applyLivePrice(): porta l'ultimo prezzo dentro l'ultima candela.
 *
 *  È un modulo PURO: niente pagina (DOM), niente rete. Riceve dati e
 *  restituisce dati. Per questo si può provare in tests.html senza Worker.
 *
 *  FORMATO DI UNA CANDELA (uguale a quello del Worker)
 *  ---------------------------------------------------
 *    { time: 1793606400, open: 14.73, high: 14.73, low: 13.61, close: 13.61, volume: 300 }
 *  "time" = inizio della candela in secondi Unix (UTC).
 * ============================================================================
 */

/** Durata di una candela da 4 ore, in minuti. */
const FOUR_HOURS_MIN = 240;

/**
 * Aggrega candele da 1 ora in candele da 4 ore.
 *
 * COME SONO ALLINEATI I BLOCCHI DA 4 ORE
 * Come fa TradingView per le azioni, i blocchi partono dall'APERTURA della
 * seduta, nel fuso orario della borsa:
 *   - Xetra (apre alle 09:00 di Berlino): 09–13, 13–17, 17–17:30
 *   - Borsa USA (apre alle 09:30 di New York): 09:30–13:30, 13:30–16:00
 *   - Crypto (24 ore, fuso UTC): 00–04, 04–08, ... 20–24
 * L'orario di apertura non è scritto nel codice: è il primo orario del giorno
 * che compare nei dati (il minimo "minuti dall'inizio del giorno" fra tutte
 * le candele). Così funziona per qualsiasi borsa, anche se in certi giorni
 * mancano delle ore (titoli poco scambiati come 0P0).
 *
 * COME SI CALCOLA UNA CANDELA 4H
 *   open  = apertura della PRIMA candela oraria del blocco
 *   high  = massimo dei massimi
 *   low   = minimo dei minimi
 *   close = chiusura dell'ULTIMA candela oraria del blocco
 *   volume = somma dei volumi
 *   time  = inizio teorico del blocco (es. 09:00 anche se la prima ora
 *           scambiata è stata quella delle 10:00)
 *
 * @param {Array<object>} candles   Candele da 1h, ordinate per tempo.
 * @param {string|null}   timeZone  Fuso della borsa (es. "Europe/Berlin"), dal
 *                                  campo "timezone" del Worker; null = UTC.
 * @returns {Array<object>} Nuove candele da 4h (l'array in ingresso non cambia).
 */
export function aggregate4h(candles, timeZone) {
  if (candles.length === 0) {
    return [];
  }

  // 1) Per ogni candela calcolo giorno e minuto del giorno nell'ora della borsa.
  //    map() crea un nuovo array trasformando ogni elemento (come Select in LINQ).
  const local = candles.map(c => ({ candle: c, ...localDayAndMinute(c.time, timeZone) }));
  // ↑ "...oggetto" dentro {} copia le proprietà restituite (day, minute)
  //   nel nuovo oggetto, accanto a "candle".

  // 2) Orario di apertura della seduta = minuto più basso osservato.
  //    Math.min(...array) passa tutti gli elementi come argomenti separati.
  const sessionStart = Math.min(...local.map(x => x.minute));

  // 3) Scorro le candele e le raggruppo per (giorno, numero del blocco).
  const result = [];
  let currentKey = null; // chiave del blocco in costruzione, es. "20759-1"
  let current = null;    // candela 4h in costruzione

  for (const x of local) {
    const block = Math.floor((x.minute - sessionStart) / FOUR_HOURS_MIN);
    const key = x.day + "-" + block;

    if (key !== currentKey) {
      // Inizia un nuovo blocco: salvo quello precedente (se c'era).
      if (current) {
        result.push(current);
      }
      // Minuti fra l'inizio teorico del blocco e questa candela.
      const minutesIntoBlock = (x.minute - sessionStart) - block * FOUR_HOURS_MIN;
      current = {
        time: x.candle.time - minutesIntoBlock * 60,
        open: x.candle.open,
        high: x.candle.high,
        low: x.candle.low,
        close: x.candle.close,
        volume: x.candle.volume || 0,
      };
      currentKey = key;
    } else {
      // Stesso blocco: aggiorno massimo, minimo, chiusura e volume.
      current.high = Math.max(current.high, x.candle.high);
      current.low = Math.min(current.low, x.candle.low);
      current.close = x.candle.close;
      current.volume += x.candle.volume || 0;
    }
  }
  if (current) {
    result.push(current); // l'ultimo blocco non viene chiuso dal ciclo
  }
  return result;
}

/** Formattatori di date già creati, uno per fuso orario. */
const partsFormatters = new Map();

/**
 * Restituisce il giorno di calendario e il minuto del giorno in cui cade un
 * orario, visto nel fuso orario indicato.
 *
 * Esempio: 1793606400 (= 02/11/2026 08:00 UTC) a Berlino → giorno 20759,
 * minuto 540 (= 09:00, perché d'inverno Berlino è UTC+1).
 *
 * @param {number}      time      Secondi Unix.
 * @param {string|null} timeZone  Fuso IANA (es. "Europe/Berlin"); null = UTC.
 * @returns {{day: number, minute: number}} day = giorni dal 01/01/1970,
 *          minute = minuti dalla mezzanotte locale (0–1439).
 */
export function localDayAndMinute(time, timeZone) {
  const tz = timeZone || "UTC";
  let fmt = partsFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit",
      hourCycle: "h23", // ore 0–23 (senza AM/PM)
    });
    partsFormatters.set(tz, fmt);
  }
  // formatToParts restituisce i pezzi della data separati, es.
  // [{type:"year", value:"2026"}, {type:"month", value:"11"}, ...]
  const parts = {};
  for (const p of fmt.formatToParts(new Date(time * 1000))) {
    parts[p.type] = p.value;
  }
  // Date.UTC(anno, mese 0-11, giorno) → millisecondi della mezzanotte UTC di
  // quella data: dividendo per i ms di un giorno otteniamo il numero del giorno.
  const day = Math.round(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 86400000);
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  return { day: day, minute: minute };
}

/**
 * Trova, per ogni orario (es. quello di una transazione), la candela che lo
 * contiene nel timeframe corrente. Serve per agganciare i marker delle
 * transazioni e la linea del PMC storico alle candele.
 *
 * REGOLA
 *  - 1H / 4H: la candela è l'ultima che inizia prima (o esattamente) di
 *    quell'orario. Un acquisto alle 15:32 va sulla candela delle 15:00;
 *    una transazione fuori orario di borsa (es. 18:00) va sull'ultima candela
 *    della giornata.
 *  - 1D / 1W: si confronta il GIORNO (o la settimana) nel fuso della borsa,
 *    non l'orario: la candela giornaliera di Xetra ha orario 09:00, ma un
 *    acquisto alle 08:30 dello stesso giorno appartiene comunque a quel giorno.
 *  - Orari precedenti alla prima candela → -1 (nessuna candela: lo storico
 *    non arriva così indietro).
 *
 * @param {Array<object>} candles   Candele ordinate (campo time in secondi UTC).
 * @param {Array<number>} times     Orari da collocare (secondi UTC).
 * @param {string}        interval  "1h" | "4h" | "1d" | "1wk".
 * @param {function(number): (string|null)} tzOfCandle  Restituisce il fuso
 *        orario di una candela (dato il suo time): serve perché le candele
 *        dello storico integrativo possono venire da un'altra borsa.
 * @param {string|null}   tradeTz   Fuso con cui leggere il giorno degli orari.
 * @returns {Array<number>} Per ogni orario, l'indice della candela oppure -1.
 */
export function locateInCandles(candles, times, interval, tzOfCandle, tradeTz) {
  const byDay = interval === "1d" || interval === "1wk";

  /** Chiave di confronto: l'orario stesso, oppure il giorno/settimana. */
  const keyOf = (time, tz) => {
    if (!byDay) return time;
    const day = localDayAndMinute(time, tz).day;
    // Settimana da lunedì: il giorno 0 (01/01/1970) era un giovedì, +3 → lunedì multiplo di 7.
    return interval === "1wk" ? Math.floor((day + 3) / 7) : day;
  };

  const keys = candles.map(c => keyOf(c.time, tzOfCandle(c.time)));

  return times.map(time => {
    const k = keyOf(time, tradeTz);
    // Ricerca binaria: l'ultima candela con chiave <= k.
    // (Come Array.BinarySearch in C#: dimezza l'intervallo a ogni passo.)
    let lo = 0;
    let hi = keys.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1; // ">> 1" = divisione intera per 2
      if (keys[mid] <= k) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  });
}

/** Una quotazione più vecchia di così (secondi) non fa nascere candele nuove. */
const FRESH_QUOTE_SECONDS = 30 * 60;

/**
 * Porta l'ultimo prezzo conosciuto dentro l'ultima candela, così il grafico
 * resta aggiornato senza riscaricare tutto lo storico.
 *
 * ATTENZIONE: a differenza delle altre funzioni di questo file MODIFICA i dati
 * ricevuti (l'ultima candela, oppure ne aggiunge una in fondo a data.candles).
 *
 * REGOLA
 *  - il prezzo appartiene al periodo dell'ultima candela → aggiorno chiusura,
 *    massimo e minimo;
 *  - appartiene a un periodo successivo ed è recente → aggiungo una candela
 *    PROVVISORIA (apertura = prezzo): quella vera arriva al ricaricamento;
 *  - appartiene a un periodo successivo ma è vecchio (es. al mattino Yahoo non
 *    ha ancora la candela di ieri) → nulla: non invento una candela passata;
 *  - è precedente all'ultima candela, o in un'altra valuta → nulla.
 *
 * @param {object} data   Risposta di api-market.getChart().
 * @param {object} quote  Quotazione: { price, time (secondi UTC), currency }.
 * @param {number} now    Ora attuale in secondi UTC (parametro per i test).
 * @returns {"none"|"updated"|"added"|"missing"} Cosa è successo. "missing" =
 *          manca una candela ma il prezzo è troppo vecchio per crearla.
 */
export function applyLivePrice(data, quote, now) {
  const candles = data.candles;
  if (!quote || quote.price == null || quote.time == null || candles.length === 0) return "none";
  if (data.converted || quote.currency !== data.currency) return "none";

  const last = candles[candles.length - 1];
  const tz = data.timezone;
  const at = localDayAndMinute(quote.time, tz);
  const lastAt = localDayAndMinute(last.time, tz);
  const seconds = quote.time % 60; // da togliere per avere il minuto esatto

  let position;  // < 0 prima dell'ultima candela, 0 = dentro, > 0 = dopo
  let newTime;   // inizio dell'eventuale candela nuova
  if (data.interval === "1d") {
    position = at.day - lastAt.day;
    // Stesso orario locale delle altre candele giornaliere (es. 09:00 Xetra).
    newTime = quote.time - seconds - (at.minute - lastAt.minute) * 60;
  } else if (data.interval === "1wk") {
    // Settimane da lunedì, come in locateInCandles().
    position = Math.floor((at.day + 3) / 7) - Math.floor((lastAt.day + 3) / 7);
    newTime = quote.time - seconds - at.minute * 60 - ((at.day + 3) % 7) * 86400;
  } else {
    // 1H e 4H: blocchi contati dall'apertura della seduta, come in aggregate4h().
    const step = data.interval === "4h" ? FOUR_HOURS_MIN : 60;
    position = quote.time < last.time ? -1 : quote.time < last.time + step * 60 ? 0 : 1;
    if (position > 0) {
      // Bastano le candele recenti della borsa principale (non lo storico integrativo).
      const recent = candles.slice(-200).filter(c => data.primaryFrom == null || c.time >= data.primaryFrom);
      const sessionStart = Math.min(...recent.map(c => localDayAndMinute(c.time, tz).minute));
      const sinceOpen = at.minute - sessionStart;
      if (sinceOpen < 0) return "none"; // prima dell'apertura
      newTime = quote.time - seconds - (sinceOpen % step) * 60;
    }
  }

  if (position < 0) return "none";
  const price = quote.price;
  if (position === 0) {
    last.close = price;
    last.high = Math.max(last.high, price);
    last.low = Math.min(last.low, price);
    return "updated";
  }
  if (now - quote.time > FRESH_QUOTE_SECONDS || newTime <= last.time) return "missing";
  candles.push({ time: newTime, open: price, high: price, low: price, close: price, volume: 0 });
  return "added";
}
