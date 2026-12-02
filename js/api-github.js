/**
 * ============================================================================
 *  api-github.js — lettura e scrittura dei file nel repository privato dei dati
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  È l'unico file che parla con GitHub. Legge e scrive i file JSON (es.
 *  trades.json) nel repository privato "wickmark-data" usando la GitHub
 *  Contents API:
 *    GET  /repos/{owner}/{repo}/contents/{path}  → contenuto (base64) + "sha"
 *    PUT  /repos/{owner}/{repo}/contents/{path}  → nuovo contenuto + sha letto
 *                                                   prima + messaggio di commit
 *  Ogni scrittura diventa un COMMIT nel repository: lo storico dei commit fa
 *  da backup e da cronologia delle modifiche.
 *
 *  COS'È LO "SHA"
 *  --------------
 *  È l'impronta della versione del file. Per scrivere bisogna dire a GitHub
 *  "sto modificando la versione con questo sha": se nel frattempo un altro
 *  dispositivo ha cambiato il file, lo sha non corrisponde più e GitHub
 *  rifiuta la scrittura (errore 409 o 422). Così non si sovrascrivono mai le
 *  modifiche altrui senza accorgersene (vedi sync.js).
 *
 *  IL TOKEN
 *  --------
 *  Le richieste portano il token personale (fine-grained) dell'utente
 *  nell'intestazione Authorization. Il token sta solo nel localStorage del
 *  dispositivo: qui NON viene mai scritto nei messaggi di errore né in console.
 * ============================================================================
 */

/** Indirizzo base della API di GitHub. */
const API = "https://api.github.com";

/**
 * Errore della comunicazione con GitHub, con un messaggio comprensibile.
 * - status: codice HTTP (0 = rete assente / GitHub non raggiungibile);
 * - code: "network" | "auth" | "forbidden" | "not_found" | "conflict" | "too_large" | "error".
 */
export class GitHubError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   * @param {string} code
   */
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Esegue una richiesta alla API di GitHub e restituisce il JSON della risposta.
 *
 * @param {{owner: string, repo: string, token: string}} cfg  Configurazione.
 * @param {string} method   "GET" | "PUT".
 * @param {string} path     Percorso dopo /repos/{owner}/{repo}, es. "/contents/trades.json".
 * @param {object} [body]   Corpo JSON (per PUT).
 * @returns {Promise<{status: number, data: object|null}>}
 * @throws {GitHubError}
 */
async function request(cfg, method, path, body) {
  const url = `${API}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}${path}`;
  let response;
  try {
    response = await fetch(url, {
      method: method,
      headers: {
        "Authorization": `Bearer ${cfg.token}`,
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      // "no-store": il browser non deve usare una copia in cache. GitHub
      // permette fino a 60 s di cache e leggeremmo dati vecchi.
      cache: "no-store",
    });
  } catch (e) {
    throw new GitHubError("GitHub non raggiungibile (connessione assente?).", 0, "network");
  }

  let data = null;
  try {
    data = await response.json();
  } catch (e) {
    data = null; // alcune risposte non hanno corpo
  }

  if (response.ok || response.status === 404) {
    // 404 lo gestisce chi chiama (es. file non ancora creato).
    return { status: response.status, data: data };
  }
  // Messaggi chiari per i casi più comuni. Il messaggio originale di GitHub
  // (data.message) non contiene mai il token.
  const detail = data && data.message ? ` (${data.message})` : "";
  switch (response.status) {
    case 401:
      throw new GitHubError("Token non valido o scaduto.", 401, "auth");
    case 403:
      throw new GitHubError("Il token non ha i permessi necessari: serve \"Contents: Read and write\" sul repository dei dati." + detail, 403, "forbidden");
    case 409:
    case 422:
      throw new GitHubError("Il file è stato modificato nel frattempo da un altro dispositivo." + detail, response.status, "conflict");
    default:
      throw new GitHubError(`Errore di GitHub ${response.status}${detail}`, response.status, "error");
  }
}

/**
 * Controlla che il repository esista e che il token possa leggerlo.
 *
 * @param {{owner: string, repo: string, token: string}} cfg
 * @returns {Promise<{fullName: string, private: boolean}>}
 * @throws {GitHubError}
 */
export async function checkRepository(cfg) {
  const { status, data } = await request(cfg, "GET", "");
  if (status === 404) {
    throw new GitHubError(`Repository ${cfg.owner}/${cfg.repo} non trovato, oppure il token non ha accesso a quel repository.`, 404, "not_found");
  }
  return { fullName: data.full_name, private: !!data.private };
}

/**
 * Legge un file JSON dal repository.
 *
 * @param {{owner: string, repo: string, token: string}} cfg
 * @param {string} fileName  Es. "trades.json".
 * @returns {Promise<{doc: object, sha: string}|null>} null se il file non esiste ancora.
 * @throws {GitHubError}
 */
export async function readJsonFile(cfg, fileName) {
  const { status, data } = await request(cfg, "GET", `/contents/${encodeURIComponent(fileName)}`);
  if (status === 404) {
    return null;
  }
  if (data.encoding !== "base64" || typeof data.content !== "string") {
    // La Contents API restituisce il contenuto solo per file fino a 1 MB.
    throw new GitHubError(`Il file ${fileName} è troppo grande per essere letto (oltre 1 MB).`, 413, "too_large");
  }
  let doc;
  try {
    doc = JSON.parse(base64ToUtf8(data.content));
  } catch (e) {
    throw new GitHubError(`Il file ${fileName} nel repository non è un JSON valido.`, 200, "error");
  }
  return { doc: doc, sha: data.sha };
}

/**
 * Scrive (crea o aggiorna) un file JSON nel repository con un commit.
 *
 * @param {{owner: string, repo: string, token: string}} cfg
 * @param {string}      fileName  Es. "trades.json".
 * @param {object}      doc       Contenuto da salvare.
 * @param {string|null} sha       Sha della versione letta prima (null = file nuovo).
 * @param {string}      message   Messaggio di commit, es. "add buy 1QZ 5@212.40".
 * @returns {Promise<string>} Lo sha della nuova versione.
 * @throws {GitHubError} code "conflict" se lo sha non è più quello attuale.
 */
export async function writeJsonFile(cfg, fileName, doc, sha, message) {
  const body = {
    message: message,
    // JSON indentato: nel repository il file resta leggibile e le differenze
    // fra un commit e l'altro si vedono riga per riga.
    content: utf8ToBase64(JSON.stringify(doc, null, 2) + "\n"),
  };
  if (sha) body.sha = sha;
  const { status, data } = await request(cfg, "PUT", `/contents/${encodeURIComponent(fileName)}`, body);
  if (status === 404) {
    throw new GitHubError(`Repository ${cfg.owner}/${cfg.repo} non trovato.`, 404, "not_found");
  }
  return data.content.sha;
}

/**
 * Codifica un testo in base64 rispettando i caratteri accentati.
 *
 * Perché non basta btoa(): btoa accetta solo caratteri a 1 byte (Latin-1);
 * con "è", "€" o un'emoji dà errore o corrompe il testo. Si passa quindi per
 * i byte UTF-8 (TextEncoder) e si codificano quelli.
 * Paragone C#: Convert.ToBase64String(Encoding.UTF8.GetBytes(testo)).
 *
 * @param {string} text
 * @returns {string}
 */
export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  // Converto a blocchi per non superare il limite di argomenti di fromCharCode.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * Decodifica un testo base64 che contiene UTF-8 (operazione inversa).
 * GitHub inserisce degli "a capo" nel base64: vanno tolti prima di decodificare.
 *
 * @param {string} base64
 * @returns {string}
 */
export function base64ToUtf8(base64) {
  const binary = atob(base64.replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
