/**
 * ============================================================================
 *  sync-queue.js — coda delle modifiche in attesa e stato della sincronizzazione
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Conserva nel localStorage (quindi anche a app chiusa o senza rete):
 *    - la CODA delle modifiche non ancora inviate a GitHub, per ciascun file
 *      ("trades" e "watchlist"; il formato delle modifiche è in sync-ops.js);
 *    - lo STATO: lo sha dell'ultima versione nota di ogni file, l'ultimo
 *      esito, l'ora dell'ultima sincronizzazione riuscita.
 *
 *  store.js chiama recordChange() a ogni modifica; sync.js legge la coda,
 *  invia a GitHub e la svuota.
 *
 *  Quando la sincronizzazione NON è configurata la coda non si riempie: al
 *  momento del collegamento al repository si decide cosa tenere (vedi sync.js).
 * ============================================================================
 */

import { getConfig } from "./config.js";

/** Chiave del localStorage per coda e stato. */
const KEY = "wickmark.sync";

/** Evento lanciato quando c'è una nuova modifica da inviare. */
export const SYNC_PENDING = "wickmark:sync-pending";

/** Evento lanciato quando cambia lo stato (per l'icona nella barra). */
export const SYNC_STATUS_CHANGED = "wickmark:sync-status";

/**
 * Legge coda e stato.
 *
 * @returns {{queue: {trades: Array, watchlist: Array}, sha: {trades: string|null, watchlist: string|null},
 *            status: string, message: string, lastSync: number|null}}
 *   status: "off" (non configurata) | "ok" | "pending" | "syncing" | "error".
 */
export function readSyncState() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) || "{}");
  } catch (e) {
    saved = {};
  }
  return {
    queue: { trades: [], watchlist: [], ...(saved.queue || {}) },
    sha: { trades: null, watchlist: null, ...(saved.sha || {}) },
    status: saved.status || "off",
    message: saved.message || "",
    lastSync: saved.lastSync || null,
  };
}

/**
 * Modifica coda/stato e salva. Se cambia lo stato, avvisa l'interfaccia.
 *
 * @param {function(object): void} change  Funzione che modifica l'oggetto stato.
 * @returns {object} Lo stato aggiornato.
 */
export function updateSyncState(change) {
  const state = readSyncState();
  const before = state.status + "|" + state.message + "|" + pendingCount(state);
  change(state);
  localStorage.setItem(KEY, JSON.stringify(state));
  if (before !== state.status + "|" + state.message + "|" + pendingCount(state)) {
    window.dispatchEvent(new CustomEvent(SYNC_STATUS_CHANGED));
  }
  return state;
}

/**
 * Cancella coda e stato (usato quando si scollega il repository).
 *
 * @returns {void}
 */
export function resetSyncState() {
  localStorage.removeItem(KEY);
  window.dispatchEvent(new CustomEvent(SYNC_STATUS_CHANGED));
}

/**
 * Numero di modifiche in attesa di invio.
 *
 * @param {object} [state]  Stato già letto (facoltativo).
 * @returns {number}
 */
export function pendingCount(state) {
  const s = state || readSyncState();
  return s.queue.trades.length + s.queue.watchlist.length;
}

/**
 * La sincronizzazione è configurata (proprietario, repository e token presenti)?
 *
 * @returns {boolean}
 */
export function isSyncConfigured() {
  const g = getConfig().github || {};
  return !!(g.owner && g.repo && g.token);
}

/**
 * Registra una modifica da inviare a GitHub (chiamata da store.js).
 * Se la sincronizzazione non è configurata non fa nulla.
 *
 * @param {"trades"|"watchlist"} file
 * @param {object}               op    Modifica (vedi sync-ops.js).
 * @returns {void}
 */
export function recordChange(file, op) {
  if (!isSyncConfigured()) return;
  updateSyncState(state => {
    state.queue[file].push(op);
    if (state.status !== "error" && state.status !== "syncing") state.status = "pending";
  });
  window.dispatchEvent(new CustomEvent(SYNC_PENDING));
}
