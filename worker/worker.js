/**
 * ============================================================================
 *  worker.js — Cloudflare Worker "wickmark-proxy"
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  La PWA Wickmark (nel browser) ha bisogno dei prezzi di Yahoo Finance, ma il
 *  browser NON può chiamare Yahoo direttamente: Yahoo non invia gli header CORS
 *  e quindi il browser blocca la risposta. Questo Worker fa da "intermediario"
 *  (proxy): la PWA chiama il Worker, il Worker chiama Yahoo, ripulisce i dati e
 *  li restituisce alla PWA con gli header CORS corretti.
 *
 *  ENDPOINT
 *  --------
 *    GET /                               → informazioni sul servizio (test rapido)
 *    GET /chart?symbol=SXR8.DE&interval=1d&range=2y[&fx=EURUSD=X]
 *              [&gapfill=GLXY&gapfx=EURUSD=X]
 *                                        → candele normalizzate (eventualmente in EUR),
 *                                          con l'eventuale "storico integrativo" cucito prima
 *                                          dell'inizio dello storico (§4.2 B del brief)
 *    GET /search?q=US19260Q1076          → ricerca strumenti per ISIN / ticker / nome
 *    GET /quote?symbols=SXR8.DE,BTC-EUR  → ultimo prezzo e variazione del giorno
 *    GET /gapfill-candidates?symbol=0P0.DE
 *                                        → possibili "storici integrativi" per uno storico corto,
 *                                          ordinati per affidabilità (§4.2 B del brief)
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  - La PWA (js/api-market.js) chiama questi endpoint.
 *  - La configurazione (origini consentite) arriva da variabili d'ambiente,
 *    definite in wrangler.toml oppure nella dashboard di Cloudflare.
 *  - Istruzioni di pubblicazione: worker/README.md.
 *
 *  NOTA SUL FORMATO
 *  ----------------
 *  È un "ES module": il file esporta (export default) un oggetto con un metodo
 *  fetch(). Cloudflare chiama quel metodo a ogni richiesta HTTP in arrivo.
 *  Paragone C#: è come un controller ASP.NET con un solo metodo d'ingresso,
 *  dove il "routing" lo facciamo noi a mano guardando il percorso dell'URL.
 * ============================================================================
 */

// ---------------------------------------------------------------------------
//  COSTANTI DI CONFIGURAZIONE
// ---------------------------------------------------------------------------
// "const" dichiara una costante (come "const"/"readonly" in C#).

/** Versione del Worker: compare nella risposta di "/" per capire cosa è pubblicato. */
const VERSION = "1.2.0";

/** Indirizzo base delle API di Yahoo Finance (non ufficiali). */
const YAHOO_BASE = "https://query1.finance.yahoo.com";

/**
 * User-Agent "realistico": Yahoo a volte rifiuta le richieste che non sembrano
 * arrivare da un browser vero.
 */
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * Intervalli supportati e, per ognuno:
 *  - defaultRange: periodo usato se la PWA non lo specifica;
 *  - ranges: periodi ammessi. Yahoo fornisce le candele orarie solo per
 *    gli ultimi ~730 giorni, quindi per "1h" ci fermiamo a 2 anni;
 *  - ttl: per quanti secondi teniamo la risposta in cache (§5.2 del brief).
 *
 * Il 4H NON è qui: lo calcola la PWA aggregando 4 candele da 1h.
 */
const INTERVALS = {
  "1h":  { defaultRange: "6mo", ranges: ["1d", "5d", "1mo", "3mo", "6mo", "ytd", "1y", "2y"], ttl: 60 },
  "1d":  { defaultRange: "2y",  ranges: ["1mo", "3mo", "6mo", "ytd", "1y", "2y", "5y", "10y", "max"], ttl: 900 },
  "1wk": { defaultRange: "10y", ranges: ["1y", "2y", "5y", "10y", "max"], ttl: 900 },
};

/** Durata della cache per la ricerca (i risultati cambiano raramente): 1 ora. */
const SEARCH_TTL = 3600;

/** Durata della cache per le quotazioni della watchlist: 60 secondi. */
const QUOTE_TTL = 60;

/** Numero massimo di simboli in una sola chiamata a /quote. */
const MAX_QUOTE_SYMBOLS = 25;

/**
 * Espressione regolare (regex) che descrive un simbolo Yahoo valido:
 * lettere, cifre e i caratteri . - = ^ (es. "SXR8.DE", "BTC-EUR", "GC=F", "^GSPC").
 * Serve a rifiutare input strani prima di inoltrarli a Yahoo.
 */
const SYMBOL_REGEX = /^[A-Za-z0-9.\-=^]{1,25}$/;

/**
 * Coppia di cambio ammessa nel parametro fx: solo coppie "EURxxx=X"
 * (es. EURUSD=X = quanti dollari vale 1 euro). Le parentesi tonde "catturano"
 * le 3 lettere della valuta, che poi confrontiamo con la valuta del titolo.
 */
const FX_REGEX = /^EUR([A-Z]{3})=X$/;


// ---------------------------------------------------------------------------
//  PUNTO D'INGRESSO
// ---------------------------------------------------------------------------

export default {
  /**
   * Metodo chiamato da Cloudflare per ogni richiesta HTTP.
   *
   * "async" significa che la funzione può fare operazioni lente (rete) senza
   * bloccare: dentro si usa "await" per aspettarne il risultato.
   * Paragone C#: identico a "async Task<Response> Fetch(...)" con "await".
   *
   * @param {Request} request  La richiesta HTTP in arrivo (URL, metodo, header).
   * @param {object}  env      Variabili d'ambiente (es. env.ALLOWED_ORIGINS).
   * @param {object}  ctx      Contesto: ctx.waitUntil() permette di finire lavori
   *                           in background (es. scrivere in cache) dopo la risposta.
   * @returns {Promise<Response>} La risposta HTTP da restituire.
   */
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin");
    const cors = buildCorsHeaders(origin, env);

    // Se la richiesta arriva da un sito web NON autorizzato la rifiutiamo.
    // (Le richieste senza header Origin — es. URL aperto a mano nel browser o
    //  con curl — sono accettate: comodo per i test. Vedi README per i dettagli.)
    if (origin && !cors) {
      return jsonError(403, "origin_not_allowed", `Origine non consentita: ${origin}`, null);
    }

    // "Preflight" CORS: alcuni browser, prima della richiesta vera, mandano una
    // richiesta OPTIONS per chiedere "posso?". Rispondiamo subito di sì.
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors || {} });
    }

    if (request.method !== "GET") {
      return jsonError(405, "method_not_allowed", "Sono ammesse solo richieste GET", cors);
    }

    // "new URL(...)" scompone l'indirizzo in parti: pathname = "/chart",
    // searchParams = i parametri dopo il "?".
    const url = new URL(request.url);

    // try/catch funziona come in C#: qualsiasi errore imprevisto diventa una
    // risposta JSON 500 invece di una pagina HTML di errore.
    try {
      switch (url.pathname) {
        case "/":
          return jsonResponse(200, {
            name: "wickmark-proxy",
            version: VERSION,
            endpoints: ["/chart", "/search", "/quote", "/gapfill-candidates"],
          }, cors, 0);
        case "/chart":
          return await handleChart(url.searchParams, cors, ctx);
        case "/search":
          return await handleSearch(url.searchParams, cors, ctx);
        case "/quote":
          return await handleQuote(url.searchParams, cors, ctx);
        case "/gapfill-candidates":
          return await handleGapfillCandidates(url.searchParams, cors, ctx);
        default:
          return jsonError(404, "not_found", `Endpoint sconosciuto: ${url.pathname}`, cors);
      }
    } catch (err) {
      // Gli errori "previsti" (simbolo inesistente, Yahoo giù...) sono di tipo
      // HttpError e portano con sé lo status HTTP corretto.
      if (err instanceof HttpError) {
        return jsonError(err.status, err.code, err.message, cors, err.detail);
      }
      return jsonError(500, "internal_error", "Errore interno del Worker", cors, String(err && err.message || err));
    }
  },
};


// ---------------------------------------------------------------------------
//  ENDPOINT /chart
// ---------------------------------------------------------------------------

/**
 * Gestisce GET /chart: scarica le candele da Yahoo, le ripulisce e,
 * se richiesto, le converte in EUR.
 *
 * @param {URLSearchParams} params  Parametri della query string.
 * @param {object|null}     cors    Header CORS da aggiungere alla risposta.
 * @param {object}          ctx     Contesto del Worker (per la cache).
 * @returns {Promise<Response>} Risposta JSON con le candele.
 */
async function handleChart(params, cors, ctx) {
  // --- 1. Lettura e validazione dei parametri -------------------------------
  const symbol = params.get("symbol");
  const interval = params.get("interval") || "1d";
  const fx = params.get("fx"); // null se non presente

  if (!symbol || !SYMBOL_REGEX.test(symbol)) {
    throw new HttpError(400, "bad_symbol", "Parametro 'symbol' mancante o non valido");
  }
  const intervalInfo = INTERVALS[interval];
  if (!intervalInfo) {
    throw new HttpError(400, "bad_interval",
      `Intervallo non supportato: ${interval}. Ammessi: ${Object.keys(INTERVALS).join(", ")}`);
  }
  const range = params.get("range") || intervalInfo.defaultRange;
  if (!intervalInfo.ranges.includes(range)) {
    throw new HttpError(400, "bad_range",
      `Periodo '${range}' non ammesso per l'intervallo ${interval}. Ammessi: ${intervalInfo.ranges.join(", ")}`);
  }
  validateFx(fx, "fx");

  // Parametri dello "storico integrativo" (gap fill, §4.2 B del brief): un secondo simbolo
  // le cui candele riempiono il periodo PRIMA dell'inizio dello storico del
  // simbolo principale (es. 0P0.DE esiste su Xetra solo da ottobre 2026: prima
  // si usano le candele di GLXY convertite in EUR).
  const gapSymbol = params.get("gapfill");
  const gapFx = params.get("gapfx");
  if (gapSymbol && !SYMBOL_REGEX.test(gapSymbol)) {
    throw new HttpError(400, "bad_gapfill", "Parametro 'gapfill' non valido");
  }
  if (gapFx && !gapSymbol) {
    throw new HttpError(400, "bad_gapfx", "Il parametro 'gapfx' richiede anche 'gapfill'");
  }
  validateFx(gapFx, "gapfx");

  // --- 2. Candele del simbolo principale (eventualmente convertite) ---------
  const chart = await fetchConvertedChart(symbol, fx, interval, range, intervalInfo.ttl, ctx);

  // --- 3. Risposta nel formato concordato (§5.1 del brief) ------------------
  // L'oggetto letterale { a: 1, b: 2 } è come un "new { a = 1, b = 2 }" in C#.
  const body = {
    symbol: chart.symbol,
    name: chart.name,
    currency: chart.currency,
    exchange: chart.exchange,
    exchangeName: chart.exchangeName,
    timezone: chart.timezone,
    priceHint: chart.priceHint,
    // Inizio dello storico del simbolo su Yahoo (secondi Unix, o null).
    // La PWA lo usa per avvisare se lo storico è più corto del periodo che
    // serve (es. ci sono operazioni precedenti a questa data).
    firstTradeDate: chart.firstTradeDate,
    interval: interval,
    range: range,
    converted: chart.converted,
    candles: chart.candles,
  };
  if (chart.converted) {
    body.originalCurrency = chart.originalCurrency;
    body.fx = fx;
  }

  // --- 4. Storico integrativo (opzionale) --------------------------------------------
  if (gapSymbol) {
    // Se lo storico integrativo fallisce (simbolo sparito, Yahoo giù...) NON facciamo
    // fallire tutta la richiesta: restituiamo il grafico principale e
    // segnaliamo il problema in "gapFillError". Meglio un grafico parziale
    // che nessun grafico.
    try {
      const gap = await fetchConvertedChart(gapSymbol, gapFx, interval, range, intervalInfo.ttl, ctx);
      if (gap.currency !== chart.currency) {
        throw new HttpError(400, "gapfill_currency_mismatch",
          `Lo storico integrativo ${gapSymbol} è in ${gap.currency}, il simbolo principale in ${chart.currency}: ` +
          `serve un cambio con 'gapfx' (es. EUR${gap.currency}=X)`);
      }
      const stitched = stitchGapFill(chart, gap, interval);
      body.candles = stitched.candles;
      body.primaryFrom = stitched.primaryFrom;
      body.gapFill = {
        symbol: gap.symbol,
        name: gap.name,
        exchangeName: gap.exchangeName,
        timezone: gap.timezone,
        originalCurrency: gap.converted ? gap.originalCurrency : gap.currency,
        fx: gap.converted ? gapFx : null,
        count: stitched.gapCount, // quante candele vengono dallo storico integrativo
      };
    } catch (err) {
      body.gapFillError = {
        error: err instanceof HttpError ? err.code : "internal_error",
        message: String(err && err.message || err),
      };
    }
  }

  return jsonResponse(200, body, cors, intervalInfo.ttl, chart.cacheStatus);
}

/**
 * Controlla che un parametro di cambio (fx o gapfx) abbia il formato EURxxx=X.
 * Se il parametro è assente (null) non fa nulla.
 *
 * @param {string|null} value  Valore del parametro.
 * @param {string}      name   Nome del parametro (per il messaggio di errore).
 * @returns {void}
 * @throws {HttpError} 400 se il formato non è valido.
 */
function validateFx(value, name) {
  if (value && !FX_REGEX.test(value)) {
    throw new HttpError(400, "bad_" + name,
      `Parametro '${name}' non valido: atteso formato EURxxx=X (es. EURUSD=X)`);
  }
}

/**
 * Scarica le candele di un simbolo e, se è indicata una coppia di cambio,
 * le converte in EUR.
 *
 * @param {string}      symbol    Simbolo Yahoo.
 * @param {string|null} fx        Coppia di cambio (es. "EURUSD=X") oppure null.
 * @param {string}      interval  "1h" | "1d" | "1wk".
 * @param {string}      range     Periodo.
 * @param {number}      ttl       Secondi di cache.
 * @param {object}      ctx       Contesto del Worker.
 * @returns {Promise<object>} Lo stesso oggetto di fetchYahooChart, più
 *          { converted, originalCurrency } e con currency = "EUR" se convertito.
 */
async function fetchConvertedChart(symbol, fx, interval, range, ttl, ctx) {
  const chart = await fetchYahooChart(symbol, interval, range, ttl, ctx);
  chart.converted = false;
  if (!fx) {
    return chart;
  }
  const fxCurrency = FX_REGEX.exec(fx)[1]; // es. "USD" da "EURUSD=X"
  if (chart.currency !== fxCurrency) {
    throw new HttpError(400, "currency_mismatch",
      `Il simbolo ${symbol} è quotato in ${chart.currency}, ma la coppia ${fx} converte da ${fxCurrency}`);
  }
  const fxChart = await fetchYahooChart(fx, interval, range, ttl, ctx);
  chart.candles = convertCandles(chart.candles, fxChart.candles);
  chart.originalCurrency = chart.currency;
  chart.currency = "EUR";
  chart.converted = true;
  return chart;
}

/**
 * "Cuce" due serie: le candele dello storico integrativo fino al periodo PRECEDENTE la
 * prima candela principale, poi tutte le candele principali.
 *
 * Il confronto si fa per "periodo" (giorno o settimana) e non per orario
 * esatto, perché le due borse hanno orari diversi. Esempio giornaliero:
 * la prima candela di 0P0.DE è il 02/11 alle 09:00 di Berlino; la candela
 * di GLXY del 02/11 (alle 15:30 italiane) NON va presa, quella del 30/10 sì.
 * Ogni serie usa il calendario del PROPRIO fuso orario: le candele settimanali
 * di Xetra iniziano il lunedì alle 00:00 di Berlino, che in UTC è ancora
 * domenica; confrontando in UTC sbaglieremmo settimana.
 *
 * @param {object} primary   Serie principale (da fetchConvertedChart): usa candles e timezone.
 * @param {object} gap       Serie dello storico integrativo (stessa valuta della principale).
 * @param {string} interval  "1h" | "1d" | "1wk".
 * @returns {{candles: Array<object>, primaryFrom: number|null, gapCount: number}}
 *          primaryFrom = orario della prima candela principale (dove la PWA
 *          disegna la linea "da qui: Xetra"); null se non ci sono candele principali.
 */
function stitchGapFill(primary, gap, interval) {
  if (primary.candles.length === 0) {
    // Nel periodo richiesto il simbolo principale non ha candele: tutto storico integrativo.
    return { candles: gap.candles, primaryFrom: null, gapCount: gap.candles.length };
  }
  const first = primary.candles[0];
  const firstKey = periodKey(first.time, interval, primary.timezone);
  const before = gap.candles.filter(c => periodKey(c.time, interval, gap.timezone) < firstKey);
  // concat() restituisce un nuovo array con gli elementi di entrambi.
  return { candles: before.concat(primary.candles), primaryFrom: first.time, gapCount: before.length };
}

/**
 * Numero progressivo del "periodo" che contiene un orario: il giorno di
 * calendario per 1h e 1d, la settimana (da lunedì) per 1wk, entrambi nel
 * fuso orario della borsa.
 *
 * Come funziona la settimana: il giorno 0 (01/01/1970) era un giovedì.
 * Aggiungendo 3 giorni, ogni lunedì diventa un multiplo di 7 e la divisione
 * intera per 7 cambia valore proprio il lunedì.
 *
 * @param {number}      time      Secondi Unix.
 * @param {string}      interval  "1h" | "1d" | "1wk".
 * @param {string|null} timeZone  Fuso della borsa (es. "Europe/Berlin"); null = UTC.
 * @returns {number} Indice del periodo (giorni o settimane dal 1970).
 */
function periodKey(time, interval, timeZone) {
  const day = localDayNumber(time, timeZone);
  if (interval === "1wk") {
    return Math.floor((day + 3) / 7);
  }
  return day;
}

/** Formattatori di date già creati, uno per fuso orario (crearli costa). */
const dayFormatters = new Map();

/**
 * Giorno di calendario (numero di giorni dal 01/01/1970) in cui cade un
 * orario, visto nel fuso orario indicato.
 *
 * Intl.DateTimeFormat è il formattatore di date standard di JavaScript (come
 * DateTime.ToString con una CultureInfo in C#, ma con il fuso orario). Il
 * locale "en-CA" produce il formato "AAAA-MM-GG", facile da rileggere.
 *
 * @param {number}      time      Secondi Unix.
 * @param {string|null} timeZone  Fuso orario IANA; null = UTC.
 * @returns {number} Numero del giorno.
 */
function localDayNumber(time, timeZone) {
  const tz = timeZone || "UTC";
  let fmt = dayFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormatters.set(tz, fmt);
  }
  const ymd = fmt.format(new Date(time * 1000)); // es. "2026-11-02"
  return Math.floor(Date.parse(ymd + "T00:00:00Z") / 86400000);
}

/**
 * Scarica da Yahoo la serie storica di un simbolo e la normalizza.
 *
 * @param {string} symbol    Simbolo Yahoo (es. "SXR8.DE").
 * @param {string} interval  "1h" | "1d" | "1wk".
 * @param {string} range     Periodo (es. "2y").
 * @param {number} ttl       Secondi di validità della cache.
 * @param {object} ctx       Contesto del Worker.
 * @returns {Promise<object>} { symbol, name, currency, exchange, exchangeName,
 *          timezone, priceHint, price, previousClose, time, firstTradeDate,
 *          candles, cacheStatus }
 */
async function fetchYahooChart(symbol, interval, range, ttl, ctx) {
  // Periodo: Yahoo ha un comportamento strano con range=max (verificato alla
  // milestone 2): IGNORA l'intervallo e sceglie lui la granularità (es. chiedi
  // 1wk e ricevi candele giornaliere o mensili). Per "max" usiamo quindi la
  // forma esplicita period1 (inizio) / period2 (fine), che rispetta l'intervallo.
  // period2 è arrotondato al TTL successivo, così l'URL (che è la chiave della
  // cache) resta uguale per tutta la durata della cache invece di cambiare
  // a ogni secondo.
  let rangeQuery;
  if (range === "max") {
    const nowSec = Math.floor(Date.now() / 1000);
    const period2 = Math.ceil(nowSec / ttl) * ttl;
    rangeQuery = `period1=0&period2=${period2}`;
  } else {
    rangeQuery = `range=${range}`;
  }

  // encodeURIComponent protegge i caratteri speciali (es. "=" in "GC=F").
  const yahooUrl = `${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?interval=${interval}&${rangeQuery}&includePrePost=false`;

  const { data, cacheStatus } = await cachedYahooJson(yahooUrl, ttl, ctx);
  // ↑ "destructuring": estrae le proprietà data e cacheStatus dall'oggetto
  //   restituito e le mette in due variabili con lo stesso nome.
  //   Paragone C#: come la decostruzione di una tupla "var (data, status) = ...".

  // Yahoo, in caso di problemi, mette i dettagli in data.chart.error.
  // L'operatore "?." (optional chaining) restituisce undefined invece di dare
  // errore se un pezzo intermedio è null (come "?." in C#).
  const result = data?.chart?.result?.[0];
  if (!result) {
    const yErr = data?.chart?.error;
    throw new HttpError(404, "symbol_not_found",
      `Nessun dato per il simbolo ${symbol}`, yErr ? yErr.description : null);
  }

  const meta = result.meta || {};
  const timestamps = result.timestamp || [];
  const quote = (result.indicators && result.indicators.quote && result.indicators.quote[0]) || {};
  const decimals = typeof meta.priceHint === "number" ? meta.priceHint : 4;

  // Costruisco l'array delle candele scartando quelle incomplete.
  const candles = [];
  for (let i = 0; i < timestamps.length; i++) {
    const open = quote.open ? quote.open[i] : null;
    const high = quote.high ? quote.high[i] : null;
    const low = quote.low ? quote.low[i] : null;
    const close = quote.close ? quote.close[i] : null;
    // "== null" è vero sia per null sia per undefined: è voluto.
    if (open == null || high == null || low == null || close == null) {
      continue; // Yahoo restituisce candele vuote (es. ore senza scambi): le scartiamo
    }
    const volume = quote.volume ? quote.volume[i] : null;
    candles.push({
      time: timestamps[i], // secondi Unix, come vuole Lightweight Charts
      open: roundTo(open, decimals),
      high: roundTo(high, decimals),
      low: roundTo(low, decimals),
      close: roundTo(close, decimals),
      volume: volume == null ? 0 : volume,
    });
  }

  return {
    symbol: meta.symbol || symbol,
    name: meta.longName || meta.shortName || null,
    currency: meta.currency || null,
    exchange: meta.exchangeName || null,         // codice breve, es. "GER"
    exchangeName: meta.fullExchangeName || null, // nome leggibile, es. "XETRA"
    timezone: meta.exchangeTimezoneName || null,
    priceHint: decimals,
    price: meta.regularMarketPrice ?? null,      // "??" = se null/undefined usa il valore a destra
    previousClose: meta.chartPreviousClose ?? null,
    time: meta.regularMarketTime ?? null,
    firstTradeDate: meta.firstTradeDate ?? null, // inizio dello storico su Yahoo
    candles: mergeLiveTick(sortAndDedupe(candles), PERIOD_SECONDS[interval]),
    cacheStatus: cacheStatus,
  };
}

/** Durata in secondi di una candela per ogni intervallo. */
const PERIOD_SECONDS = { "1h": 3600, "1d": 86400, "1wk": 7 * 86400 };

/**
 * Corregge una stranezza di Yahoo (verificata alla milestone 1): oltre alle
 * candele normali, in fondo alla serie Yahoo aggiunge spesso un "tick" con
 * l'ultimo prezzo, il cui orario è "adesso" invece dell'inizio del periodo.
 *   Esempio (1h): ... 09:00 | 10:00 | 10:14 ← tick, appartiene alla candela delle 10:00
 *   Esempio (1wk): ... settimana del 30/11 | 01/12 09:54 ← tick della stessa settimana
 * Se il tick cade dentro il periodo della candela precedente lo "fondiamo" in
 * quella (chiusura, massimo, minimo), così marker e aggregazione 4H trovano
 * una sola candela per periodo con orari regolari.
 *
 * @param {Array<object>} candles  Candele ordinate (l'array viene modificato).
 * @param {number|undefined} period  Durata di una candela in secondi.
 * @returns {Array<object>} Lo stesso array, corretto.
 */
function mergeLiveTick(candles, period) {
  if (!period || candles.length < 2) {
    return candles;
  }
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const elapsed = last.time - prev.time;

  if (elapsed < period) {
    // Il tick appartiene alla candela precedente: la aggiorno e lo elimino.
    prev.close = last.close;
    prev.high = Math.max(prev.high, last.high);
    prev.low = Math.min(prev.low, last.low);
    candles.pop(); // pop() toglie l'ultimo elemento dell'array
  }
  // Se invece è passato almeno un periodo intero, l'ultima candela è una
  // candela vera (es. quella di oggi): non la tocchiamo. Non proviamo a
  // "riallineare" gli orari perché i cambi di ora legale spostano le candele
  // di un'ora e rischieremmo di rovinare dati corretti.
  return candles;
}

/**
 * Converte in EUR le candele di un titolo quotato in un'altra valuta.
 *
 * Per ogni candela cerca il cambio "valido in quel momento": l'ultima candela
 * del cambio con orario minore o uguale (ricerca "as-of"). Questo funziona sia
 * per il giornaliero (abbinamento per data) sia per l'orario.
 * Esempio: COIN chiude a 110 USD, EURUSD vale 1,10 → 110 / 1,10 = 100 EUR.
 *
 * @param {Array<object>} candles    Candele del titolo (valuta originale).
 * @param {Array<object>} fxCandles  Candele del cambio EURxxx (ordinate per tempo).
 * @returns {Array<object>} Nuove candele con OHLC in EUR (volume invariato).
 */
function convertCandles(candles, fxCandles) {
  if (fxCandles.length === 0) {
    throw new HttpError(502, "fx_unavailable", "Serie del cambio non disponibile");
  }
  const result = [];
  let j = 0; // indice nella serie del cambio: avanza insieme alle candele
  for (const c of candles) {
    // Avanzo finché la candela di cambio successiva non è "nel futuro".
    while (j + 1 < fxCandles.length && fxCandles[j + 1].time <= c.time) {
      j++;
    }
    // Se la candela è precedente a tutto lo storico del cambio, j resta 0:
    // usiamo il primo cambio disponibile (approssimazione accettabile).
    const rate = fxCandles[j].close;
    result.push({
      time: c.time,
      open: roundTo(c.open / rate, 4),
      high: roundTo(c.high / rate, 4),
      low: roundTo(c.low / rate, 4),
      close: roundTo(c.close / rate, 4),
      volume: c.volume,
    });
  }
  return result;
}


// ---------------------------------------------------------------------------
//  ENDPOINT /search
// ---------------------------------------------------------------------------

/**
 * Gestisce GET /search: cerca strumenti su Yahoo per ISIN, ticker o nome.
 *
 * Nota pratica (verificata alla milestone 1): cercando un ISIN di un'azione USA
 * Yahoo restituisce di solito la quotazione USA e alcune borse tedesche minori,
 * ma NON sempre la quotazione Xetra (".DE"). Per quella conviene cercare il
 * ticker tedesco (es. "1QZ.DE").
 *
 * @param {URLSearchParams} params  Parametri: q = testo da cercare.
 * @param {object|null}     cors    Header CORS.
 * @param {object}          ctx     Contesto del Worker.
 * @returns {Promise<Response>} { query, results: [{symbol, name, exchange, exchangeName, type, typeName}] }
 */
async function handleSearch(params, cors, ctx) {
  const q = (params.get("q") || "").trim();
  if (q.length < 1 || q.length > 50) {
    throw new HttpError(400, "bad_query", "Parametro 'q' mancante o troppo lungo (max 50 caratteri)");
  }

  const { results, cacheStatus } = await searchYahoo(q, ctx);
  return jsonResponse(200, { query: q, results: results }, cors, SEARCH_TTL, cacheStatus);
}

/**
 * Esegue una ricerca su Yahoo e restituisce i risultati già ripuliti.
 * Usata da /search e da /gapfill-candidates.
 *
 * @param {string} q    Testo da cercare (ISIN, ticker o nome).
 * @param {object} ctx  Contesto del Worker.
 * @returns {Promise<{results: Array<object>, cacheStatus: string}>}
 */
async function searchYahoo(q, ctx) {
  const yahooUrl = `${YAHOO_BASE}/v1/finance/search?q=${encodeURIComponent(q)}` +
    `&quotesCount=15&newsCount=0&listsCount=0&enableFuzzyQuery=false`;
  const { data, cacheStatus } = await cachedYahooJson(yahooUrl, SEARCH_TTL, ctx);

  const quotes = Array.isArray(data.quotes) ? data.quotes : [];
  // filter() tiene solo gli elementi per cui la funzione restituisce true;
  // map() trasforma ogni elemento in un nuovo oggetto.
  // Paragone C#: equivalgono a LINQ .Where(...) e .Select(...).
  // "q2 => ..." è una "arrow function": una funzione anonima, come le lambda C#.
  const results = quotes
    .filter(q2 => q2.symbol && q2.isYahooFinance !== false)
    .map(q2 => ({
      symbol: q2.symbol,
      name: q2.longname || q2.shortname || null,
      exchange: q2.exchange || null,     // codice, es. "GER", "NMS"
      exchangeName: q2.exchDisp || null, // nome leggibile, es. "XETRA", "NASDAQ"
      type: q2.quoteType || null,        // es. "EQUITY", "ETF", "CRYPTOCURRENCY"
      typeName: q2.typeDisp || null,
    }));

  return { results: results, cacheStatus: cacheStatus };
}


// ---------------------------------------------------------------------------
//  ENDPOINT /quote
// ---------------------------------------------------------------------------

/**
 * Gestisce GET /quote: ultimo prezzo e variazione del giorno di più simboli.
 *
 * Usa per ogni simbolo l'endpoint chart con range=1d (l'endpoint "quote" di
 * Yahoo richiede cookie di sessione e si rompe spesso). Le richieste partono
 * tutte in parallelo.
 *
 * @param {URLSearchParams} params  Parametri: symbols = elenco separato da virgole.
 * @param {object|null}     cors    Header CORS.
 * @param {object}          ctx     Contesto del Worker.
 * @returns {Promise<Response>} { quotes: [...], errors: [{symbol, error}] }
 */
async function handleQuote(params, cors, ctx) {
  const symbols = (params.get("symbols") || "")
    .split(",")
    .map(s => s.trim())
    .filter(s => s.length > 0);

  if (symbols.length === 0) {
    throw new HttpError(400, "bad_symbols", "Parametro 'symbols' mancante (es. symbols=SXR8.DE,BTC-EUR)");
  }
  if (symbols.length > MAX_QUOTE_SYMBOLS) {
    throw new HttpError(400, "too_many_symbols", `Massimo ${MAX_QUOTE_SYMBOLS} simboli per chiamata`);
  }
  const invalid = symbols.find(s => !SYMBOL_REGEX.test(s));
  if (invalid) {
    throw new HttpError(400, "bad_symbol", `Simbolo non valido: ${invalid}`);
  }

  // Promise.allSettled avvia tutte le richieste insieme e aspetta che finiscano
  // tutte, anche se qualcuna fallisce (una Promise è un "risultato futuro",
  // come Task in C#; allSettled somiglia a Task.WhenAll ma non si ferma al
  // primo errore).
  const outcomes = await Promise.allSettled(
    symbols.map(s => fetchYahooChart(s, "1d", "1d", QUOTE_TTL, ctx))
  );

  const quotes = [];
  const errors = [];
  outcomes.forEach((outcome, i) => {
    if (outcome.status === "fulfilled") {
      const c = outcome.value;
      const change = (c.price != null && c.previousClose != null) ? c.price - c.previousClose : null;
      quotes.push({
        symbol: c.symbol,
        name: c.name,
        currency: c.currency,
        price: c.price,
        previousClose: c.previousClose,
        change: change == null ? null : roundTo(change, c.priceHint + 2),
        changePercent: change == null || !c.previousClose ? null : roundTo(change / c.previousClose * 100, 2),
        time: c.time,
      });
    } else {
      const err = outcome.reason;
      errors.push({ symbol: symbols[i], error: err instanceof HttpError ? err.code : "internal_error" });
    }
  });

  return jsonResponse(200, { quotes: quotes, errors: errors }, cors, QUOTE_TTL);
}


// ---------------------------------------------------------------------------
//  ENDPOINT /gapfill-candidates
// ---------------------------------------------------------------------------

/** Quanti candidati valutare al massimo (ognuno costa 1–2 chiamate a Yahoo). */
const MAX_GAP_CANDIDATES = 8;

/** Giorni in comune minimi perché il punteggio di affidabilità abbia senso. */
const MIN_OVERLAP_DAYS = 10;

/**
 * Gestisce GET /gapfill-candidates: propone i possibili "storici integrativi" per un
 * simbolo con storico corto (§4.2 B del brief) e li ordina per affidabilità.
 *
 * COME TROVA I CANDIDATI
 *   1. legge nome, valuta e inizio dello storico del simbolo principale;
 *   2. cerca su Yahoo quel nome (sia completo sia "ripulito" da Inc., Group,
 *      ecc., perché Yahoo risponde in modo diverso alle due forme);
 *   3. tiene solo azioni ed ETF con uno storico PIÙ LUNGO del principale.
 *
 * COME CALCOLA L'AFFIDABILITÀ (metodo del §4.1)
 *   Negli ultimi 6 mesi, per ogni giorno in cui esistono entrambe le candele,
 *   controlla se la chiusura del principale cade fra minimo e massimo della
 *   candela del candidato (convertita in EUR se serve).
 *   affidabilità = giorni "dentro" / giorni in comune × 100.
 *   La stessa azione su un'altra borsa arriva vicino al 100%; un prodotto
 *   diverso con un nome simile (ETF tematici, a leva...) crolla.
 *
 * CONTROLLO DEL NOME
 *   Attenzione: lo stesso ticker può essere stato usato in passato da un'altra
 *   società (verificato: 0P0.SG ha prezzi identici a Galaxy nei mesi recenti,
 *   ma Yahoo lo chiama "Aerie Pharmaceuticals" e lo storico dal 2021 è di
 *   quella società). Per questo ogni candidato ha "nameMatch": true se il suo
 *   nome ha la prima parola in comune con quello del principale. A parità di
 *   affidabilità, i candidati con il nome giusto vengono prima.
 *
 * @param {URLSearchParams} params  Parametri: symbol = simbolo principale.
 * @param {object|null}     cors    Header CORS.
 * @param {object}          ctx     Contesto del Worker.
 * @returns {Promise<Response>} { symbol, name, currency, firstTradeDate,
 *          candidates: [{ symbol, name, exchangeName, type, currency, fx,
 *          firstTradeDate, reliability, overlapDays, nameMatch }] }
 */
async function handleGapfillCandidates(params, cors, ctx) {
  const symbol = params.get("symbol");
  if (!symbol || !SYMBOL_REGEX.test(symbol)) {
    throw new HttpError(400, "bad_symbol", "Parametro 'symbol' mancante o non valido");
  }
  const ttl = INTERVALS["1d"].ttl;

  // 1) Il simbolo principale (6 mesi di candele giornaliere bastano per il confronto).
  const primary = await fetchYahooChart(symbol, "1d", "6mo", ttl, ctx);

  // 2) Ricerca per nome, in due forme, unendo i risultati senza doppioni.
  const names = [];
  if (primary.name) {
    names.push(primary.name);
    const short = simplifyName(primary.name);
    if (short && short !== primary.name) names.push(short);
  }
  const seen = new Set([primary.symbol]); // Set = insieme senza doppioni (HashSet in C#)
  const found = [];
  for (const name of names) {
    const { results } = await searchYahoo(name, ctx);
    for (const r of results) {
      if (seen.has(r.symbol)) continue;
      if (r.type !== "EQUITY" && r.type !== "ETF") continue; // niente fondi, crypto, token
      seen.add(r.symbol);
      found.push(r);
    }
  }

  // 3) Valuto i candidati in parallelo (Promise.allSettled: vedi /quote).
  const outcomes = await Promise.allSettled(
    found.slice(0, MAX_GAP_CANDIDATES).map(r => evaluateCandidate(r, primary, ttl, ctx))
  );
  const candidates = [];
  for (const o of outcomes) {
    if (o.status === "fulfilled" && o.value) {
      candidates.push(o.value);
    }
  }
  // Ordino: prima l'affidabilità più alta (quelli senza punteggio in fondo);
  // a parità, prima chi ha il nome giusto.
  for (const c of candidates) {
    c.nameMatch = sameFirstWord(c.name, primary.name);
  }
  candidates.sort((a, b) =>
    ((b.reliability ?? -1) - (a.reliability ?? -1)) || (Number(b.nameMatch) - Number(a.nameMatch)));

  return jsonResponse(200, {
    symbol: primary.symbol,
    name: primary.name,
    currency: primary.currency,
    firstTradeDate: primary.firstTradeDate,
    candidates: candidates,
  }, cors, ttl);
}

/**
 * Valuta un singolo candidato storico integrativo.
 *
 * @param {object} result   Risultato della ricerca (symbol, name, exchangeName, type).
 * @param {object} primary  Serie del simbolo principale (da fetchYahooChart).
 * @param {number} ttl      Secondi di cache.
 * @param {object} ctx      Contesto del Worker.
 * @returns {Promise<object|null>} Il candidato con il punteggio, oppure null se
 *          non è utilizzabile (storico non più lungo, valuta non convertibile).
 */
async function evaluateCandidate(result, primary, ttl, ctx) {
  const cand = await fetchYahooChart(result.symbol, "1d", "6mo", ttl, ctx);

  // Serve solo se ha candele PRIMA dell'inizio dello storico principale.
  if (!cand.firstTradeDate || !primary.firstTradeDate || cand.firstTradeDate >= primary.firstTradeDate) {
    return null;
  }

  // Conversione di valuta, se il candidato non è nella valuta del principale.
  let fx = null;
  let candles = cand.candles;
  if (cand.currency !== primary.currency) {
    if (primary.currency !== "EUR" || !/^[A-Z]{3}$/.test(cand.currency || "")) {
      return null; // es. "GBp" (pence inglesi): non gestito
    }
    fx = `EUR${cand.currency}=X`;
    const fxChart = await fetchYahooChart(fx, "1d", "6mo", ttl, ctx);
    candles = convertCandles(candles, fxChart.candles);
  }

  // Confronto giorno per giorno, ognuno nel calendario della propria borsa.
  const byDay = new Map();
  for (const c of candles) {
    byDay.set(localDayNumber(c.time, cand.timezone), c);
  }
  let overlap = 0;
  let inside = 0;
  for (const p of primary.candles) {
    const c = byDay.get(localDayNumber(p.time, primary.timezone));
    if (!c) continue;
    overlap++;
    if (p.close >= c.low && p.close <= c.high) inside++;
  }

  return {
    symbol: cand.symbol,
    name: cand.name || result.name,
    exchangeName: cand.exchangeName || result.exchangeName,
    type: result.type,
    currency: cand.currency,
    fx: fx,
    firstTradeDate: cand.firstTradeDate,
    reliability: overlap >= MIN_OVERLAP_DAYS ? Math.round(inside / overlap * 100) : null,
    overlapDays: overlap,
  };
}

/**
 * Dice se due nomi hanno la stessa prima parola significativa
 * (es. "Galaxy Digital" e "Galaxy Digital Inc." → true).
 *
 * @param {string|null} a
 * @param {string|null} b
 * @returns {boolean}
 */
function sameFirstWord(a, b) {
  const first = name => (simplifyName(name || "").toLowerCase().split(" ")[0] || "");
  const fa = first(a);
  return fa.length > 0 && fa === first(b);
}

/**
 * Toglie da un nome le parti "legali" che confondono la ricerca di Yahoo.
 * Esempio: "Circle Internet Group, Inc." → "Circle Internet".
 *
 * @param {string} name  Nome completo.
 * @returns {string} Nome semplificato.
 */
function simplifyName(name) {
  return name
    .replace(/[.,]/g, " ")
    .replace(/\b(inc|corp|corporation|group|holdings?|plc|ltd|limited|sa|ag|se|nv|co|class [a-z])\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}


// ---------------------------------------------------------------------------
//  CACHE E CHIAMATE A YAHOO
// ---------------------------------------------------------------------------

/**
 * Cache in memoria: una mappa URL → { expires, data }.
 *
 * Vive finché Cloudflare tiene "acceso" questa istanza del Worker (di solito da
 * qualche secondo a qualche minuto). Non è garantita, ma costa zero e funziona
 * ovunque. La usiamo insieme alla Cache API di Cloudflare (vedi sotto).
 * Paragone C#: un Dictionary<string, CacheItem> statico.
 */
const memoryCache = new Map();

/** Numero massimo di voci nella cache in memoria (per non consumare troppa RAM). */
const MEMORY_CACHE_MAX = 200;

/**
 * Scarica un JSON da Yahoo passando prima da due livelli di cache:
 *   1. memoria dell'istanza (velocissima);
 *   2. Cache API di Cloudflare (condivisa nel data center).
 * Se nessuno dei due ha un dato valido, chiama Yahoo e salva in entrambi.
 *
 * @param {string} yahooUrl  URL completo da chiamare.
 * @param {number} ttl       Secondi di validità.
 * @param {object} ctx       Contesto del Worker (per ctx.waitUntil).
 * @returns {Promise<{data: object, cacheStatus: string}>}
 *          cacheStatus = "HIT-MEMORY" | "HIT-EDGE" | "MISS" (finisce nell'header X-Wickmark-Cache).
 */
async function cachedYahooJson(yahooUrl, ttl, ctx) {
  const now = Date.now();

  // --- Livello 1: memoria ---
  const mem = memoryCache.get(yahooUrl);
  if (mem && mem.expires > now) {
    return { data: mem.data, cacheStatus: "HIT-MEMORY" };
  }

  // --- Livello 2: Cache API di Cloudflare ---
  // "caches.default" è la cache del data center Cloudflare che sta servendo la
  // richiesta. La chiave è un URL: usiamo direttamente quello di Yahoo.
  // Se la cache non è disponibile (es. anteprima della dashboard) le chiamate
  // non fanno nulla o danno errore: in quel caso andiamo avanti senza.
  const cacheKey = new Request(yahooUrl, { method: "GET" });
  let edgeCache = null;
  try {
    edgeCache = caches.default;
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      const data = await cached.json();
      rememberInMemory(yahooUrl, data, ttl);
      return { data: data, cacheStatus: "HIT-EDGE" };
    }
  } catch (e) {
    edgeCache = null; // cache non utilizzabile: si prosegue senza
  }

  // --- Nessuna cache valida: chiamo Yahoo ---
  // fetch() è la funzione standard per le richieste HTTP (come HttpClient in C#).
  let response;
  try {
    response = await fetch(yahooUrl, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });
  } catch (e) {
    throw new HttpError(502, "upstream_unreachable", "Yahoo Finance non raggiungibile", String(e.message || e));
  }

  // Leggo la risposta come testo e provo a interpretarla come JSON.
  // (Yahoo, se ha problemi, a volte risponde con una pagina HTML.)
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new HttpError(502, "upstream_bad_response",
      `Yahoo ha risposto con un contenuto non JSON (status ${response.status})`, text.slice(0, 200));
  }

  if (!response.ok) {
    // 404 = simbolo inesistente: lo lasciamo gestire al chiamante, che legge
    // data.chart.error. Gli altri errori (429 troppe richieste, 5xx) diventano 502.
    if (response.status === 404) {
      return { data: data, cacheStatus: "MISS" };
    }
    const desc = data?.chart?.error?.description || data?.finance?.error?.description || null;
    throw new HttpError(502, "upstream_error", `Yahoo ha risposto con status ${response.status}`, desc);
  }

  // Salvo nelle cache solo le risposte valide.
  rememberInMemory(yahooUrl, data, ttl);
  if (edgeCache) {
    const toCache = new Response(text, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${ttl}`,
      },
    });
    // ctx.waitUntil: la scrittura in cache continua anche dopo che abbiamo già
    // risposto alla PWA, così l'utente non aspetta.
    ctx.waitUntil(edgeCache.put(cacheKey, toCache).catch(() => {}));
  }
  return { data: data, cacheStatus: "MISS" };
}

/**
 * Salva un dato nella cache in memoria, eliminando la voce più vecchia se piena.
 *
 * @param {string} key   Chiave (URL di Yahoo).
 * @param {object} data  JSON già interpretato.
 * @param {number} ttl   Secondi di validità.
 * @returns {void}
 */
function rememberInMemory(key, data, ttl) {
  if (memoryCache.size >= MEMORY_CACHE_MAX) {
    // Una Map ricorda l'ordine di inserimento: la prima chiave è la più vecchia.
    const oldestKey = memoryCache.keys().next().value;
    memoryCache.delete(oldestKey);
  }
  memoryCache.set(key, { expires: Date.now() + ttl * 1000, data: data });
}


// ---------------------------------------------------------------------------
//  CORS
// ---------------------------------------------------------------------------

/**
 * Decide se l'origine (il sito che fa la richiesta) è autorizzata e, se sì,
 * restituisce gli header CORS da aggiungere alla risposta.
 *
 * Origini consentite:
 *  - quelle elencate nella variabile d'ambiente ALLOWED_ORIGINS, separate da
 *    virgola (es. "https://devsctrlaltcanc.github.io");
 *  - http://localhost:<porta> e http://127.0.0.1:<porta>, per lo sviluppo.
 *
 * @param {string|null} origin  Valore dell'header Origin (null se assente).
 * @param {object}      env     Variabili d'ambiente del Worker.
 * @returns {object|null} Header CORS, oppure null se l'origine non è consentita
 *                        o non c'è (in quel caso il CORS non serve).
 */
function buildCorsHeaders(origin, env) {
  if (!origin) {
    return null;
  }
  const allowed = String(env.ALLOWED_ORIGINS || "")
    .split(",")
    .map(s => s.trim().replace(/\/+$/, "")) // tolgo eventuali "/" finali
    .filter(s => s.length > 0);

  const isLocalDev = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

  if (!allowed.includes(origin) && !isLocalDev) {
    return null;
  }
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Expose-Headers": "X-Wickmark-Cache",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}


// ---------------------------------------------------------------------------
//  RISPOSTE JSON ED ERRORI
// ---------------------------------------------------------------------------

/**
 * Errore "previsto" con uno status HTTP associato.
 * In JS una classe può estendere Error come in C# si estende Exception.
 */
class HttpError extends Error {
  /**
   * @param {number} status   Status HTTP (400, 404, 502...).
   * @param {string} code     Codice breve leggibile da programma (es. "bad_symbol").
   * @param {string} message  Messaggio in italiano per l'utente.
   * @param {string|null} [detail]  Dettaglio tecnico opzionale.
   */
  constructor(status, code, message, detail) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail == null ? null : detail;
  }
}

/**
 * Crea una risposta JSON.
 *
 * @param {number}      status       Status HTTP.
 * @param {object}      body         Oggetto da serializzare.
 * @param {object|null} cors         Header CORS (o null).
 * @param {number}      maxAge       Secondi di cache consentiti al browser (0 = niente cache).
 * @param {string}      [cacheStatus] Valore per l'header X-Wickmark-Cache.
 * @returns {Response}
 */
function jsonResponse(status, body, cors, maxAge, cacheStatus) {
  // L'operatore "..." (spread) copia tutte le proprietà di un oggetto dentro un
  // altro: qui unisco gli header base con quelli CORS.
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": maxAge > 0 ? `public, max-age=${maxAge}` : "no-store",
    ...(cors || {}),
  };
  if (cacheStatus) {
    headers["X-Wickmark-Cache"] = cacheStatus;
  }
  return new Response(JSON.stringify(body), { status: status, headers: headers });
}

/**
 * Crea una risposta di errore nel formato { error, message, detail }.
 * "error" è un codice stabile (es. "symbol_not_found"), "message" è in italiano.
 *
 * @param {number}      status   Status HTTP.
 * @param {string}      code     Codice errore.
 * @param {string}      message  Descrizione leggibile.
 * @param {object|null} cors     Header CORS.
 * @param {string|null} [detail] Dettaglio tecnico.
 * @returns {Response}
 */
function jsonError(status, code, message, cors, detail) {
  return jsonResponse(status, { error: code, message: message, detail: detail == null ? null : detail }, cors, 0);
}


// ---------------------------------------------------------------------------
//  UTILITÀ NUMERICHE
// ---------------------------------------------------------------------------

/**
 * Arrotonda un numero a un certo numero di decimali.
 * Serve perché Yahoo invia valori come 704.3800048828125 invece di 704.38.
 *
 * @param {number} value     Valore da arrotondare.
 * @param {number} decimals  Numero di decimali.
 * @returns {number}
 */
function roundTo(value, decimals) {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

/**
 * Ordina le candele per orario e rimuove i duplicati (stesso "time"),
 * tenendo l'ultima. Lightweight Charts richiede orari strettamente crescenti,
 * altrimenti genera un errore.
 *
 * @param {Array<object>} candles  Candele in ingresso.
 * @returns {Array<object>} Candele ordinate e senza duplicati.
 */
function sortAndDedupe(candles) {
  candles.sort((a, b) => a.time - b.time);
  const out = [];
  for (const c of candles) {
    if (out.length > 0 && out[out.length - 1].time === c.time) {
      out[out.length - 1] = c; // stesso orario: tengo la più recente
    } else {
      out.push(c);
    }
  }
  return out;
}
