/**
 * ============================================================================
 *  chart.js — il grafico a candele (TradingView Lightweight Charts)
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Disegna le candele ricevute dal Worker con l'aspetto di TradingView (tema
 *  scuro). Si occupa anche di:
 *    - candele SBIADITE per la parte "storico integrativo" (§4.2 B);
 *    - prezzi in formato italiano (virgola decimale);
 *    - orari mostrati nell'ora del dispositivo (vedi toDisplayTime).
 *  Disegna anche ciò che riguarda le transazioni (calcolato da ui-chart.js):
 *    - i MARKER: freccia verde sotto la candela per gli acquisti, rossa sopra
 *      per le vendite, più un pallino GIALLO al prezzo esatto di ogni transazione
 *      (dentro la candela). Il dettaglio si vede toccando la candela;
 *    - la LINEA DEL PMC: orizzontale tratteggiata con l'etichetta "PMC";
 *    - il PMC STORICO (facoltativo): linea a gradini con il PMC nel tempo,
 *      azzurra con un'ombra sfumata sotto, per distinguerla dalla linea PMC.
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  app.js crea un oggetto WickChart dentro un <div> della pagina e gli passa
 *  i dati ottenuti da api-market.js con il metodo show(data).
 *
 *  LA LIBRERIA
 *  -----------
 *  Lightweight Charts (open source, Apache 2.0) viene caricata direttamente dal
 *  CDN jsDelivr con la versione FISSATA (5.3.0): se domani esce una versione
 *  nuova con modifiche incompatibili, l'app non si rompe. Per aggiornarla basta
 *  cambiare il numero nell'URL qui sotto (e provare!).
 *  API v5: chart.addSeries(CandlestickSeries, opzioni).
 *  Documentazione: https://tradingview.github.io/lightweight-charts/
 * ============================================================================
 */

// "import { a, b } from 'url'" prende solo le funzioni che servono dal modulo.
import {
  createChart,
  CandlestickSeries,
  AreaSeries,
  LineStyle,
  LineType,
  createSeriesMarkers,
  createTextWatermark,
  CrosshairMode,
} from "https://cdn.jsdelivr.net/npm/lightweight-charts@5.3.0/dist/lightweight-charts.standalone.production.mjs";

import { formatNumber } from "./format.js";

/**
 * Colori del tema, presi dallo stile scuro di TradingView.
 * Per cambiarli basta modificare qui (e in css/app.css per il resto della pagina).
 */
const COLORS = {
  background: "#131722",
  text: "#d1d4dc",
  grid: "rgba(42, 46, 57, 0.6)",
  border: "#2a2e39",
  up: "#26a69a",                          // candela verde (chiusura > apertura)
  down: "#ef5350",                        // candela rossa
  upFaded: "rgba(38, 166, 154, 0.35)",    // verde sbiadito (storico integrativo)
  downFaded: "rgba(239, 83, 80, 0.35)",   // rosso sbiadito (storico integrativo)
  watermark: "rgba(209, 212, 220, 0.06)",
  buy: "#26a69a",                         // freccia di acquisto (sotto la candela, verso l'alto)
  sell: "#ef5350",                        // freccia di vendita (sopra la candela, verso il basso)
  dot: "#f0b90b",                         // pallino al prezzo della transazione (giallo)
  pmc: "#2962ff",                         // linea del PMC (blu TradingView)
  pmcHistory: "rgba(130, 170, 255, 0.55)",     // PMC storico: linea azzurra tenue
  pmcHistoryTop: "rgba(41, 98, 255, 0.16)",     //   sfumatura: più intensa vicino alla linea...
  pmcHistoryBottom: "rgba(41, 98, 255, 0.0)",   //   ...e trasparente verso il basso
};

/**
 * Il grafico di Wickmark.
 *
 * In JavaScript le "class" funzionano in modo simile a C#: constructor è il
 * costruttore, i metodi si chiamano con oggetto.metodo(), "this" è l'istanza.
 * Le proprietà non si dichiarano prima: si creano assegnandole (this.x = ...).
 */
export class WickChart {
  /**
   * Crea il grafico (vuoto) dentro un elemento della pagina.
   *
   * @param {HTMLElement} container  Il <div> che conterrà il grafico. Deve
   *                                 avere una dimensione (lo stabilisce il CSS).
   * @param {object} [handlers]      Funzioni da richiamare:
   * @param {function(object|null):void} [handlers.onHover]  chiamata quando il
   *        dito/mouse passa su una candela (riceve la candela originale con
   *        orario UTC, oppure null quando esce dal grafico).
   * @param {function(number):void} [handlers.onCandleClick]  chiamata quando
   *        si tocca/clicca una candela (riceve il suo indice in data.candles).
   */
  constructor(container, handlers) {
    this.container = container;
    this.handlers = handlers || {};
    this.data = null;               // ultima risposta del Worker mostrata
    this.originalByDisplayTime = new Map(); // orario mostrato → candela originale
    this.displayTimes = [];                 // per ogni candela (stesso indice): orario mostrato
    this.indexByDisplayTime = new Map();    // orario mostrato → indice della candela
    this.overlay = null;                    // transazioni da disegnare (vedi setOverlay)
    this.pmcLine = null;                    // linea orizzontale del PMC (se presente)

    // --- Creazione del grafico --------------------------------------------
    this.chart = createChart(container, {
      autoSize: true, // si ridimensiona da solo quando cambia la dimensione del <div>
      layout: {
        background: { color: COLORS.background },
        textColor: COLORS.text,
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
        // Niente logo TradingView sul grafico: la licenza chiede di citare
        // TradingView, e lo facciamo nelle Impostazioni (sezione Informazioni).
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: COLORS.grid },
        horzLines: { color: COLORS.grid },
      },
      // Mirino "libero": segue il dito/mouse senza agganciarsi ai prezzi.
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: COLORS.border },
      timeScale: {
        borderColor: COLORS.border,
        rightOffset: 3,    // un po' di spazio vuoto a destra dell'ultima candela
        minBarSpacing: 1,  // permette di "rimpicciolire" fino a vedere molti anni
      },
      localization: {
        locale: "it-IT",
        // Le funzioni "freccia" (p => ...) sono funzioni anonime, come le
        // lambda di C#. Qui diciamo alla libreria come scrivere prezzi e orari.
        priceFormatter: p => formatNumber(p, this.decimals()),
        timeFormatter: t => this.formatCrosshairTime(t),
      },
    });

    // --- Serie delle candele ----------------------------------------------
    this.series = this.chart.addSeries(CandlestickSeries, {
      upColor: COLORS.up,
      downColor: COLORS.down,
      borderUpColor: COLORS.up,
      borderDownColor: COLORS.down,
      wickUpColor: COLORS.up,
      wickDownColor: COLORS.down,
    });

    // --- Marker delle transazioni ------------------------------------------
    // createSeriesMarkers aggiunge alla serie un "plugin" che disegna i marker;
    // poi basta chiamare setMarkers([...]) con l'elenco aggiornato.
    this.markers = createSeriesMarkers(this.series, []);

    // --- PMC storico: area a gradini (WithSteps) con sfumatura, nascosta all'inizio.
    // AreaSeries = linea con la zona sottostante colorata da topColor (in alto)
    // a bottomColor (in basso): ne risulta una sfumatura di blu.
    this.pmcHistory = this.chart.addSeries(AreaSeries, {
      lineColor: COLORS.pmcHistory,
      topColor: COLORS.pmcHistoryTop,
      bottomColor: COLORS.pmcHistoryBottom,
      lineWidth: 1,
      lineType: LineType.WithSteps,
      priceLineVisible: false,       // niente linea dell'ultimo valore
      lastValueVisible: false,       // niente etichetta sull'asse dei prezzi
      crosshairMarkerVisible: false, // niente pallino sotto il mirino
      visible: false,
    });

    // --- Scritta di sfondo (es. "SXR8.DE") come in TradingView ------------
    this.watermark = createTextWatermark(this.chart.panes()[0], {
      horzAlign: "center",
      vertAlign: "center",
      lines: [],
    });

    // Mirino: segnalo all'esterno quale candela è sotto il dito/mouse.
    // "subscribe..." registra una funzione da richiamare a ogni evento
    // (come "+=" su un evento in C#).
    this.chart.subscribeCrosshairMove(param => {
      if (!this.handlers.onHover) return;
      const original = param.time != null ? this.originalByDisplayTime.get(param.time) : null;
      this.handlers.onHover(original || null);
    });

    // Tocco/clic su una candela (per aprire le transazioni di quella candela).
    this.chart.subscribeClick(param => {
      if (!this.handlers.onCandleClick || param.time == null) return;
      const index = this.indexByDisplayTime.get(param.time);
      if (index != null) this.handlers.onCandleClick(index);
    });
  }

  /**
   * Mostra un nuovo insieme di dati (nuovo simbolo o nuovo timeframe).
   *
   * @param {object}  data  Risposta di api-market.getChart().
   * @param {boolean} [keepView]  true = stessi simbolo e timeframe, dati più
   *        recenti: mantengo zoom e posizione scelti dall'utente.
   * @returns {void}
   */
  show(data, keepView) {
    const range = keepView ? this.chart.timeScale().getVisibleLogicalRange() : null;
    const oldCount = this.displayTimes.length;
    this.data = data;
    const decimals = this.decimals();

    // Formato dei prezzi: numero di decimali e "passo minimo" (minMove).
    this.series.applyOptions({
      priceFormat: { type: "price", precision: decimals, minMove: Math.pow(10, -decimals) },
    });
    // Sull'asse dei tempi mostriamo anche l'ora solo per 1H e 4H.
    this.chart.applyOptions({
      timeScale: { timeVisible: isIntraday(data), secondsVisible: false },
    });

    // Converto le candele nel formato della libreria.
    this.originalByDisplayTime.clear();
    this.indexByDisplayTime.clear();
    this.displayTimes = [];
    this.overlay = null; // le transazioni vanno ricalcolate per le nuove candele
    const chartCandles = [];
    let lastTime = -Infinity;
    for (const c of data.candles) {
      let t = toDisplayTime(c.time);
      // La libreria vuole orari strettamente crescenti. Al cambio dall'ora
      // legale a quella solare (ottobre) due ore diverse diventano la stessa
      // ora locale: in quel raro caso sposto la seconda di 1 secondo.
      if (t <= lastTime) {
        t = lastTime + 1;
      }
      lastTime = t;

      const isGap = data.primaryFrom != null && c.time < data.primaryFrom;
      const item = { time: t, open: c.open, high: c.high, low: c.low, close: c.close };
      if (isGap) {
        // Colore personalizzato per la singola candela: sbiadita.
        const faded = c.close >= c.open ? COLORS.upFaded : COLORS.downFaded;
        item.color = faded;
        item.borderColor = faded;
        item.wickColor = faded;
      }
      chartCandles.push(item);
      this.originalByDisplayTime.set(t, c);
      this.indexByDisplayTime.set(t, this.displayTimes.length);
      this.displayTimes.push(t);
    }
    this.series.setData(chartCandles);
    this.drawOverlay();

    // Scritta di sfondo.
    this.watermark.applyOptions({
      lines: [{ text: data.symbol, color: COLORS.watermark, fontSize: 48, fontStyle: "bold" }],
    });

    if (range) {
      // Le posizioni si contano dalla prima candela: se il numero di candele è
      // cambiato sposto l'inquadratura, così resta ferma rispetto all'ultima.
      const shift = data.candles.length - oldCount;
      this.chart.timeScale().setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
    } else {
      this.showRecent();
    }
  }

  /**
   * Ridisegna solo l'ultima candela, dopo che i suoi valori sono cambiati
   * (vedi applyLivePrice in candles.js). Zoom e posizione non si muovono.
   *
   * @returns {void}
   */
  updateLast() {
    const c = this.data.candles[this.data.candles.length - 1];
    const time = this.displayTimes[this.displayTimes.length - 1];
    this.series.update({ time: time, open: c.open, high: c.high, low: c.low, close: c.close });
  }

  /**
   * Imposta le transazioni da disegnare sopra le candele attuali.
   * I calcoli (quale candela, quale PMC) li fa ui-chart.js: qui si disegna.
   *
   * @param {object|null} overlay  null = niente da disegnare; altrimenti:
   * @param {Array<object>} overlay.markers  [{ index, side: "buy"|"sell", text?, price? }]
   *        index = posizione della candela in data.candles. Con "text" è una
   *        freccia sopra/sotto la candela; con "price" è un pallino a quel prezzo.
   * @param {number|null}   overlay.pmc      PMC attuale (null = posizione chiusa).
   * @param {Array<number|null>} overlay.history  PMC in vigore su ogni candela
   *        (stesso indice di data.candles); null = nessuna posizione aperta.
   * @param {boolean}       overlay.showHistory  true = mostra il PMC storico.
   * @returns {void}
   */
  setOverlay(overlay) {
    this.overlay = overlay;
    this.drawOverlay();
  }

  /**
   * Disegna marker, linea del PMC e PMC storico secondo this.overlay.
   *
   * @returns {void}
   */
  drawOverlay() {
    const o = this.overlay;

    // 1) Marker. La libreria li vuole ordinati per orario.
    const markers = [];
    if (o) {
      for (const m of o.markers) {
        const time = this.displayTimes[m.index];
        if (time == null) continue;
        const isBuy = m.side === "buy";
        const color = isBuy ? COLORS.buy : COLORS.sell;
        if (m.price != null) {
          // Pallino piccolo esattamente al prezzo della transazione. Sempre
          // GIALLO, per staccarsi dalle candele verdi e rosse (il lato lo
          // dice già la freccia).
          markers.push({ time: time, position: "atPriceMiddle", price: m.price, shape: "circle", color: COLORS.dot, size: 0.5 });
        } else {
          markers.push({
            time: time,
            position: isBuy ? "belowBar" : "aboveBar", // acquisti sotto, vendite sopra
            shape: isBuy ? "arrowUp" : "arrowDown",
            color: color,
            text: m.text,
          });
        }
      }
      markers.sort((a, b) => a.time - b.time);
    }
    this.markers.setMarkers(markers);

    // 2) Linea del PMC: la tolgo e, se serve, la ricreo con il valore nuovo.
    if (this.pmcLine) {
      this.series.removePriceLine(this.pmcLine);
      this.pmcLine = null;
    }
    if (o && o.pmc != null) {
      this.pmcLine = this.series.createPriceLine({
        price: o.pmc,
        color: COLORS.pmc,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true, // etichetta con il valore sull'asse dei prezzi
        title: "PMC",
      });
    }

    // 3) PMC storico: un punto per candela. Le candele senza posizione aperta
    //    diventano "spazi bianchi" ({ time } senza value): la linea si interrompe.
    const history = [];
    if (o && o.showHistory && o.history) {
      o.history.forEach((value, i) => {
        const time = this.displayTimes[i];
        if (time == null) return;
        history.push(value == null ? { time: time } : { time: time, value: value });
      });
    }
    this.pmcHistory.setData(history);
    this.pmcHistory.applyOptions({ visible: history.length > 0 });
  }

  /**
   * Distrugge il grafico e libera la memoria (chiamato quando si cambia vista).
   *
   * @returns {void}
   */
  destroy() {
    this.chart.remove();
  }

  /**
   * Inquadra le candele più recenti (circa una ogni 8 pixel di larghezza),
   * invece di comprimere nello schermo tutto lo storico.
   *
   * @returns {void}
   */
  showRecent() {
    const count = this.data ? this.data.candles.length : 0;
    if (count === 0) return;
    const width = this.container.clientWidth || 390;
    const bars = Math.max(30, Math.round(width / 8));
    if (count <= bars) {
      // Poche candele (storico breve): le mostro tutte, allargate a tutto schermo.
      this.chart.timeScale().fitContent();
      return;
    }
    // "Logical range": posizioni delle candele (0 = la prima). Mostro le
    // ultime "bars" candele più 3 posizioni vuote a destra.
    this.chart.timeScale().setVisibleLogicalRange({ from: count - bars, to: count + 3 });
  }

  /**
   * Numero di decimali dei prezzi per il simbolo mostrato.
   * Yahoo lo indica nel campo priceHint (2 per quasi tutto).
   *
   * @returns {number}
   */
  decimals() {
    const hint = this.data && this.data.priceHint;
    return typeof hint === "number" ? hint : 2;
  }

  /**
   * Testo dell'orario nell'etichetta del mirino (in basso).
   *
   * @param {number} displayTime  Orario "mostrato" (vedi toDisplayTime).
   * @returns {string} Es. "lun 02/11/26 09:00" oppure "02/11/2026".
   */
  formatCrosshairTime(displayTime) {
    // displayTime contiene già l'ora locale "finta" in UTC: per leggerla
    // usiamo i metodi getUTC... (getUTCDate, getUTCHours, ...).
    const d = new Date(displayTime * 1000);
    const options = { timeZone: "UTC", day: "2-digit", month: "2-digit" };
    if (this.data && isIntraday(this.data)) {
      Object.assign(options, { weekday: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" });
    } else {
      options.year = "numeric";
    }
    return d.toLocaleString("it-IT", options);
  }
}

/**
 * Converte un orario reale (UTC) nell'orario da MOSTRARE sul grafico.
 *
 * Perché serve: Lightweight Charts non conosce i fusi orari e scrive sempre
 * gli orari come se fossero UTC. Una candela delle 09:00 di Milano (= 08:00
 * UTC d'inverno) comparirebbe come "08:00". La soluzione suggerita dalla
 * documentazione della libreria è "spostare" ogni orario della differenza fra
 * l'ora locale del dispositivo e UTC (1 ora d'inverno, 2 d'estate).
 * Gli orari originali restano nei dati e servono per tutti i calcoli: questo
 * spostamento riguarda solo il disegno.
 *
 * @param {number} utcSeconds  Orario reale in secondi Unix.
 * @returns {number} Orario "spostato" da passare alla libreria.
 */
function toDisplayTime(utcSeconds) {
  // getTimezoneOffset() restituisce i minuti da AGGIUNGERE all'ora locale per
  // ottenere UTC (in Italia: -60 d'inverno, -120 d'estate), quindi va sottratto.
  const offsetMinutes = new Date(utcSeconds * 1000).getTimezoneOffset();
  return utcSeconds - offsetMinutes * 60;
}

/**
 * Dice se i dati sono "intraday" (candele più brevi di un giorno).
 *
 * @param {object} data  Risposta di api-market.getChart().
 * @returns {boolean}
 */
function isIntraday(data) {
  return data.interval === "1h" || data.interval === "4h";
}
