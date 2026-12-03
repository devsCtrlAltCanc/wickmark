/**
 * ============================================================================
 *  ui-sheet.js — pannello che sale dal basso ("bottom sheet") e avvisi brevi
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  - openSheet(): apre un pannello sopra la pagina. Sul telefono sale dal
 *    basso (come nelle app), sul PC compare al centro come una finestra.
 *    Lo usano la ricerca dei simboli, la scheda dello strumento e (milestone
 *    4) il form delle transazioni.
 *  - showToast(): un messaggio breve in basso che sparisce da solo
 *    (es. "Aggiunto alla watchlist").
 *
 *  Si chiude toccando la X, toccando fuori dal pannello o con il tasto Esc.
 *  Un pannello con dati non salvati può rifiutare le chiusure "per sbaglio"
 *  (tocco fuori, Esc) con l'opzione hasUnsavedData: resta la X.
 * ============================================================================
 */

/**
 * Apre un pannello.
 *
 * @param {object}      options
 * @param {string}      options.title     Titolo in alto.
 * @param {HTMLElement} options.body      Contenuto del pannello.
 * @param {boolean}     [options.tall]    true = pannello alto (quasi tutto lo
 *                                        schermo), utile per liste lunghe.
 * @param {function(): boolean} [options.hasUnsavedData]  Se restituisce true,
 *                                        tocco fuori ed Esc non chiudono.
 * @param {function}    [options.onClose] Chiamata quando il pannello si chiude.
 * @returns {{close: function(): void, element: HTMLElement}}
 */
export function openSheet(options) {
  // Sfondo scuro semitrasparente che copre la pagina.
  const backdrop = document.createElement("div");
  backdrop.className = "sheet-backdrop";

  const panel = document.createElement("div");
  panel.className = "sheet" + (options.tall ? " sheet-tall" : "");
  // role="dialog" e aria-modal aiutano i lettori di schermo.
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");

  const header = document.createElement("div");
  header.className = "sheet-header";
  const title = document.createElement("h2");
  title.textContent = options.title;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "icon-btn";
  closeBtn.setAttribute("aria-label", "Chiudi");
  closeBtn.textContent = "✕";
  header.append(title, closeBtn); // append() aggiunge più elementi in una volta

  const content = document.createElement("div");
  content.className = "sheet-body";
  content.appendChild(options.body);

  panel.append(header, content);
  backdrop.appendChild(panel);
  document.body.appendChild(backdrop);

  let closed = false;

  /** Chiude il pannello (una sola volta). @returns {void} */
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("hashchange", close);
    backdrop.remove();
    if (options.onClose) options.onClose();
  }

  /**
   * Chiusura con Esc o toccando fuori: possono essere gesti involontari, quindi
   * se ci sono dati non salvati il pannello resta aperto.
   * @returns {void}
   */
  function dismiss() {
    if (options.hasUnsavedData && options.hasUnsavedData()) {
      showToast("Dati non salvati: per chiudere usare ✕");
      return;
    }
    close();
  }

  /** Esc chiude il pannello. @param {KeyboardEvent} e */
  function onKey(e) {
    if (e.key === "Escape") dismiss();
  }

  closeBtn.addEventListener("click", close);
  // Tocco sullo sfondo (ma non dentro il pannello): e.target è l'elemento toccato.
  // Deve essere anche INIZIATO sullo sfondo: se si seleziona del testo
  // trascinando il mouse e lo si rilascia fuori dal pannello, il browser genera
  // comunque un "click" sullo sfondo, e il pannello si chiudeva da solo.
  let pressedOutside = false;
  backdrop.addEventListener("pointerdown", e => {
    pressedOutside = e.target === backdrop;
  });
  backdrop.addEventListener("click", e => {
    if (e.target === backdrop && pressedOutside) dismiss();
  });
  document.addEventListener("keydown", onKey);
  // Se si cambia pagina (es. tocco su un risultato che apre un grafico) chiudo.
  window.addEventListener("hashchange", close);

  return { close: close, element: panel };
}

/**
 * Mostra un messaggio breve in basso per 2,5 secondi.
 *
 * @param {string} text
 * @returns {void}
 */
export function showToast(text) {
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.setAttribute("role", "status");
  toast.textContent = text;
  document.body.appendChild(toast);
  // setTimeout(funzione, millisecondi) esegue la funzione una volta, più tardi.
  setTimeout(() => toast.remove(), 2500);
}
