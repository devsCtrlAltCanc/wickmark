# wickmark-proxy: il Cloudflare Worker di Wickmark

Il Worker fa da intermediario tra la PWA e Yahoo Finance. Il browser non può chiamare
Yahoo direttamente (CORS), quindi la PWA chiama il Worker, il Worker chiama Yahoo,
mette in cache la risposta e restituisce i dati già ripuliti.

Contenuto della cartella:

| File | A cosa serve |
|---|---|
| `worker.js` | il codice del Worker (endpoint `/chart`, `/search`, `/quote`, `/gapfill-candidates`) |
| `wrangler.toml` | la configurazione usata da `wrangler`, lo strumento di Cloudflare per pubblicare |
| `README.md` | questa guida |

---

## 1. Prerequisiti

- Un account Cloudflare (gratuito): https://dash.cloudflare.com/sign-up
- **Node.js** installato (serve solo per usare `npx wrangler`; l'app non ha bisogno di Node).
  Per controllare: `node --version` in un terminale.

---

## 2. Pubblicare con wrangler (metodo consigliato)

Apri un terminale (Git Bash o PowerShell) **nella cartella `worker`** del progetto.

### 2.1 Login (solo la prima volta)
```
npx wrangler login
```
Si apre il browser: accedi a Cloudflare e clicca **Allow**. Le credenziali restano sul PC
(nella cartella utente, non nel progetto).

### 2.2 Pubblicazione
```
npx wrangler deploy
```
Alla fine wrangler stampa l'indirizzo del Worker, per esempio:
```
https://wickmark-proxy.<tuo-sottodominio>.workers.dev
```
Se è il primo Worker dell'account, wrangler può chiederti di scegliere il sottodominio
`workers.dev`. Ogni volta che modifichi `worker.js` basta ripetere `npx wrangler deploy`.

### 2.3 Prova in locale (facoltativa)
```
npx wrangler dev
```
Avvia il Worker sul PC all'indirizzo http://127.0.0.1:8787, senza pubblicarlo. Utile per
provare modifiche al codice prima del deploy. Si ferma con `Ctrl+C`.

---

## 3. Pubblicare dalla dashboard (alternativa senza Node)

1. Dashboard Cloudflare → **Workers & Pages** → **Create application** → **Start with Hello World!**
   (o "Create Worker").
2. Nome: `wickmark-proxy` → **Deploy**.
3. **Edit code**: cancella il codice di esempio, incolla tutto il contenuto di `worker.js` → **Deploy**.
4. Imposta la variabile delle origini (vedi §4).

---

## 4. La variabile `ALLOWED_ORIGINS`

Indica quali siti possono chiamare il Worker dal browser. Il valore è l'**origine** della
PWA, cioè protocollo + dominio, **senza** percorso e senza `/` finale:

```
https://devsctrlaltcanc.github.io
```

Più origini si separano con una virgola. `http://localhost:<porta>` e `http://127.0.0.1:<porta>`
sono sempre consentiti, per lo sviluppo.

- **Con wrangler:** è già in `wrangler.toml`, nella sezione `[vars]`. Se la cambi, rifai il deploy.
- **Dalla dashboard:** Worker → **Settings** → **Variables and Secrets** → **Add** →
  tipo *Text*, nome `ALLOWED_ORIGINS`, valore come sopra → **Deploy**.

> ⚠️ Se pubblichi con wrangler, le variabili di `wrangler.toml` **sovrascrivono** quelle
> impostate a mano nella dashboard. Usa un metodo solo.

**Cosa protegge davvero:** il CORS impedisce ad *altri siti web* di usare il tuo Worker dal
browser dei loro visitatori. Le richieste senza header `Origin` (un URL aperto a mano nel
browser, `curl`) vengono accettate apposta, per poter fare i test. Il Worker non espone
dati personali: restituisce solo prezzi pubblici.

---

## 5. Verificare che funzioni

Apri questi indirizzi nel browser, sostituendo `<URL>` con l'indirizzo del tuo Worker:

| Prova | Cosa aspettarsi |
|---|---|
| `<URL>/` | `{"name":"wickmark-proxy","version":"1.0.0",...}` |
| `<URL>/chart?symbol=SXR8.DE&interval=1d&range=1mo` | JSON con `"currency":"EUR"` e una lista `candles` |
| `<URL>/chart?symbol=COIN&interval=1d&range=1mo&fx=EURUSD=X` | `"converted":true`, prezzi in EUR |
| `<URL>/search?q=1QZ` | lista di risultati, tra cui `1QZ.DE` (XETRA) |
| `<URL>/quote?symbols=SXR8.DE,BTC-EUR` | ultimo prezzo e variazione del giorno |
| `<URL>/chart?symbol=NONESISTE.DE` | errore 404 in JSON: `{"error":"symbol_not_found",...}` |

**Verificare la cache:** negli strumenti per sviluppatori del browser (F12 → Network), ogni
risposta ha l'header `X-Wickmark-Cache`:
- `MISS`: dati appena chiesti a Yahoo;
- `HIT-MEMORY` / `HIT-EDGE`: dati presi dalla cache (memoria del Worker o cache di Cloudflare).

Ricaricando la stessa pagina entro un minuto dovresti vedere un `HIT-...`.

---

## 6. Riferimento degli endpoint

### `GET /chart`
| Parametro | Obbligatorio | Valori |
|---|---|---|
| `symbol` | sì | simbolo Yahoo, es. `SXR8.DE`, `BTC-EUR`, `GC=F` |
| `interval` | no (default `1d`) | `1h`, `1d`, `1wk` (il 4H lo calcola la PWA dalle candele 1h) |
| `range` | no | `1h`: da `1d` a `2y` (default `6mo`) · `1d`: da `1mo` a `max` (default `2y`) · `1wk`: da `1y` a `max` (default `10y`) |
| `fx` | no | coppia `EURxxx=X` (es. `EURUSD=X`): converte in EUR un titolo quotato in `xxx` |
| `gapfill` | no | simbolo "storico integrativo" (es. `GLXY`): le sue candele riempiono il periodo **prima** della prima candela di `symbol` |
| `gapfx` | no | coppia `EURxxx=X` per convertire in EUR lo storico integrativo (es. `EURUSD=X`). Serve se lo storico integrativo non è nella stessa valuta di `symbol` |

Risposta:
```json
{
  "symbol": "SXR8.DE", "name": "iShares Core S&P 500 UCITS ETF USD (Acc)",
  "currency": "EUR", "exchange": "GER", "exchangeName": "XETRA",
  "timezone": "Europe/Berlin", "priceHint": 2, "firstTradeDate": 1274252400,
  "interval": "1d", "range": "2y",
  "converted": false,
  "candles": [ { "time": 1796112000, "open": 729, "high": 729.36, "low": 727.62, "close": 728.72, "volume": 12028 } ]
}
```
Con `fx` si aggiungono `"originalCurrency": "USD"` e `"fx": "EURUSD=X"`.

`priceHint` = decimali usati da Yahoo per i prezzi. `firstTradeDate` = inizio dello storico del
simbolo su Yahoo (secondi Unix), utile per capire se lo storico è "corto".

Con `gapfill` (esempio: `/chart?symbol=0P0.DE&interval=1d&range=max&gapfill=GLXY&gapfx=EURUSD=X`)
la risposta contiene **un'unica serie "cucita"**: candele dello storico integrativo fino al giorno (o alla
settimana) precedente la prima candela di `symbol`, poi quelle di `symbol`. Campi in più:
```json
"primaryFrom": 1793606400,
"gapFill": { "symbol": "GLXY", "name": "...", "exchangeName": "NasdaqGS", "timezone": "America/New_York",
             "originalCurrency": "USD", "fx": "EURUSD=X", "count": 367 }
```
`primaryFrom` è l'orario della prima candela "vera": la PWA disegna sbiadite le candele precedenti
e una linea verticale "da qui: XETRA". Se lo storico integrativo non è disponibile la richiesta **non**
fallisce: arrivano solo le candele di `symbol` e un campo `"gapFillError": { "error", "message" }`.

Cosa fa il Worker sulle candele:
- scarta quelle con valori mancanti (Yahoo ne invia, soprattutto nelle ore senza scambi);
- arrotonda i prezzi ai decimali usati da Yahoo (704.3800048828125 → 704.38);
- ordina per orario e rimuove i duplicati;
- unisce alla candela precedente il "tick" finale che Yahoo aggiunge con l'orario attuale
  (es. 10:14 dentro la candela delle 10:00);
- con `fx`, per ogni candela usa il cambio dell'ultima candela di cambio disponibile a
  quell'orario: `prezzo EUR = prezzo USD / EURUSD`;
- con `range=max` chiede a Yahoo il periodo esplicito `period1=0&period2=<adesso>`: con
  `range=max` Yahoo **ignora l'intervallo** e sceglie lui la granularità (es. chiedi `1wk` e
  ricevi candele giornaliere o mensili). Scoperto alla milestone 2.

### `GET /search?q=...`
Ricerca per ISIN, ticker o nome. Risposta: `{ "query": "...", "results": [ { "symbol", "name", "exchange", "exchangeName", "type", "typeName" } ] }`.

> Nota pratica: cercando l'**ISIN** di un'azione USA, Yahoo restituisce di solito la quotazione
> USA e alcune borse tedesche minori, ma **non** la quotazione Xetra (`.DE`). Per trovarla
> conviene cercare il ticker tedesco (es. `1QZ`).

### `GET /quote?symbols=A,B,C`
Fino a 25 simboli. Risposta: `{ "quotes": [ { "symbol", "name", "currency", "price", "previousClose", "change", "changePercent", "time" } ], "errors": [ { "symbol", "error" } ] }`.

### `GET /gapfill-candidates?symbol=0P0.DE`
Propone i possibili "storici integrativi" per un simbolo con storico corto, ordinati per affidabilità.
Cerca su Yahoo il nome dello strumento, tiene azioni ed ETF con uno storico **più lungo** e, per
ognuno, calcola l'affidabilità: nei 6 mesi recenti, % di giorni in cui la chiusura del simbolo
principale cade fra minimo e massimo della candela del candidato (convertita in EUR se serve).
```json
{ "symbol": "0P0.DE", "name": "Galaxy Digital Inc.", "currency": "EUR", "firstTradeDate": 1793347200,
  "candidates": [ { "symbol": "GLXY", "name": "Galaxy Digital", "exchangeName": "NasdaqGS", "type": "EQUITY",
                    "currency": "USD", "fx": "EURUSD=X", "firstTradeDate": 1747402200,
                    "reliability": 100, "overlapDays": 20, "nameMatch": true } ] }
```
`nameMatch: false` = il nome è diverso da quello dello strumento: può essere un ticker riusato da
un'altra società (caso reale: `0P0.SG`, storico dal 2021 di "Aerie Pharmaceuticals"). A parità di
affidabilità questi candidati vanno in fondo.

### Errori
Sempre JSON, con lo status HTTP corretto:
```json
{ "error": "symbol_not_found", "message": "Nessun dato per il simbolo X", "detail": "..." }
```
Codici: `bad_symbol`, `bad_interval`, `bad_range`, `bad_fx`, `bad_gapfill`, `bad_gapfx`,
`currency_mismatch`, `bad_query`,
`bad_symbols`, `too_many_symbols` (400) · `origin_not_allowed` (403) · `not_found`,
`symbol_not_found` (404) · `method_not_allowed` (405) · `upstream_error`,
`upstream_unreachable`, `upstream_bad_response`, `fx_unavailable` (502) · `internal_error` (500).

---

## 7. Cache

| Dati | Durata |
|---|---|
| candele 1h, quotazioni | 60 secondi |
| candele 1d e 1wk | 15 minuti |
| ricerca | 1 ora |

La cache ha due livelli: la memoria del Worker (veloce, ma si svuota quando Cloudflare
spegne l'istanza) e la Cache API di Cloudflare (condivisa nel data center). La
documentazione Cloudflare non dice chiaramente se la Cache API funziona sui domini
`*.workers.dev`: per questo i livelli sono due, e l'header `X-Wickmark-Cache` mostra quale
ha risposto.

## 8. Limiti del piano gratuito

100.000 richieste al giorno e circa 10 ms di CPU per richiesta: per un solo utente sono più
che sufficienti. Il periodo massimo per le candele orarie è limitato a 2 anni, anche per non
superare il limite di CPU con risposte troppo grandi.
