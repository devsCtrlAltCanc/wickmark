/**
 * ============================================================================
 *  sw.js — service worker di Wickmark (app installabile, avvio veloce, offline)
 * ============================================================================
 *
 *  COS'È UN SERVICE WORKER
 *  -----------------------
 *  È uno script che il browser installa accanto all'app e che si mette "in
 *  mezzo" fra l'app e la rete: ogni richiesta (un file .js, un'immagine...)
 *  passa da qui, e qui decidiamo se rispondere con la copia salvata (cache) o
 *  andare in rete. Continua a esistere anche ad app chiusa: per questo l'app
 *  installata si apre subito e funziona senza rete.
 *  Paragone: è come un proxy locale con una cache, dedicato a questa app.
 *
 *  COSA METTE IN CACHE
 *  -------------------
 *  - L'"app shell": index.html, CSS, tutti i moduli JS, icone, manifest.
 *  - Le librerie dal CDN (Lightweight Charts, ExcelJS) con versione fissata.
 *  NON mette in cache i dati di mercato (Worker Cloudflare) né GitHub: quelli
 *  hanno le loro regole (§7.5 del brief).
 *
 *  STRATEGIA "STALE-WHILE-REVALIDATE" PER I FILE DELL'APP
 *  ------------------------------------------------------
 *  1. Rispondo SUBITO con la copia salvata (avvio istantaneo, anche offline).
 *  2. Intanto scarico il file dalla rete e aggiorno la copia salvata.
 *  3. Se il file in rete è diverso da quello salvato (ETag diverso), avviso
 *     l'app: compare "Nuova versione disponibile · Aggiorna".
 *  Lo stesso confronto si può chiedere ad app aperta, senza ricaricarla: js/pwa.js
 *  manda il messaggio "wickmark-check" (vedi checkForUpdate più sotto).
 *  Così, dopo un "git push", non serve cambiare numeri di versione a mano:
 *  la novità viene trovata da sola alla prima apertura successiva.
 *
 *  QUANDO SI CAMBIA QUESTO FILE
 *  ----------------------------
 *  Il browser controlla sw.js a ogni apertura: se è cambiato installa la
 *  nuova versione. CACHE_VERSION va aumentato solo per forzare una pulizia
 *  completa delle copie salvate (di solito non serve).
 * ============================================================================
 */

const CACHE_VERSION = 1;
const SHELL_CACHE = `wickmark-shell-v${CACHE_VERSION}`;
const CDN_CACHE = `wickmark-cdn-v${CACHE_VERSION}`;

/**
 * File dell'app salvati subito all'installazione (servono per il primo avvio
 * senza rete). Se si aggiunge un file e ci si dimentica di elencarlo qui non
 * succede nulla di grave: viene salvato comunque la prima volta che si usa.
 */
const SHELL_FILES = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/app.css",
  "./js/api-github.js", "./js/api-market.js", "./js/app.js", "./js/candles.js", "./js/chart.js",
  "./js/config.js", "./js/excel-format.js", "./js/excel.js", "./js/format.js", "./js/pmc.js",
  "./js/pwa.js", "./js/store.js", "./js/sync-ops.js", "./js/sync-queue.js", "./js/sync.js",
  "./js/ui-chart.js", "./js/ui-settings.js", "./js/ui-sheet.js", "./js/ui-symbol-search.js",
  "./js/ui-symbol-sheet.js", "./js/ui-trade-form.js", "./js/ui-watchlist.js",
  "./icons/icon.svg", "./icons/icon-192.png", "./icons/icon-512.png",
  "./icons/icon-maskable-192.png", "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png", "./icons/favicon-32.png",
];

/** Libreria dei grafici: indispensabile anche offline. */
const CDN_FILES = [
  "https://cdn.jsdelivr.net/npm/lightweight-charts@5.3.0/dist/lightweight-charts.standalone.production.mjs",
];

// ---------------------------------------------------------------------------
//  Installazione: salvo l'app shell
// ---------------------------------------------------------------------------
// "self" nel service worker è il service worker stesso (come "window" nella pagina).
// event.waitUntil(promessa): il browser aspetta che la promessa finisca prima
// di considerare conclusa la fase.
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    // cache: "no-cache" → chiedo al server la versione attuale, non quella
    // eventualmente rimasta nella cache HTTP del browser.
    await shell.addAll(SHELL_FILES.map(url => new Request(url, { cache: "no-cache" })));
    const cdn = await caches.open(CDN_CACHE);
    await cdn.addAll(CDN_FILES);
    // Attivo subito la nuova versione del service worker.
    await self.skipWaiting();
  })());
});

// ---------------------------------------------------------------------------
//  Attivazione: cancello le cache di versioni precedenti
// ---------------------------------------------------------------------------
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keep = [SHELL_CACHE, CDN_CACHE];
    for (const name of await caches.keys()) {
      if (!keep.includes(name)) await caches.delete(name);
    }
    // Prendo il controllo anche delle pagine già aperte.
    await self.clients.claim();
  })());
});

// ---------------------------------------------------------------------------
//  Richieste
// ---------------------------------------------------------------------------
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return; // PUT verso GitHub ecc.: rete normale

  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    // Apertura della pagina (anche da icona): rispondo con index.html.
    const isAppPage = request.mode === "navigate" &&
      (url.pathname.endsWith("/") || url.pathname.endsWith("/index.html"));
    const key = isAppPage ? new URL("./index.html", self.registration.scope).href : url.href;
    event.respondWith(staleWhileRevalidate(event, key));
    return;
  }

  if (url.hostname === "cdn.jsdelivr.net") {
    // Librerie con versione fissata nell'URL: non cambiano mai → prima la cache.
    event.respondWith(cacheFirst(request));
    return;
  }
  // Tutto il resto (Worker Cloudflare, api.github.com, ...) va in rete
  // senza passare dalla cache: non chiamo respondWith.
});

/**
 * Risponde con la copia salvata e intanto la aggiorna dalla rete.
 *
 * @param {FetchEvent} event
 * @param {string}     key    URL da usare come chiave della cache.
 * @returns {Promise<Response>}
 */
async function staleWhileRevalidate(event, key) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(key, { ignoreSearch: true });

  const fromNetwork = fetch(key, { cache: "no-cache" })
    .then(async response => {
      if (response.ok) {
        const changed = cached && isDifferent(cached, response);
        await cache.put(key, response.clone());
        if (changed) announceUpdate();
      }
      return response;
    })
    .catch(() => null); // senza rete: pazienza, uso la copia salvata

  if (cached) {
    // Rispondo subito; l'aggiornamento continua "in background".
    event.waitUntil(fromNetwork);
    return cached;
  }
  const response = await fromNetwork;
  return response || offlinePage();
}

/**
 * Prima la cache, poi la rete (salvando la risposta per la volta dopo).
 *
 * @param {Request} request
 * @returns {Promise<Response>}
 */
async function cacheFirst(request) {
  const cache = await caches.open(CDN_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

// ---------------------------------------------------------------------------
//  Controllo degli aggiornamenti ad app aperta
// ---------------------------------------------------------------------------
// La pagina manda un messaggio con una "porta" (MessageChannel) su cui ricevere
// la risposta: come un numero di telefono a cui richiamare.
self.addEventListener("message", event => {
  if (!event.data || event.data.type !== "wickmark-check") return;
  const port = event.ports[0];
  event.waitUntil(checkForUpdate().then(
    changed => port.postMessage({ changed: changed }),
    err => port.postMessage({ error: String(err) }),
  ));
});

/**
 * Riscarica i file salvati dell'app e li confronta con le copie.
 * Le copie si sostituiscono solo alla fine, se TUTTE le richieste sono riuscite:
 * così, se cade la rete a metà, non restano file vecchi e nuovi mescolati.
 * Se un file non è cambiato il server risponde "304" e non si scarica nulla.
 *
 * @returns {Promise<boolean>} true se almeno un file è cambiato.
 */
async function checkForUpdate() {
  const cache = await caches.open(SHELL_CACHE);
  const results = await Promise.all((await cache.keys()).map(async request => ({
    request: request,
    cached: await cache.match(request),
    fresh: await fetch(request.url, { cache: "no-cache" }),
  })));
  const changed = results.filter(r => r.fresh.ok && r.cached && isDifferent(r.cached, r.fresh));
  for (const r of changed) await cache.put(r.request, r.fresh);
  if (changed.length > 0) announceUpdate();
  return changed.length > 0;
}

/**
 * Dice se la risposta della rete è una versione diversa di quella salvata,
 * confrontando l'ETag (l'"impronta" che GitHub Pages assegna a ogni file).
 *
 * @param {Response} cached
 * @param {Response} fresh
 * @returns {boolean}
 */
function isDifferent(cached, fresh) {
  const a = cached.headers.get("etag") || cached.headers.get("last-modified");
  const b = fresh.headers.get("etag") || fresh.headers.get("last-modified");
  return !!(a && b && a !== b);
}

/** Timer per avvisare l'app una sola volta anche se cambiano più file. */
let announceTimer = null;

/**
 * Avvisa tutte le finestre dell'app che c'è una nuova versione (js/pwa.js
 * mostra il pulsante "Aggiorna").
 *
 * @returns {void}
 */
function announceUpdate() {
  clearTimeout(announceTimer);
  announceTimer = setTimeout(async () => {
    for (const client of await self.clients.matchAll({ type: "window" })) {
      client.postMessage({ type: "wickmark-update" });
    }
  }, 800);
}

/**
 * Pagina minima mostrata se l'app non è mai stata salvata e manca la rete.
 *
 * @returns {Response}
 */
function offlinePage() {
  return new Response(
    "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>" +
    "<body style='background:#131722;color:#d1d4dc;font-family:system-ui;padding:24px'>" +
    "<h1>Wickmark</h1><p>Nessuna connessione, e l'app non è ancora stata salvata su questo dispositivo. " +
    "Riprovare quando torna la connessione.</p></body>",
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
}
