/**
 * ============================================================================
 *  chart.js — il grafico a candele (TradingView Lightweight Charts)
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Disegna le candele ricevute dal Worker con l'aspetto di TradingView (tema
 *  scuro). Si occupa anche di:
 *    - candele SBIADITE per la parte "tappabuchi" e linea verticale
 *      "da qui: XETRA" dove inizia la quotazione principale (§4.2 B);
 *    - prezzi in formato italiano (virgola decimale);
 *    - orari mostrati nell'ora del dispositivo (vedi toDisplayTime).
 *  Più avanti (milestone 4) qui arriveranno i marker delle operazioni e la
 *  linea del PMC.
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
  upFaded: "rgba(38, 166, 154, 0.35)",    // verde sbiadito (tappabuchi)
  downFaded: "rgba(239, 83, 80, 0.35)",   // rosso sbiadito (tappabuchi)
  watermark: "rgba(209, 212, 220, 0.06)",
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
   */
  constructor(container, handlers) {
    this.container = container;
    this.handlers = handlers || {};
    this.data = null;               // ultima risposta del Worker mostrata
    this.originalByDisplayTime = new Map(); // orario mostrato → candela originale

    // --- Creazione del grafico --------------------------------------------
    this.chart = createChart(container, {
      autoSize: true, // si ridimensiona da solo quando cambia la dimensione del <div>
      layout: {
        background: { color: COLORS.background },
        textColor: COLORS.text,
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
        attributionLogo: true, // piccolo logo TradingView: richiesto dalla licenza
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

    // --- Scritta di sfondo (es. "SXR8.DE") come in TradingView ------------
    this.watermark = createTextWatermark(this.chart.panes()[0], {
      horzAlign: "center",
      vertAlign: "center",
      lines: [],
    });

    // --- Linea verticale "da qui: XETRA" (un semplice <div> sopra il grafico)
    // La libreria non ha linee verticali già pronte: ne posizioniamo una noi,
    // calcolando la coordinata x della candela con timeToCoordinate().
    this.switchLine = document.createElement("div");
    this.switchLine.className = "chart-switch-line";
    this.switchLine.hidden = true;
    this.switchLabel = document.createElement("span");
    this.switchLine.appendChild(this.switchLabel);
    container.appendChild(this.switchLine);

    // Quando l'utente scorre o zooma, o la finestra cambia dimensione, la
    // linea va riposizionata. "subscribe..." registra una funzione da
    // richiamare a ogni evento (come "+=" su un evento in C#).
    const reposition = () => this.positionSwitchLine();
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(reposition);
    this.chart.timeScale().subscribeSizeChange(reposition);

    // Mirino: segnalo all'esterno quale candela è sotto il dito/mouse.
    this.chart.subscribeCrosshairMove(param => {
      if (!this.handlers.onHover) return;
      const original = param.time != null ? this.originalByDisplayTime.get(param.time) : null;
      this.handlers.onHover(original || null);
    });
  }

  /**
   * Mostra un nuovo insieme di dati (nuovo simbolo o nuovo timeframe).
   *
   * @param {object}  data  Risposta di api-market.getChart().
   * @returns {void}
   */
  show(data) {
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
    }
    this.series.setData(chartCandles);

    // Scritta di sfondo.
    this.watermark.applyOptions({
      lines: [{ text: data.symbol, color: COLORS.watermark, fontSize: 48, fontStyle: "bold" }],
    });

    // Linea "da qui: XETRA".
    if (data.gapFill && data.primaryFrom != null) {
      // Cerco l'orario "mostrato" della prima candela principale.
      this.switchTime = null;
      for (const [displayTime, original] of this.originalByDisplayTime) {
        if (original.time === data.primaryFrom) {
          this.switchTime = displayTime;
          break;
        }
      }
      this.switchLabel.textContent = "da qui: " + (data.exchangeName || data.symbol);
    } else {
      this.switchTime = null;
    }

    this.showRecent();
    this.positionSwitchLine();
  }

  /**
   * Distrugge il grafico e libera la memoria (chiamato quando si cambia vista).
   *
   * @returns {void}
   */
  destroy() {
    this.chart.remove();
    this.switchLine.remove();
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
   * Sposta la linea verticale "da qui: XETRA" sulla candela giusta, oppure la
   * nasconde se non serve o se la candela è fuori dallo schermo.
   *
   * @returns {void}
   */
  positionSwitchLine() {
    if (this.switchTime == null) {
      this.switchLine.hidden = true;
      return;
    }
    const x = this.chart.timeScale().timeToCoordinate(this.switchTime);
    if (x == null) {
      this.switchLine.hidden = true; // candela non visibile
      return;
    }
    this.switchLine.hidden = false;
    // Sposto la linea a metà fra la candela principale e quella precedente.
    const spacing = this.chart.timeScale().options().barSpacing;
    this.switchLine.style.left = Math.round(x - spacing / 2) + "px";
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
