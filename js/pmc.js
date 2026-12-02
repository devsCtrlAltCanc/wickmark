/**
 * ============================================================================
 *  pmc.js — calcolo del PMC (prezzo medio di carico) — modulo "puro"
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Dato l'elenco delle transazioni di UNO strumento, calcola:
 *    - quantità posseduta e PMC attuali;
 *    - utile realizzato con le vendite;
 *    - la "storia" del PMC dopo ogni transazione (per la linea a gradini
 *      sul grafico);
 *  e controlla che non si venda più di quanto si possiede.
 *
 *  È un modulo PURO: niente pagina (DOM), niente rete, niente localStorage.
 *  Riceve dati e restituisce dati: per questo è provato da tests.html.
 *
 *  IL METODO (costo medio ponderato, §6.3 del brief)
 *  ------------------------------------------------
 *  Le transazioni si processano in ordine di data:
 *    ACQUISTO  costoTot += qty × prezzo + commissioni
 *              qtyTot   += qty
 *              PMC       = costoTot / qtyTot
 *    VENDITA   il PMC NON cambia
 *              utileRealizzato += qty × (prezzo − PMC) − commissioni
 *              qtyTot   −= qty
 *              costoTot  = PMC × qtyTot
 *    Se qtyTot arriva a 0 la posizione è chiusa: il PMC si azzera e il ciclo
 *    successivo riparte da zero.
 *
 *  Esempio: compro 10 @ 100 (comm. 1) → costo 1001, PMC 100,10.
 *           compro 10 @ 120 (comm. 1) → costo 2202, qty 20, PMC 110,10.
 *           vendo 5 @ 130 (comm. 1)   → utile 5 × (130 − 110,10) − 1 = 98,50;
 *                                       qty 15, PMC resta 110,10.
 *
 *  COMMISSIONI ESCLUSE DAL PMC (opzione delle impostazioni)
 *  --------------------------------------------------------
 *  Con includeFees = false le commissioni di acquisto NON entrano nel costo
 *  (il PMC è il puro prezzo medio). Non spariscono però: vengono tolte
 *  dall'utile realizzato, così il conto finale dei soldi resta giusto.
 * ============================================================================
 */

/**
 * Tolleranza per i confronti fra quantità con decimali.
 * I numeri decimali nel computer non sono esatti (0,1 + 0,2 = 0,30000000000000004,
 * come con i double in C#): una quantità più piccola di così vale zero.
 */
const EPSILON = 1e-9;

/**
 * Errore di validazione: vendita di una quantità maggiore di quella posseduta.
 * Contiene la transazione che crea il problema, per mostrarla all'utente.
 */
export class PmcError extends Error {
  /**
   * @param {string} message  Messaggio in italiano.
   * @param {object} trade    La transazione che non è valida.
   */
  constructor(message, trade) {
    super(message);
    this.trade = trade;
  }
}

/**
 * Ordina le transazioni per data (dalla più vecchia). A parità di orario
 * vengono prima gli acquisti: comprare e vendere nello stesso minuto non deve
 * risultare in una "vendita senza titoli".
 *
 * @param {Array<object>} trades  Transazioni (non viene modificato).
 * @returns {Array<object>} Nuovo array ordinato.
 */
export function sortTrades(trades) {
  // slice() copia l'array; sort() con una funzione di confronto ordina come
  // un IComparer in C#: negativo = a prima di b, positivo = b prima di a.
  return trades.slice().sort((a, b) => {
    const diff = tradeTime(a) - tradeTime(b);
    if (diff !== 0) return diff;
    if (a.side !== b.side) return a.side === "buy" ? -1 : 1;
    return 0;
  });
}

/**
 * Orario di una transazione in secondi Unix (stessa unità delle candele).
 *
 * @param {object} trade  Transazione con "datetime" ISO 8601 (es. "2026-11-20T15:32:00+01:00").
 * @returns {number}
 */
export function tradeTime(trade) {
  // Date.parse capisce il formato ISO con il fuso orario e restituisce i
  // millisecondi dal 1970 (UTC): divido per 1000 per avere i secondi.
  return Math.floor(Date.parse(trade.datetime) / 1000);
}

/**
 * Calcola la posizione di uno strumento a partire dalle sue transazioni.
 *
 * @param {Array<object>} trades       Transazioni di UN solo strumento (qualsiasi ordine).
 * @param {object}        [options]
 * @param {boolean}       [options.includeFees=true]  true = commissioni dentro il PMC.
 * @returns {{
 *   qty: number,            quantità posseduta ora
 *   pmc: number,            PMC attuale (0 se la posizione è chiusa)
 *   cost: number,           costo totale della posizione aperta
 *   realized: number,       utile realizzato totale (tutti i cicli)
 *   steps: Array<object>    dopo ogni transazione: { trade, time, qty, pmc, realized }
 * }}
 * @throws {PmcError} Se una vendita supera la quantità posseduta in quel momento.
 */
export function computePosition(trades, options) {
  const includeFees = !options || options.includeFees !== false;

  let qty = 0;
  let cost = 0;
  let pmc = 0;
  let realized = 0;
  const steps = [];

  for (const t of sortTrades(trades)) {
    const tQty = Number(t.qty);
    const price = Number(t.price);
    const fees = Number(t.fees) || 0;

    if (t.side === "buy") {
      cost += tQty * price + (includeFees ? fees : 0);
      qty += tQty;
      pmc = cost / qty;
      if (!includeFees) {
        realized -= fees; // commissioni fuori dal PMC: pesano sull'utile
      }
    } else if (t.side === "sell") {
      if (tQty > qty + EPSILON) {
        throw new PmcError(
          `Vendita di ${tQty} il ${t.datetime.slice(0, 10)}: in quel momento la quantità posseduta era solo ${roundQty(qty)}.`, t);
      }
      realized += tQty * (price - pmc) - fees;
      qty -= tQty;
      if (qty <= EPSILON) {
        // Posizione chiusa: si riparte da zero.
        qty = 0;
        cost = 0;
        pmc = 0;
      } else {
        cost = pmc * qty;
      }
    } else {
      throw new PmcError(`Tipo di transazione sconosciuto: ${t.side}`, t);
    }

    steps.push({ trade: t, time: tradeTime(t), qty: qty, pmc: pmc, realized: realized });
  }

  return { qty: qty, pmc: pmc, cost: cost, realized: realized, steps: steps };
}

/**
 * Anteprima: come cambierebbe la posizione aggiungendo (o modificando)
 * una transazione. Usata dal form per mostrare "nuovo PMC" prima di salvare.
 *
 * @param {Array<object>} trades    Transazioni attuali dello strumento.
 * @param {object}        trade     Transazione nuova o modificata (stesso id = modifica).
 * @param {object}        [options] Come computePosition.
 * @returns {{before: object, after: object}} Posizione prima e dopo.
 * @throws {PmcError} Se con la nuova transazione si venderebbe troppo.
 */
export function previewTrade(trades, trade, options) {
  const before = computePosition(trades, options);
  const others = trades.filter(t => t.id !== trade.id);
  const after = computePosition(others.concat([trade]), options);
  return { before: before, after: after };
}

/**
 * Arrotonda una quantità per mostrarla (evita 4.999999999).
 *
 * @param {number} q
 * @returns {number}
 */
function roundQty(q) {
  return Math.round(q * 1e8) / 1e8;
}
