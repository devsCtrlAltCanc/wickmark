/**
 * ============================================================================
 *  app.js — punto di partenza dell'app e "router" fra le viste
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  È il primo modulo caricato da index.html. Decide quale vista mostrare in
 *  base all'indirizzo della pagina e la ridisegna quando l'indirizzo cambia.
 *
 *  COME FUNZIONA IL "ROUTING" CON L'HASH
 *  -------------------------------------
 *  L'app è una sola pagina (index.html). Per avere più "schermate" usiamo la
 *  parte dell'indirizzo dopo il "#" (hash), che il browser NON invia al server:
 *    .../wickmark/#/chart?symbol=SXR8.DE   → vista grafico
 *    .../wickmark/#/settings               → vista impostazioni
 *  Quando l'hash cambia (link cliccato, tasto "indietro"), il browser genera
 *  l'evento "hashchange" e noi ridisegniamo la vista giusta.
 *  Vantaggio: funziona su GitHub Pages senza configurare nulla sul server, e
 *  il tasto "indietro" del telefono funziona da solo.
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  Ogni vista sta in un file ui-*.js ed esporta una funzione render...View che
 *  riceve il contenitore e restituisce una funzione di "pulizia".
 * ============================================================================
 */

import { renderChartView } from "./ui-chart.js";
import { renderSettingsView } from "./ui-settings.js";

/**
 * Tabella delle viste: percorso → funzione che la disegna.
 * Per aggiungere una schermata basta aggiungere una riga qui.
 */
const ROUTES = {
  "/chart": renderChartView,
  "/settings": renderSettingsView,
};

/** Vista mostrata se l'hash è vuoto o sconosciuto. */
const DEFAULT_ROUTE = "/chart";

/** Il contenitore in cui vengono disegnate le viste (<main id="view">). */
const viewRoot = document.getElementById("view");

/** Funzione di pulizia della vista corrente (null all'avvio). */
let cleanupCurrentView = null;

/**
 * Legge l'hash dell'indirizzo, sceglie la vista e la disegna.
 *
 * @returns {void}
 */
function route() {
  // Esempio: location.hash = "#/chart?symbol=SXR8.DE"
  //   → path = "/chart", query = "symbol=SXR8.DE"
  const hash = location.hash.replace(/^#/, "");
  const questionMark = hash.indexOf("?");
  const path = questionMark >= 0 ? hash.slice(0, questionMark) : hash;
  const query = questionMark >= 0 ? hash.slice(questionMark + 1) : "";

  const render = ROUTES[path] || ROUTES[DEFAULT_ROUTE];

  // Prima di disegnare la nuova vista "smonto" quella vecchia.
  if (cleanupCurrentView) {
    cleanupCurrentView();
    cleanupCurrentView = null;
  }
  viewRoot.innerHTML = "";

  // Segno nel <body> quale vista è attiva (il CSS può usarlo).
  document.body.dataset.view = (ROUTES[path] ? path : DEFAULT_ROUTE).slice(1);

  cleanupCurrentView = render(viewRoot, new URLSearchParams(query));
}

// Ridisegno quando cambia l'hash, e una prima volta all'avvio.
window.addEventListener("hashchange", route);
route();
