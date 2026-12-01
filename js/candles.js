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
