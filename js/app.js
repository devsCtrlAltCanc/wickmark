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
 *    .../wickmark/#/watchlist              → watchlist (schermata iniziale sul telefono)
 *    .../wickmark/#/chart?symbol=SXR8.DE   → grafico
 *  Le impostazioni NON sono una schermata ma un pannello che si apre sopra
 *  quella corrente (vedi openSettings in ui-settings.js).
 *  Quando l'hash cambia (link cliccato, tasto "indietro"), il browser genera
 *  l'evento "hashchange" e noi ridisegniamo la vista giusta.
 *  Vantaggio: funziona su GitHub Pages senza configurare nulla sul server, e
 *  il tasto "indietro" del telefono funziona da solo.
 *
 *  TELEFONO E PC
 *  -------------
 *  Come TradingView: sul telefono watchlist e grafico sono due schermate,
 *  con le schede in basso per passare dall'una all'altro; sul PC (schermo
 *  largo almeno 900 px) la watchlist sta a destra del grafico.
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  Ogni vista sta in un file ui-*.js ed esporta una funzione render...View che
 *  riceve il contenitore e restituisce una funzione di "pulizia".
 * ============================================================================
 */

import { renderChartView } from "./ui-chart.js";
import { renderWatchlistView } from "./ui-watchlist.js";
import { openSettings } from "./ui-settings.js";
import { startSync, syncNow, readSyncState, isSyncConfigured, pendingCount } from "./sync.js";
import { SYNC_STATUS_CHANGED } from "./sync-queue.js";
import { showToast } from "./ui-sheet.js";
import { startPwa } from "./pwa.js";

/**
 * Tabella delle viste: percorso → funzione che la disegna.
 * Per aggiungere una schermata basta aggiungere una riga qui.
 */
const ROUTES = {
  "/watchlist": renderWatchlistView,
  "/chart": renderChartView,
};

/**
 * "Media query": la stessa condizione che si usa nel CSS, ma letta da
 * JavaScript. matches è true quando lo schermo è largo almeno 900 px.
 */
const wideScreen = window.matchMedia("(min-width: 900px)");

/** Il contenitore in cui vengono disegnate le viste (<main id="view">). */
const viewRoot = document.getElementById("view");

/** Funzione di pulizia della vista corrente (null all'avvio). */
let cleanupCurrentView = null;

/**
 * Vista da mostrare quando l'hash è vuoto o sconosciuto: sul telefono la
 * watchlist (come la schermata iniziale di TradingView), sul PC il grafico
 * (che ha già la watchlist a destra).
 *
 * @returns {string}
 */
function defaultRoute() {
  return wideScreen.matches ? "/chart" : "/watchlist";
}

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
  let path = questionMark >= 0 ? hash.slice(0, questionMark) : hash;
  const query = questionMark >= 0 ? hash.slice(questionMark + 1) : "";

  // Vecchio indirizzo delle impostazioni (es. salvato nei preferiti): mostro
  // la schermata iniziale e apro il pannello sopra. replaceState cambia
  // l'indirizzo senza aggiungere un passo alla cronologia del browser.
  if (path === "/settings") {
    history.replaceState(null, "", "#/");
    route();
    openSettings();
    return;
  }

  if (!ROUTES[path]) {
    path = defaultRoute();
  }
  // Sul PC la watchlist è già accanto al grafico: la schermata a sé non serve.
  if (path === "/watchlist" && wideScreen.matches) {
    path = "/chart";
  }

  // Prima di disegnare la nuova vista "smonto" quella vecchia.
  if (cleanupCurrentView) {
    cleanupCurrentView();
    cleanupCurrentView = null;
  }
  viewRoot.innerHTML = "";

  // Segno nel <body> quale vista è attiva: il CSS lo usa per evidenziare la
  // scheda giusta in basso (es. body[data-view="chart"]).
  document.body.dataset.view = path.slice(1);

  cleanupCurrentView = ROUTES[path](viewRoot, new URLSearchParams(query));
}

// Qualsiasi elemento con l'attributo data-open="settings" (l'ingranaggio in
// alto, i link "impostazioni" nei messaggi) apre il pannello delle impostazioni.
// Invece di collegare ogni elemento, ascolto i clic su tutta la pagina e
// guardo se il clic è avvenuto dentro uno di quegli elementi ("delegation").
// closest() risale dall'elemento cliccato verso l'alto cercando un antenato
// che corrisponde al selettore.
document.addEventListener("click", event => {
  const trigger = event.target.closest('[data-open="settings"]');
  if (trigger) {
    event.preventDefault(); // se è un link, non cambiare indirizzo
    openSettings();
  }
});

// Ridisegno quando cambia l'hash, e una prima volta all'avvio.
window.addEventListener("hashchange", route);
route();

// ---------------------------------------------------------------------------
//  Sincronizzazione con GitHub: icona nella barra in alto + avvio
// ---------------------------------------------------------------------------
const syncBtn = document.querySelector(".sync-btn");

/**
 * Aggiorna l'icona della nuvola secondo lo stato della sincronizzazione.
 * Il colore del pallino lo decide il CSS in base a data-state.
 *
 * @returns {void}
 */
function updateSyncButton() {
  syncBtn.hidden = !isSyncConfigured();
  if (syncBtn.hidden) return;
  const st = readSyncState();
  const n = pendingCount(st);
  syncBtn.dataset.state = st.status;
  const titles = {
    ok: "Sincronizzato con GitHub",
    syncing: "Sincronizzazione in corso…",
    pending: `${n} modifiche in attesa di invio`,
    offline: `Senza rete: ${n} modifiche in attesa`,
    error: "Errore di sincronizzazione: " + st.message,
  };
  syncBtn.title = titles[st.status] || "Sincronizzazione";
  syncBtn.setAttribute("aria-label", syncBtn.title);
}

// Tocco sulla nuvola: sincronizza subito e mostra l'esito; in caso di errore
// apre le impostazioni (riquadro Sincronizzazione) per i dettagli.
syncBtn.addEventListener("click", async () => {
  await syncNow();
  const st = readSyncState();
  if (st.status === "error") {
    openSettings();
  } else if (st.status === "offline") {
    showToast("Senza rete: le modifiche verranno inviate appena possibile.");
  } else {
    showToast("Sincronizzato con GitHub");
  }
});

window.addEventListener(SYNC_STATUS_CHANGED, updateSyncButton);
updateSyncButton();
startSync();

// App installabile: service worker, avviso di nuova versione, installazione.
startPwa();
