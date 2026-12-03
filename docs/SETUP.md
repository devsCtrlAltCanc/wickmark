# Wickmark — guida completa da zero

> *Your tradeprint on every chart.*

Questa guida descrive come rimettere in piedi Wickmark partendo da zero: account, pubblicazione
dell'app, Worker per i dati di mercato, repository privato dei dati, installazione sui
dispositivi e uso quotidiano. Nei comandi e negli indirizzi:

- `<utente>` = nome utente GitHub;
- `<sottodominio>` = sottodominio `workers.dev` assegnato da Cloudflare.

---

## Indice

1. [Come è fatto Wickmark](#1-come-è-fatto-wickmark)
2. [Cosa serve](#2-cosa-serve)
3. [Repository dell'app e GitHub Pages](#3-repository-dellapp-e-github-pages)
4. [Repository privato dei dati](#4-repository-privato-dei-dati)
5. [Worker Cloudflare per i dati di mercato](#5-worker-cloudflare-per-i-dati-di-mercato)
6. [Token GitHub per la sincronizzazione](#6-token-github-per-la-sincronizzazione)
7. [Primo avvio e configurazione](#7-primo-avvio-e-configurazione)
8. [Installazione come app (PC, Android, iPhone)](#8-installazione-come-app)
9. [Uso quotidiano](#9-uso-quotidiano)
10. [Transazioni in Excel](#10-transazioni-in-excel)
11. [Backup e ripristino](#11-backup-e-ripristino)
12. [Modificare e aggiornare l'app](#12-modificare-e-aggiornare-lapp)
13. [Problemi comuni](#13-problemi-comuni)

---

## 1. Come è fatto Wickmark

```
 PC / telefono                         Cloudflare                     Yahoo Finance
┌──────────────────────┐   prezzi    ┌──────────────────────┐        ┌──────────────┐
│ Wickmark (PWA)       │ ──────────► │ Worker               │ ─────► │ API chart /  │
│ GitHub Pages,        │             │ "wickmark-proxy"     │        │ search       │
│ repository pubblico  │             │ proxy + cache        │        └──────────────┘
│                      │ transazioni └──────────────────────┘
│ dati anche nel       │ ──────────► ┌──────────────────────┐
│ browser (offline)    │             │ GitHub: repository   │
└──────────────────────┘             │ PRIVATO dei dati     │
                                     │ trades.json          │
                                     │ watchlist.json       │
                                     └──────────────────────┘
```

| Parte | Dove sta | A cosa serve |
|---|---|---|
| App (HTML/CSS/JS) | repository **pubblico** `wickmark`, pubblicato con GitHub Pages | interfaccia, grafici, calcolo del PMC |
| Worker `wickmark-proxy` | Cloudflare (piano gratuito) | prende i prezzi da Yahoo Finance (il browser non può chiamarlo direttamente) |
| Dati personali | repository **privato** `wickmark-data` | transazioni e watchlist, sincronizzate fra i dispositivi; ogni modifica è un commit |
| Copia locale | browser di ogni dispositivo | funzionamento offline e avvio veloce |

Nessun dato personale sta nel repository pubblico: transazioni e watchlist vivono solo nel
repository privato e nei dispositivi.

---

## 2. Cosa serve

- Un account **GitHub** (gratuito): https://github.com/signup
- Un account **Cloudflare** (gratuito): https://dash.cloudflare.com/sign-up
- Per pubblicare il Worker con il metodo consigliato: **Node.js** (https://nodejs.org, versione LTS).
  Non serve all'app, solo allo strumento `wrangler`.
- **Git** per caricare le modifiche (https://git-scm.com).
- Per l'installazione sul telefono: Chrome su Android, Safari su iPhone.

---

## 3. Repository dell'app e GitHub Pages

1. Su GitHub: **New repository** → nome `wickmark` → **Public** → *Create repository*.
2. Caricare il codice dell'app (questa cartella) nel repository, ramo `main`:
   ```
   git remote add origin https://github.com/<utente>/wickmark.git
   git push -u origin main
   ```
3. Nel repository: **Settings → Pages** → *Source*: **Deploy from a branch** →
   Branch: **main**, cartella **/ (root)** → *Save*.
4. Dopo un paio di minuti l'app è online all'indirizzo
   `https://<utente>.github.io/wickmark/`.

> Il file `WICKMARK.md` (brief con le note personali) è escluso da git: resta solo sul PC.
> Anche `watchlist.json`, `trades.json`, `symbols.json` e la cartella `import/` sono esclusi
> (vedi `.gitignore`), per evitare che dati personali finiscano nel repository pubblico.

---

## 4. Repository privato dei dati

1. Su GitHub: **New repository** → nome `wickmark-data` → **Private** →
   spuntare *Add a README file* → *Create repository*.
2. Non serve creare altro: i file `trades.json` e `watchlist.json` li crea Wickmark al primo
   collegamento (sezione 7).

Ogni modifica fatta nell'app diventa un **commit** in questo repository, con un messaggio del
tipo `add buy 1QZ 5@212.4` o `watchlist: add SAP`. Lo storico dei commit è quindi anche la
cronologia completa delle modifiche e un backup sempre disponibile.

---

## 5. Worker Cloudflare per i dati di mercato

La guida dettagliata è in [`worker/README.md`](../worker/README.md). In sintesi:

1. Nel file `worker/wrangler.toml`, alla voce `ALLOWED_ORIGINS`, indicare l'origine dell'app:
   ```
   ALLOWED_ORIGINS = "https://<utente>.github.io"
   ```
   (solo protocollo e dominio, senza `/wickmark` e senza `/` finale).
2. Da un terminale aperto nella cartella `worker`:
   ```
   npx wrangler login      (solo la prima volta: si apre il browser per autorizzare)
   npx wrangler deploy
   ```
3. Al termine `wrangler` stampa l'indirizzo del Worker:
   `https://wickmark-proxy.<sottodominio>.workers.dev`
4. Verifica: aprendo quell'indirizzo nel browser deve comparire un JSON con
   `"name": "wickmark-proxy"` e la versione.

**Alternativa senza Node:** dashboard Cloudflare → *Workers & Pages* → *Create* → incollare il
contenuto di `worker/worker.js` → *Deploy*, poi aggiungere la variabile `ALLOWED_ORIGINS` in
*Settings → Variables and Secrets* (dettagli in `worker/README.md`).

Il piano gratuito (100.000 richieste al giorno) è più che sufficiente per un utente.

---

## 6. Token GitHub per la sincronizzazione

Il token permette all'app di leggere e scrivere **solo** nel repository dei dati.

1. github.com → foto del profilo → **Settings** → **Developer settings** →
   **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. *Token name*: ad esempio `Wickmark PC` o `Wickmark telefono`.
   *Expiration*: a scelta (ad esempio 1 anno; alla scadenza basta crearne uno nuovo).
3. **Repository access** → **Only select repositories** → `wickmark-data`.
4. **Permissions** → **Repository permissions** → **Contents** → **Read and write**.
   (*Metadata: Read-only* viene aggiunto automaticamente.)
5. **Generate token** e copiare subito il token (inizia con `github_pat_`): GitHub lo mostra
   una sola volta.

Il token si inserisce solo nell'app (sezione 7) e resta memorizzato soltanto nel dispositivo.
Non va mai scritto in file del progetto, in chat o in messaggi di commit.

---

## 7. Primo avvio e configurazione

Aprire `https://<utente>.github.io/wickmark/` (o l'app installata, sezione 8) → ingranaggio **⚙**.

### 7.1 Dati di mercato
- **Indirizzo del Worker Cloudflare**: `https://wickmark-proxy.<sottodominio>.workers.dev`
- **Verifica e salva** → deve comparire "✓ Worker raggiungibile".

### 7.2 Sincronizzazione
- **Utente GitHub**: `<utente>` · **Repository dei dati**: `wickmark-data` · **Token**: quello della sezione 6.
- **Verifica e collega**. Cosa succede:
  - repository ancora vuoto → vengono caricati i dati di questo dispositivo;
  - dispositivo vuoto → vengono scaricati i dati del repository;
  - dati diversi da entrambe le parti → Wickmark chiede quali tenere
    (quelli scartati dal repository restano comunque nello storico dei commit).
- Da questo momento nella barra in alto compare la **nuvola** dello stato (sezione 9.5).

### 7.3 Watchlist
Se la watchlist è vuota:
- **+** in alto nella watchlist (o la lente sul grafico) → ricerca per ticker, nome o ISIN →
  **+** accanto al risultato;
- oppure ⚙ → **Watchlist → Importa watchlist** da un file `watchlist.json` esportato in precedenza.

> Per le azioni USA quotate su Xetra conviene cercare il **ticker tedesco** (es. `1QZ`):
> cercando l'ISIN, Yahoo di solito non mostra la quotazione Xetra (`.DE`).

### 7.4 Storico integrativo
Alcune quotazioni hanno uno storico breve (ad esempio una quotazione Xetra nata da poco).
All'aggiunta di uno strumento così, Wickmark apre la sua scheda e propone uno **storico
integrativo**: un'altra quotazione dello stesso strumento (spesso quella USA convertita in EUR)
che riempie il periodo precedente. I candidati sono ordinati per **affidabilità** (quante volte
il prezzo principale del giorno cade dentro la candela del candidato); quelli con un nome diverso
sono segnalati, perché il ticker può essere stato usato in passato da un'altra società.
Sul grafico le candele dello storico integrativo appaiono **sbiadite**.
La scelta si può cambiare in ogni momento dal pulsante **⋯** sul grafico.

---

## 8. Installazione come app

Wickmark è una **PWA**: una volta installata si apre in una finestra propria (PC) o a schermo
intero (telefono), ha la sua icona, si avvia subito e funziona anche senza rete.

| Dispositivo | Come installare |
|---|---|
| PC (Chrome, Edge) | ⚙ → **App** → **Installa Wickmark**, oppure l'icona "Installa" nella barra degli indirizzi. Poi la si può fissare alla barra delle applicazioni. |
| Android (Chrome) | ⚙ → **App** → **Installa Wickmark**, oppure menù ⋮ → **Installa app**. |
| iPhone / iPad (Safari) | **Condividi** (quadrato con freccia) → **Aggiungi alla schermata Home**. |

Dopo l'installazione:
- su **iPhone** l'app installata ha dati separati da Safari: Worker e sincronizzazione vanno
  configurati **dentro l'app** aperta dall'icona;
- su PC e Android app e sito condividono i dati.

---

## 9. Uso quotidiano

### 9.1 Watchlist
Elenco degli strumenti con ultimo prezzo e variazione del giorno; per quelli posseduti anche
quantità, PMC e P/L non realizzato. Un tocco su una riga apre il grafico.
Sul telefono watchlist e grafico sono due schede (in basso); sul PC la watchlist sta a destra
del grafico e si può nascondere con il pulsante a destra dei timeframe.

### 9.2 Grafico
- **Timeframe** 1H, 4H, 1D, 1W (l'ultimo scelto viene ricordato).
- **Lente** in alto: cambia simbolo. **★**: aggiunge/toglie dalla watchlist.
  **⋯**: scheda dello strumento (storico integrativo, ordine nella watchlist, rimozione).
- **Frecce**: verde sotto la candela = acquisto, rossa sopra = vendita.
  **Pallino giallo** = prezzo esatto della transazione.
- **Linea PMC** blu tratteggiata con l'etichetta sull'asse dei prezzi.
- **PMC storico**: icona a gradini accanto alla riga della posizione (area azzurra sfumata).
- **Riga della posizione** (quantità · PMC · P/L): un tocco apre riepilogo ed elenco delle transazioni.
- Un tocco su una candela con transazioni mostra quelle transazioni.

### 9.3 Registrare una transazione
1. Aprire lo strumento (dalla watchlist).
2. Pulsante blu **+** in basso a sinistra.
3. **Compra** / **Vendi**, data, ora (facoltativa: se vuota vale 12:00), quantità, prezzo
   (proposto: ultima chiusura), commissioni (proposte: quelle dell'ultima transazione), nota.
4. L'anteprima mostra il nuovo PMC (acquisto) o l'utile realizzato (vendita).
   Le vendite oltre la quantità posseduta vengono bloccate.

Per modificare o eliminare: riga della posizione (o tocco sulla candela) → transazione →
**Salva modifiche** / **Elimina**.

> **Strumenti "doppi"** (es. un ETP su Bitcoin e Bitcoin stesso): Wickmark non li collega
> automaticamente. Chi vuole vedere la posizione complessiva su BTC/EUR registra due
> transazioni: una sull'ETP (quote × prezzo per quota) e una su BTC/EUR con i BTC equivalenti
> (quote × entitlement) al prezzo netto ÷ BTC equivalenti.

### 9.4 Commissioni nel PMC
⚙ → **Transazioni** → *Includi le commissioni nel PMC* (attivo di default). Se disattivato, le
commissioni non entrano nel PMC ma vengono sottratte dall'utile realizzato.

### 9.5 Sincronizzazione
È automatica: dopo ogni modifica (circa 1,5 secondi), all'apertura dell'app, al ritorno in
primo piano, ogni 5 minuti e al ritorno della rete. La **nuvola** nella barra in alto:

| Pallino | Significato |
|---|---|
| verde | sincronizzato |
| giallo | modifiche in attesa (ad esempio senza rete): partono da sole appena possibile |
| rosso | errore: un tocco apre le impostazioni con il motivo |

Un tocco sulla nuvola forza una sincronizzazione immediata.
Se due dispositivi modificano i dati quasi insieme, le modifiche si sommano. Solo se il risultato
fosse incoerente (es. una vendita registrata su un dispositivo e gli acquisti eliminati
sull'altro) compare l'errore con il pulsante **Scarta le modifiche locali e ricarica**.

---

## 10. Transazioni in Excel

⚙ → **Transazioni**:

- **Esporta in Excel** crea `Wickmark_transazioni_AAAA-MM-GG.xlsx` con i fogli
  *Transazioni* (con menù a tendina e controvalore calcolato), *Riepilogo*, *Strumenti*, *Istruzioni*.
- **Importa da Excel** legge un file e, prima di applicare, mostra un'anteprima:
  nuove, modificate, invariate, probabili doppioni, presenti in Wickmark ma non nel file.

Regole del file:
- le colonne si riconoscono **per nome** (anche con nomi alternativi: Ticker, ISIN, Prezzo per
  Share, Acq./Vend. …), in qualsiasi ordine; le colonne in più vengono ignorate;
- **ID**: vuoto per le righe nuove; da non modificare nelle righe esistenti;
- **Strumento**: id della watchlist, simbolo Yahoo o ISIN;
- righe senza ID uguali a transazioni già presenti (stesso strumento, giorno, tipo, quantità e
  prezzo) vengono segnalate come **probabili doppioni** e saltate;
- in caso di righe non valide l'import si ferma e indica le righe da correggere.

Così si possono tenere fogli Excel personali di qualsiasi formato e copiare le righe nel file
di Wickmark per importarle.

---

## 11. Backup e ripristino

| Cosa | Come |
|---|---|
| Storico completo | repository `wickmark-data` su GitHub: ogni modifica è un commit (si può tornare a qualsiasi versione dalla cronologia del file) |
| Transazioni (file) | ⚙ → Transazioni → **Esporta in Excel** oppure **Backup JSON** |
| Watchlist (file) | ⚙ → Watchlist → **Esporta watchlist** |
| Ripristino | **Ripristina JSON** / **Importa da Excel** / **Importa watchlist** |

Il ripristino da JSON **sostituisce** tutte le transazioni del dispositivo (e, con la
sincronizzazione attiva, anche quelle del repository).

---

## 12. Modificare e aggiornare l'app

L'app non ha passaggi di compilazione: si modifica un file, si fa commit e push, e GitHub Pages
pubblica la nuova versione in uno o due minuti.

```
git add -A
git commit -m "descrizione della modifica"
git push
```

- All'apertura successiva, oppure ad app aperta (tornando sull'app dopo almeno 15 minuti, o una
  volta all'ora), compare in alto **"Nuova versione disponibile · Aggiorna"**. Si può anche cercare
  a mano da ⚙ → App → **Cerca aggiornamenti**. Il service
  worker (`sw.js`) se ne accorge da solo, non ci sono numeri di versione da aggiornare.
- Prova in locale prima di pubblicare: dalla cartella del progetto
  `python -m http.server 8000`, poi http://localhost:8000 (il Worker accetta sempre `localhost`).
- Test automatici: http://localhost:8000/tests.html (deve dire "N superati, 0 falliti").
- Modifiche al **Worker**: `npx wrangler deploy` dalla cartella `worker`.
- Struttura dei file: vedi [`README.md`](../README.md).

---

## 13. Problemi comuni

| Sintomo | Causa probabile | Cosa fare |
|---|---|---|
| "Worker non raggiungibile" | rete assente, indirizzo errato, oppure il Worker non consente l'indirizzo dell'app (`ALLOWED_ORIGINS`) | verificare la connessione e l'indirizzo in ⚙ → Dati di mercato; se l'app è stata spostata su un altro dominio, aggiornare `ALLOWED_ORIGINS` in `worker/wrangler.toml` e ripubblicare (`npx wrangler deploy`) |
| "Nessun dato per il simbolo …" | simbolo Yahoo inesistente o scritto male | cercarlo con la lente; per Xetra usare il suffisso `.DE` |
| Nuvola rossa: "Token non valido o scaduto" | token scaduto o revocato | creare un nuovo token (sezione 6) e reinserirlo in ⚙ → Sincronizzazione |
| Nuvola rossa: "serve Contents: Read and write" | permessi del token insufficienti | rigenerare il token con *Contents: Read and write* sul repository dei dati |
| Nuvola rossa: "Repository … non trovato" | nome utente/repository errato o token senza accesso a quel repository | controllare i campi e l'accesso del token (*Only select repositories*) |
| Nuvola rossa: "Conflitto con le modifiche di un altro dispositivo" | modifiche incompatibili fatte su due dispositivi | ⚙ → Sincronizzazione → **Scarta le modifiche locali e ricarica**, poi ripetere la modifica |
| Nuvola gialla che non diventa verde | rete assente | si sincronizza da sola al ritorno della rete; un tocco sulla nuvola forza il tentativo |
| Su iPhone l'app installata è vuota | dati separati da Safari | configurare Worker e sincronizzazione dentro l'app installata |
| Dopo un push l'app non cambia | GitHub Pages impiega qualche minuto | attendere, poi riaprire l'app: comparirà "Nuova versione disponibile · Aggiorna" |
| Pallino giallo fuori dalla candela | prezzo eseguito fuori dall'orario della borsa del grafico (es. gettex la sera) oppure errore di battitura | controllare il prezzo nella transazione |
| Avviso "transazioni precedenti alla prima candela" | lo storico della quotazione inizia dopo quelle transazioni | scegliere uno storico integrativo dal pulsante ⋯ |
