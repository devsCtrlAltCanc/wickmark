/**
 * ============================================================================
 *  pwa.js — l'app installabile: service worker, installazione, aggiornamenti
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  - registra il service worker (sw.js), che rende l'app veloce e usabile
 *    offline;
 *  - quando sw.js trova una nuova versione dell'app (dopo un push), mostra
 *    in basso l'avviso "Nuova versione disponibile · Aggiorna";
 *  - gestisce il pulsante "Installa Wickmark" delle impostazioni: su PC
 *    (Chrome/Edge) e Android il browser offre l'installazione con l'evento
 *    "beforeinstallprompt"; su iPhone non esiste e si mostrano le istruzioni.
 *
 *  COS'È UNA PWA (Progressive Web App)
 *  -----------------------------------
 *  Un sito che, grazie al manifest (manifest.webmanifest) e al service
 *  worker, si può installare come un'app: icona propria, finestra senza barra
 *  del browser, avvio veloce, funzionamento offline. Nessuno store di mezzo.
 * ============================================================================
 */

/** Evento lanciato quando cambia la possibilità di installare l'app. */
export const INSTALL_CHANGED = "wickmark:install-changed";

/**
 * L'evento "beforeinstallprompt" conservato per usarlo quando l'utente preme
 * "Installa" (il browser permette di mostrarlo solo dopo un gesto dell'utente).
 */
let deferredPrompt = null;

/**
 * Avvia tutto (chiamata una volta da app.js).
 *
 * @returns {void}
 */
export function startPwa() {
  // Il browser segnala che l'app si può installare: salvo l'evento.
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault(); // niente banner automatico: decide l'utente dalle impostazioni
    deferredPrompt = event;
    window.dispatchEvent(new CustomEvent(INSTALL_CHANGED));
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    window.dispatchEvent(new CustomEvent(INSTALL_CHANGED));
  });

  // "serviceWorker" in navigator: il browser supporta i service worker?
  // (sì in tutti i browser moderni, ma solo su https o localhost)
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", event => {
      if (event.data && event.data.type === "wickmark-update") showUpdateBanner();
    });
    navigator.serviceWorker.register("./sw.js").catch(err => {
      console.warn("Service worker non registrato:", err);
    });
  }
}

/**
 * L'app è aperta come app installata (finestra propria), non nel browser?
 *
 * @returns {boolean}
 */
export function isStandalone() {
  // matchMedia legge le "media query" del CSS; navigator.standalone è la
  // versione di Safari su iPhone.
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

/**
 * Il dispositivo è un iPhone/iPad (dove l'installazione si fa a mano da Safari)?
 *
 * @returns {boolean}
 */
export function isIOS() {
  // Gli iPad recenti si presentano come "Macintosh" ma hanno lo schermo touch.
  return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
}

/**
 * Il browser permette di installare l'app adesso, con un pulsante?
 *
 * @returns {boolean}
 */
export function canPromptInstall() {
  return deferredPrompt !== null;
}

/**
 * Mostra la richiesta di installazione del browser.
 *
 * @returns {Promise<boolean>} true se l'utente ha accettato.
 */
export async function promptInstall() {
  if (!deferredPrompt) return false;
  const event = deferredPrompt;
  deferredPrompt = null; // si può usare una sola volta
  event.prompt();
  const choice = await event.userChoice;
  window.dispatchEvent(new CustomEvent(INSTALL_CHANGED));
  return choice.outcome === "accepted";
}

/**
 * Mostra in basso l'avviso di nuova versione, con il pulsante "Aggiorna"
 * che ricarica l'app (i file nuovi sono già stati salvati da sw.js).
 *
 * @returns {void}
 */
function showUpdateBanner() {
  if (document.querySelector(".update-banner")) return; // già visibile
  const banner = document.createElement("div");
  banner.className = "update-banner";
  banner.setAttribute("role", "status");
  banner.innerHTML = `<span>Nuova versione</span>
    <button type="button" class="btn btn-primary">Aggiorna</button>
    <button type="button" class="icon-btn" aria-label="Più tardi">✕</button>`;
  banner.querySelector(".btn").addEventListener("click", () => location.reload());
  banner.querySelector(".icon-btn").addEventListener("click", () => banner.remove());
  document.body.appendChild(banner);
}
