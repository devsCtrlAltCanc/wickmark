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
 *    sotto la barra in alto l'avviso "Nuova versione disponibile · Aggiorna";
 *  - la cerca anche ad app aperta: tornando sull'app e una volta all'ora.
 *    L'app non si ricarica MAI da sola: decide chi la usa, con "Aggiorna";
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

/** Tornando sull'app, tempo minimo fra un controllo e l'altro (millisecondi). */
const CHECK_MIN_MS = 15 * 60 * 1000;

/** Con l'app sempre aperta, ogni quanto controllare (millisecondi). */
const CHECK_EVERY_MS = 60 * 60 * 1000;

/** Quando è stato fatto l'ultimo controllo (l'avvio ne fa già uno, in sw.js). */
let lastCheck = Date.now();

/** true = c'è una versione nuova già scaricata: basta ricaricare l'app. */
let updateReady = false;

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
    // Se cambia sw.js stesso, il nuovo service worker prende il controllo e ha
    // già salvato i file nuovi: anche questa è una nuova versione. Alla prima
    // installazione (nessun controller all'avvio) invece non c'è nulla da dire.
    if (navigator.serviceWorker.controller) {
      navigator.serviceWorker.addEventListener("controllerchange", showUpdateBanner);
    }
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && Date.now() - lastCheck > CHECK_MIN_MS) checkForUpdates();
    });
    setInterval(() => {
      if (!document.hidden) checkForUpdates();
    }, CHECK_EVERY_MS);
    navigator.serviceWorker.register("./sw.js").catch(err => {
      console.warn("Service worker non registrato:", err);
    });
  }
}

/**
 * Cerca una nuova versione senza ricaricare l'app. Se c'è, compare l'avviso.
 *
 * @returns {Promise<"update"|"current"|"error">} update = nuova versione pronta,
 *          current = app aggiornata, error = controllo non riuscito (es. senza rete).
 */
export async function checkForUpdates() {
  if (updateReady) return "update";
  lastCheck = Date.now();
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const worker = navigator.serviceWorker.controller;
    if (!registration || !worker) return "error";

    // 1) È cambiato sw.js? (l'avviso lo mostra "controllerchange")
    await registration.update();
    if (registration.installing || registration.waiting) return "update";

    // 2) Sono cambiati gli altri file? Lo chiedo al service worker e aspetto la
    //    risposta, al massimo 20 secondi.
    const answer = await new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = event => resolve(event.data);
      setTimeout(() => reject(new Error("nessuna risposta")), 20000);
      worker.postMessage({ type: "wickmark-check" }, [channel.port2]);
    });
    if (answer.error) throw new Error(answer.error);
    return answer.changed ? "update" : "current";
  } catch (err) {
    console.warn("Controllo aggiornamenti non riuscito:", err);
    return "error";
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
 * Mostra l'avviso di nuova versione, con il pulsante "Aggiorna" che ricarica
 * l'app (i file nuovi sono già stati salvati da sw.js). È una striscia fra la
 * barra in alto e la schermata: fa parte della pagina e non copre nulla.
 *
 * @returns {void}
 */
function showUpdateBanner() {
  updateReady = true;
  if (document.querySelector(".update-banner")) return; // già visibile
  const banner = document.createElement("div");
  banner.className = "update-banner";
  banner.setAttribute("role", "status");
  banner.innerHTML = `
    <svg class="update-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none"
         stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 4v11"/><polyline points="7 10.5 12 15.5 17 10.5"/><path d="M5 20h14"/></svg>
    <span class="update-text">Nuova versione disponibile</span>
    <button type="button" class="btn btn-primary">Aggiorna</button>
    <button type="button" class="icon-btn" aria-label="Più tardi" title="Più tardi">✕</button>`;
  banner.querySelector(".btn").addEventListener("click", () => location.reload());
  banner.querySelector(".icon-btn").addEventListener("click", () => banner.remove());
  document.querySelector(".topbar").after(banner); // after() = subito dopo quell'elemento
}
