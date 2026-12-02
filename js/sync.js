/**
 * ============================================================================
 *  sync.js — sincronizzazione dei dati con il repository privato su GitHub
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Tiene allineati i dati di questo dispositivo con i file trades.json e
 *  watchlist.json nel repository privato (es. "wickmark-data"), così PC e
 *  telefono vedono le stesse cose.
 *
 *  COME FUNZIONA (per ogni file)
 *  -----------------------------
 *  1. Legge il file da GitHub (contenuto + sha).
 *  2. Se NON ci sono modifiche locali in coda: se il file su GitHub è cambiato
 *     (sha diverso da quello noto) lo copia in locale → novità da altri dispositivi.
 *  3. Se CI SONO modifiche in coda: le riapplica sopra la versione appena
 *     letta (sync-ops.js), controlla che il risultato sia coerente (nessuna
 *     vendita oltre il posseduto) e lo scrive con un commit.
 *     Se GitHub risponde "conflitto" (un altro dispositivo ha scritto fra la
 *     lettura e la scrittura), rilegge e riprova UNA volta (§7.4 del brief);
 *     se non basta, segnala l'errore.
 *  4. Senza rete: la coda resta salvata e si riprova quando la rete torna.
 *
 *  QUANDO SI SINCRONIZZA (startSync)
 *  ---------------------------------
 *  All'avvio, ~1,5 s dopo ogni modifica, quando l'app torna in primo piano,
 *  quando torna la rete, ogni 5 minuti se l'app è aperta, e toccando l'icona
 *  della nuvola nella barra in alto.
 * ============================================================================
 */

import { getConfig, setConfig } from "./config.js";
import { checkRepository, readJsonFile, writeJsonFile, GitHubError } from "./api-github.js";
import { FILE_NAMES, emptyDoc, applyOps, commitMessage } from "./sync-ops.js";
import {
  readSyncState, updateSyncState, resetSyncState, isSyncConfigured, pendingCount, SYNC_PENDING,
} from "./sync-queue.js";
import { getLocalDoc, setLocalDocFromSync } from "./store.js";
import { computePosition } from "./pmc.js";

/** Prima la watchlist, poi le transazioni (che si riferiscono agli strumenti). */
const FILES = ["watchlist", "trades"];

/** Attesa dopo una modifica prima di inviare (raggruppa modifiche ravvicinate). */
const PUSH_DELAY_MS = 1500;

/** Controllo periodico delle novità mentre l'app è aperta. */
const POLL_MS = 5 * 60 * 1000;

let running = null;   // Promise della sincronizzazione in corso (una sola alla volta)
let again = false;    // true = è arrivata una richiesta durante quella in corso
let pushTimer = null;

/**
 * Sincronizza adesso. Se una sincronizzazione è già in corso, ne fa
 * partire un'altra subito dopo (così nessuna modifica resta indietro).
 *
 * @returns {Promise<void>} Si risolve a sincronizzazione finita (anche con errore:
 *          l'esito è nello stato, vedi readSyncState()).
 */
export function syncNow() {
  if (!isSyncConfigured()) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await runOnce();
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

/**
 * Un giro completo di sincronizzazione su tutti i file.
 *
 * @returns {Promise<void>}
 */
async function runOnce() {
  const cfg = getConfig().github;
  updateSyncState(s => { s.status = "syncing"; });
  try {
    for (const file of FILES) {
      await syncFile(cfg, file);
    }
    updateSyncState(s => {
      s.status = pendingCount(s) > 0 ? "pending" : "ok";
      s.message = "";
      s.lastSync = Date.now();
    });
  } catch (err) {
    const offline = err instanceof GitHubError && err.code === "network";
    updateSyncState(s => {
      s.status = offline ? "offline" : "error";
      s.message = err.message;
    });
  }
}

/**
 * Sincronizza un file (vedi il commento in testa per i passi).
 *
 * @param {{owner: string, repo: string, token: string}} cfg
 * @param {"trades"|"watchlist"} file
 * @returns {Promise<void>}
 * @throws {Error} GitHubError oppure errore di coerenza.
 */
async function syncFile(cfg, file) {
  const name = FILE_NAMES[file];
  let remote = await readJsonFile(cfg, name);

  for (let attempt = 1; attempt <= 2; attempt++) {
    const ops = readSyncState().queue[file];

    // --- Nessuna modifica locale: solo download delle novità ---------------
    if (ops.length === 0) {
      const knownSha = readSyncState().sha[file];
      if (remote && remote.sha !== knownSha) {
        setLocalDocFromSync(file, remote.doc);
      }
      updateSyncState(s => { s.sha[file] = remote ? remote.sha : null; });
      return;
    }

    // --- Modifiche locali: riapplico sulla versione di GitHub e scrivo ------
    const base = remote ? remote.doc : emptyDoc(file);
    const merged = applyOps(file, base, ops);
    checkConsistency(file, merged);

    try {
      let sha = remote ? remote.sha : null;
      // Se le modifiche non cambiano nulla (es. già fatte da un altro
      // dispositivo) non serve un commit.
      if (!remote || JSON.stringify(merged) !== JSON.stringify(base)) {
        sha = await writeJsonFile(cfg, name, merged, sha, commitMessage(file, ops));
      }
      // Tolgo dalla coda solo le modifiche inviate: quelle arrivate durante
      // l'invio restano e vengono riapplicate alla copia locale.
      const after = updateSyncState(s => {
        s.queue[file] = s.queue[file].slice(ops.length);
        s.sha[file] = sha;
      });
      setLocalDocFromSync(file, applyOps(file, merged, after.queue[file]));
      return;
    } catch (err) {
      if (err instanceof GitHubError && err.code === "conflict" && attempt === 1) {
        remote = await readJsonFile(cfg, name); // rileggo e riprovo una volta
        continue;
      }
      throw err;
    }
  }
}

/**
 * Controlla che un documento sia coerente prima di scriverlo. Può non
 * esserlo se due dispositivi hanno modificato gli stessi dati: per esempio
 * il telefono ha eliminato un acquisto e il PC ha registrato una vendita
 * di quei titoli.
 *
 * @param {"trades"|"watchlist"} file
 * @param {object}               doc
 * @returns {void}
 * @throws {Error} Con la spiegazione del problema.
 */
function checkConsistency(file, doc) {
  if (file === "trades") {
    const bySymbol = new Map();
    for (const t of doc.trades) {
      if (!bySymbol.has(t.symbol)) bySymbol.set(t.symbol, []);
      bySymbol.get(t.symbol).push(t);
    }
    for (const [symbol, list] of bySymbol) {
      try {
        computePosition(list, { includeFees: getConfig().includeFees !== false });
      } catch (err) {
        throw new Error(`Conflitto con le modifiche di un altro dispositivo su ${symbol}: ${err.message}`);
      }
    }
  } else {
    const ids = doc.symbols.map(s => s.id);
    if (new Set(ids).size !== ids.length) {
      throw new Error("Conflitto con le modifiche di un altro dispositivo: id ripetuti nella watchlist.");
    }
  }
}

/**
 * Avvia la sincronizzazione automatica (chiamata una volta da app.js).
 *
 * @returns {void}
 */
export function startSync() {
  // Nuova modifica locale → invio dopo un attimo (raggruppa modifiche vicine).
  window.addEventListener(SYNC_PENDING, () => {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(syncNow, PUSH_DELAY_MS);
  });
  // Torna la rete → invio ciò che era in attesa.
  window.addEventListener("online", () => syncNow());
  // L'app torna in primo piano (es. riaperta sul telefono) → scarico le novità.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) syncNow();
  });
  setInterval(() => {
    if (!document.hidden) syncNow();
  }, POLL_MS);
  syncNow();
}

// ===========================================================================
//  COLLEGAMENTO AL REPOSITORY (usato dalle impostazioni)
// ===========================================================================

/**
 * Verifica la configurazione e legge cosa c'è già nel repository, SENZA
 * cambiare nulla. Le impostazioni usano il risultato per decidere (o
 * chiedere all'utente) quali dati tenere.
 *
 * @param {{owner: string, repo: string, token: string}} cfg
 * @returns {Promise<object>} { repo, remote: {trades, watchlist}, local: {trades, watchlist},
 *          remoteCount, localCount, same, suggestion }
 *          suggestion: "remote" (usa i dati del repository), "local" (carica quelli
 *          del dispositivo) oppure "ask" (entrambi hanno dati diversi: chiedere).
 * @throws {GitHubError}
 */
export async function inspectRepository(cfg) {
  const repo = await checkRepository(cfg);
  const [trades, watchlist] = await Promise.all([
    readJsonFile(cfg, FILE_NAMES.trades),
    readJsonFile(cfg, FILE_NAMES.watchlist),
  ]);
  const local = { trades: getLocalDoc("trades"), watchlist: getLocalDoc("watchlist") };
  const remoteCount = {
    trades: trades && Array.isArray(trades.doc.trades) ? trades.doc.trades.length : 0,
    symbols: watchlist && Array.isArray(watchlist.doc.symbols) ? watchlist.doc.symbols.length : 0,
  };
  const localCount = { trades: local.trades.trades.length, symbols: local.watchlist.symbols.length };
  const same = JSON.stringify(trades ? trades.doc.trades : []) === JSON.stringify(local.trades.trades) &&
    JSON.stringify(watchlist ? watchlist.doc.symbols : []) === JSON.stringify(local.watchlist.symbols);

  let suggestion;
  if (remoteCount.trades + remoteCount.symbols === 0) suggestion = "local";      // repository vuoto
  else if (localCount.trades + localCount.symbols === 0 || same) suggestion = "remote"; // dispositivo vuoto
  else suggestion = "ask";

  return {
    repo: repo, remote: { trades: trades, watchlist: watchlist }, local: local,
    remoteCount: remoteCount, localCount: localCount, same: same, suggestion: suggestion,
  };
}

/**
 * Collega il repository e allinea i dati.
 *  - "remote": i dati del repository sostituiscono quelli del dispositivo;
 *  - "local":  i dati del dispositivo vengono caricati nel repository
 *              (sostituendo quelli presenti, che restano comunque nello
 *              storico dei commit di GitHub).
 *
 * @param {{owner: string, repo: string, token: string}} cfg
 * @param {"remote"|"local"} mode
 * @param {object} inspected  Risultato di inspectRepository().
 * @returns {Promise<void>}
 */
export async function linkRepository(cfg, mode, inspected) {
  setConfig({ github: { owner: cfg.owner, repo: cfg.repo, token: cfg.token } });
  resetSyncState();
  updateSyncState(s => {
    for (const file of FILES) {
      const remote = inspected.remote[file];
      s.sha[file] = remote ? remote.sha : null;
      if (mode === "local" || !remote) {
        // Carico i dati del dispositivo (o creo il file che manca).
        const doc = inspected.local[file];
        s.queue[file] = [file === "trades"
          ? { kind: "replaceAll", trades: doc.trades }
          : { kind: "replaceAll", symbols: doc.symbols }];
      }
    }
    s.status = "pending";
  });
  if (mode === "remote") {
    for (const file of FILES) {
      if (inspected.remote[file]) setLocalDocFromSync(file, inspected.remote[file].doc);
    }
  }
  await syncNow();
}

/**
 * Scollega il repository: cancella il token e la coda. I dati restano sul
 * dispositivo (e nel repository).
 *
 * @returns {void}
 */
export function unlinkRepository() {
  const g = getConfig().github || {};
  setConfig({ github: { owner: g.owner || "", repo: g.repo || "wickmark-data", token: "" } });
  resetSyncState();
}

/**
 * Scarta le modifiche locali in attesa e ricarica tutto dal repository.
 * Serve a uscire da un conflitto che non si risolve da solo.
 *
 * @returns {Promise<void>}
 */
export function discardLocalChanges() {
  updateSyncState(s => {
    s.queue = { trades: [], watchlist: [] };
    s.sha = { trades: null, watchlist: null }; // forza la ricopia dal repository
  });
  return syncNow();
}

export { readSyncState, isSyncConfigured, pendingCount };
