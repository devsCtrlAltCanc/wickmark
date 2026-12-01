/**
 * ============================================================================
 *  ui-settings.js — la vista "Impostazioni"
 * ============================================================================
 *
 *  A COSA SERVE
 *  ------------
 *  Per ora (milestone 2) contiene solo l'indirizzo del Worker Cloudflare, con
 *  un pulsante che verifica che risponda davvero. Alla milestone 5 si
 *  aggiungeranno i dati per GitHub (proprietario, repo, token) e alla 7 le
 *  utilità di esportazione/importazione.
 *
 *  COME SI COLLEGA AL RESTO
 *  ------------------------
 *  - app.js chiama renderSettingsView() quando l'indirizzo è "#/settings";
 *  - salva con config.js; verifica il Worker con api-market.js.
 * ============================================================================
 */

import { getConfig, setConfig } from "./config.js";
import { pingWorker } from "./api-market.js";

/**
 * Disegna la vista delle impostazioni.
 *
 * @param {HTMLElement} root  Il contenitore della vista.
 * @returns {function(): void} Funzione di pulizia (qui non serve fare nulla).
 */
export function renderSettingsView(root) {
  const config = getConfig();

  root.innerHTML = `
    <section class="settings-view">
      <h1>Impostazioni</h1>

      <form class="card settings-form" autocomplete="off">
        <h2>Dati di mercato</h2>
        <label for="worker-url">Indirizzo del Worker Cloudflare</label>
        <input id="worker-url" name="workerUrl" type="url" inputmode="url" spellcheck="false"
               placeholder="https://wickmark-proxy.<sottodominio>.workers.dev">
        <p class="hint">
          È l'indirizzo stampato da <code>npx wrangler deploy</code> (vedi <code>worker/README.md</code>).
          Resta salvato solo su questo dispositivo.
        </p>
        <div class="row">
          <button type="submit" class="btn btn-primary">Verifica e salva</button>
          <a class="btn" href="#/chart">Torna al grafico</a>
        </div>
        <p class="result" role="status"></p>
      </form>
    </section>`;

  const form = root.querySelector(".settings-form");
  const input = form.querySelector("#worker-url");
  const result = form.querySelector(".result");
  // "value" è il testo dentro la casella: lo inizializzo con quello salvato.
  input.value = config.workerUrl || "";

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const url = input.value.trim().replace(/\/+$/, "");
    if (!/^https?:\/\//.test(url)) {
      showResult("L'indirizzo deve iniziare con https://", false);
      return;
    }
    showResult("Verifica in corso…", null);
    try {
      const info = await pingWorker(url);
      setConfig({ workerUrl: url });
      showResult(`✓ Worker raggiungibile (versione ${info.version}). Impostazione salvata.`, true);
    } catch (err) {
      showResult("✗ " + err.message + " L'impostazione NON è stata salvata.", false);
    }
  });

  /**
   * Mostra l'esito della verifica, colorato.
   *
   * @param {string}       text  Messaggio.
   * @param {boolean|null} ok    true = verde, false = rosso, null = neutro.
   * @returns {void}
   */
  function showResult(text, ok) {
    result.textContent = text;
    result.classList.toggle("ok", ok === true);
    result.classList.toggle("error", ok === false);
  }

  return () => {};
}
