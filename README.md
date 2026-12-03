# Wickmark

> *Your tradeprint on every chart.*

Web app (PWA) che mostra grafici a candele e le transazioni di acquisto/vendita
dell'utente, con la linea del prezzo medio di carico (PMC).

**Guida completa** (account, pubblicazione, Worker, sincronizzazione, installazione, uso,
problemi comuni): [`docs/SETUP.md`](docs/SETUP.md).

## Installare l'app

Wickmark è una **PWA**: si installa dal sito https://devsctrlaltcanc.github.io/wickmark/ e poi si
apre come un'app (finestra propria, icona, avvio veloce, funziona anche senza rete).

- **PC (Chrome o Edge):** icona "Installa" nella barra degli indirizzi, oppure
  **Impostazioni (⚙) → App → Installa Wickmark**. Si apre in una finestra a sé e si può fissare
  alla barra delle applicazioni.
- **Android (Chrome):** menù ⋮ → **Installa app** (oppure Impostazioni → App → Installa Wickmark).
- **iPhone / iPad (Safari):** tocca **Condividi** → **Aggiungi alla schermata Home**.

Dopo l'installazione:
- quando viene pubblicata una nuova versione compare **"Nuova versione disponibile · Aggiorna"**;
- su iPhone l'app installata ha dati separati da Safari: collega la sincronizzazione GitHub
  (Impostazioni → Sincronizzazione) anche lì.

## Struttura

| Percorso | Contenuto |
|---|---|
| `index.html` | l'unica pagina dell'app (scheletro: barra in alto + contenitore delle viste) |
| `manifest.webmanifest` | "carta d'identità" dell'app installabile: nome, icone, colori |
| `sw.js` | service worker: copia dell'app sul dispositivo (avvio veloce, offline), avviso di nuova versione |
| `icons/` | icone dell'app (SVG originali e PNG per Android, iPhone, favicon) |
| `js/pwa.js` | registrazione del service worker, pulsante "Installa", avviso "Aggiorna" |
| `css/app.css` | aspetto (tema scuro in stile TradingView) |
| `js/app.js` | avvio e "router": sceglie la vista in base all'indirizzo (`#/watchlist`, `#/chart`, `#/settings`) |
| `js/ui-watchlist.js` | watchlist (schermata a sé sul telefono, colonna a destra del grafico sul PC) |
| `js/ui-chart.js` | vista Grafico: simbolo, stella, timeframe, righe informative |
| `js/ui-symbol-search.js` | ricerca dei simboli e aggiunta alla watchlist |
| `js/ui-symbol-sheet.js` | scheda dello strumento: storico integrativo, posizione, rimozione |
| `js/ui-sheet.js` | pannello dal basso ("bottom sheet") e avvisi brevi |
| `js/ui-settings.js` | vista Impostazioni (Worker, export/import della watchlist) |
| `js/store.js` | watchlist (formato `symbols.json`, §6.1) e transazioni (`trades.json`, §6.2) salvate nel browser |
| `js/pmc.js` | calcolo del PMC (costo medio ponderato), modulo puro e testato |
| `js/ui-trade-form.js` | form delle transazioni (nuova, modifica, elimina) ed elenco per strumento |
| `js/excel.js` | esportazione e importazione delle transazioni in Excel (libreria ExcelJS, caricata solo quando serve) |
| `js/sync.js` | sincronizzazione con il repository privato dei dati su GitHub (invio, download, conflitti) |
| `js/sync-queue.js` | coda delle modifiche in attesa e stato della sincronizzazione |
| `js/sync-ops.js` | modifiche in coda e come riapplicarle sulla versione di GitHub, modulo puro e testato |
| `js/api-github.js` | lettura/scrittura dei file nel repository dati (GitHub Contents API) |
| `js/excel-format.js` | regole del formato Excel di Wickmark (colonne per nome, date, doppioni), modulo puro e testato |
| `js/chart.js` | disegno del grafico con Lightweight Charts |
| `js/api-market.js` | chiamate al Worker (dati di mercato) |
| `js/candles.js` | calcoli sulle candele (aggregazione 4H, aggancio delle transazioni), modulo puro e testato |
| `js/config.js` | impostazioni salvate nel browser (`localStorage`) |
| `js/format.js` | numeri e date in formato italiano |
| `tests.html` | test automatici eseguiti nel browser |
| `worker/` | il Cloudflare Worker che fa da proxy verso Yahoo Finance (vedi `worker/README.md`) |

Nessun framework e nessuna build: si modifica un file, si fa commit e GitHub Pages pubblica.

## Provare in locale

I moduli JavaScript (`import`/`export`) non funzionano aprendo `index.html` con doppio clic
(`file://`): serve un piccolo server web. Dalla cartella del progetto:

```
python -m http.server 8000
```

poi apri http://localhost:8000. Il Worker accetta sempre le richieste da `localhost`.
Al primo avvio vai in **Impostazioni** (⚙) e inserisci l'indirizzo del Worker.

Per caricare la watchlist: **Impostazioni → Importa watchlist** (il file `watchlist.json` con i
propri strumenti non sta nel repo pubblico: è escluso da `.gitignore`).

Sincronizzazione fra dispositivi: **Impostazioni → Sincronizzazione** (utente GitHub, repository
dei dati, token fine-grained con permesso *Contents: Read and write* solo su quel repository).
Nel repository i dati stanno in `trades.json` e `watchlist.json`; ogni modifica è un commit.

Indirizzi utili:
- `#/watchlist` — watchlist (sul PC è già a destra del grafico)
- `#/chart?symbol=SXR8.DE` — grafico di un simbolo Yahoo
- `#/chart?symbol=COIN&fx=EURUSD=X` — titolo USA convertito in EUR
- `#/chart?symbol=0P0.DE&gapfill=GLXY&gapfx=EURUSD=X` — con "storico integrativo" per lo storico mancante
- `tests.html` — test automatici
