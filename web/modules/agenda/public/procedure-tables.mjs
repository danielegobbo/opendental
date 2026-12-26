import { formatAmount, parseAmount, priceInputValue } from './account.mjs';
import { currencies, plainMoney, roundingOptions } from './currency.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { bindDefinitions, definitionEntries, definitionOptions, feeScheduleName, fillFeeSchedules } from './definitions.mjs';
import { mountDrugTables } from './drug-tables.mjs';
import { mountDefinitionTables, mountFeeSchedules } from './studio-tables.mjs';
import { mountAgendaSettings } from './agenda-settings-table.mjs';
import { mountImageSettings } from './image-settings-table.mjs';
import { acceptAll, readFile } from './document-files.mjs';
import { mountDocumentForms } from './document-forms-table.mjs';
import { mountImagingDevices } from './imaging-devices-table.mjs';
import { mountMountLayouts } from './mount-layouts-table.mjs';
import { mountCommunicationSettings } from './communications.mjs';
import { mountAgendaAvailability } from './agenda-availability.mjs';
import { appendConflictNotice } from './agenda-conflicts.mjs';

const endpoint = '/api/tables/procedures';
const revisionDate = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });
const fold = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase(locale);

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function action(label, accessibleLabel, handle) {
  const button = element('button', label);
  button.type = 'button';
  button.setAttribute('aria-label', accessibleLabel);
  button.addEventListener('click', handle);
  return button;
}

export function mountProcedureTables({ request, container, onCatalogChange, agendaDate, availabilityContainer, onAvailabilityChange,
  onDocumentTemplatesChange, onOpenConflicts, agendaSettingsWritable }) {
  container.innerHTML = translateMarkup(`
    <header class="schedule-head">
      <h2 id="tables-title">Gestione</h2>
      <div class="procedure-table-actions">
        <button id="tables-availability" type="button">Disponibilità agenda</button>
        <button id="tables-refresh" type="button">Aggiorna elenco</button>
        <button id="tables-new" type="button" class="primary">Nuova prestazione</button>
      </div>
    </header>
    <p id="tables-feedback" class="feedback" role="status" hidden></p>
    <details class="price-tools" id="procedures">
      <summary>Prestazioni</summary>
      <div class="agenda-views">
        <label>Cerca prestazione <input id="tables-query" type="search" maxlength="120"></label>
        <label>Categoria <select id="tables-category-filter"></select></label>
        <label><input id="tables-inactive" type="checkbox"> Mostra prestazioni inattive</label>
      </div>
      <p id="tables-empty" class="procedure-table-empty" hidden>Nessuna prestazione nel listino.</p>
      <div id="tables-list" class="table-wrap" hidden>
        <table aria-label="Prestazioni">
          <thead>
            <tr><th scope="col">Codice</th><th scope="col">Descrizione</th><th scope="col">Categoria</th><th scope="col">Prezzo (EUR)</th><th scope="col">Azioni</th></tr>
          </thead>
          <tbody id="tables-rows"></tbody>
        </table>
      </div>
    </details>
    <details class="price-tools">
      <summary>Strumenti del listino</summary>
      <form id="price-tools-form" class="agenda-views">
        <label>Variazione % <input id="price-tools-percent" type="number" min="-50" max="100" step="0.1" required value="3"></label>
        <label>Arrotonda a <select id="price-tools-round">${roundingOptions()}</select></label>
        <button type="submit">Anteprima</button>
        <a class="reports-download" href="/api/tables/procedures.csv" download>Scarica listino CSV</a>
      </form>
      <div id="price-tools-preview" hidden>
        <div class="table-wrap"><table>
          <thead><tr><th scope="col">Codice</th><th scope="col">Descrizione</th><th scope="col">Prezzo attuale</th><th scope="col">Nuovo prezzo</th></tr></thead>
          <tbody id="price-tools-rows"></tbody>
        </table></div>
        <button type="button" id="price-tools-apply" class="primary">Applica al listino</button>
      </div>
      <p id="price-tools-feedback" class="feedback" role="status" hidden></p>
    </details>
    <details class="price-tools">
      <summary>Importa listino CSV</summary>
      <p class="muted" id="procedure-import-guide">Usa il formato del CSV scaricabile dal listino. Le prestazioni inattive vengono saltate.</p>
      <form id="procedure-import-form" class="agenda-views">
        <label>File CSV <input id="procedure-import-file" type="file" accept=".csv,text/csv" aria-describedby="procedure-import-guide" required></label>
        <button type="submit">Verifica file</button>
      </form>
      <p id="procedure-import-feedback" class="feedback" role="status" hidden></p>
      <div id="procedure-import-preview" hidden>
        <div class="table-wrap"><table>
          <caption>Anteprima importazione listino</caption>
          <thead><tr>
            <th scope="col">Riga</th><th scope="col">Codice</th><th scope="col">Descrizione attuale</th>
            <th scope="col">Descrizione nel CSV</th><th scope="col">Prezzo attuale</th><th scope="col">Prezzo nel CSV</th>
            <th scope="col">Esito</th>
          </tr></thead>
          <tbody id="procedure-import-rows"></tbody>
        </table></div>
        <button type="button" class="primary" id="procedure-import-apply">Applica importazione</button>
      </div>
    </details>
    <details class="price-tools" id="recall-rules">
      <summary>Regole di richiamo</summary>
      <p class="muted">Quando una prestazione viene registrata, il richiamo aperto con lo stesso titolo si sposta alla nuova scadenza oppure ne viene creato uno.</p>
      <form id="recall-rules-form" class="agenda-views">
        <label>Prestazione <select id="recall-rules-code" required></select></label>
        <label>Titolo del richiamo <input id="recall-rules-title" maxlength="120" required></label>
        <label>Mesi <input id="recall-rules-months" type="number" min="1" max="60" required value="6"></label>
        <button type="submit">Salva regola</button>
      </form>
      <ul id="recall-rules-list" class="recall-rules-list" role="list"></ul>
      <p id="recall-rules-feedback" class="feedback" role="status" hidden></p>
    </details>
    <details class="price-tools" id="studio-operatories">
      <summary>Poltrone</summary>
      <p class="muted">Le poltrone attive compaiono in agenda nell’ordine indicato. Una poltrona con appuntamenti futuri si può disattivare solo dopo averli spostati.</p>
      <form id="studio-operatories-form" class="agenda-views">
        <label>Nome <input id="studio-operatory-name" maxlength="40" placeholder="Poltrona"></label>
        <label>Ordine <input id="studio-operatory-position" type="number" min="1" max="999" step="1" required value="1"></label>
        <label>Operatore predefinito <select id="studio-operatory-provider"><option value="">Nessuno</option></select></label>
        <label>Igienista predefinito <select id="studio-operatory-hygienist"><option value="">Nessuno</option></select></label>
        <button type="submit">Salva poltrona</button>
        <button id="studio-operatory-new" type="button">Nuova poltrona</button>
      </form>
      <ul id="studio-operatories-list" class="recall-rules-list" role="list"></ul>
      <p id="studio-operatories-feedback" class="feedback" role="status" hidden></p>
    </details>
    <details class="price-tools" id="api-tokens">
      <summary>Token API per sistemi esterni</summary>
      <p class="muted">Un sistema esterno chiama le API con l’intestazione <code>Authorization: Bearer &lt;token&gt;</code> e i permessi dei ruoli scelti. Il token si vede una sola volta: conservalo subito. Ogni chiamata resta nell’audit.</p>
      <form id="api-tokens-form" class="agenda-views">
        <label>Sistema <input id="api-token-name" maxlength="60" required placeholder="Gestionale radiologico"></label>
        <fieldset id="api-token-roles"><legend>Ruoli</legend></fieldset>
        <label>Validità (giorni) <input id="api-token-days" type="number" min="1" max="365" value="90" required></label>
        <button type="submit">Crea token</button>
      </form>
      <p id="api-token-created" class="feedback" role="status" hidden></p>
      <ul id="api-tokens-list" class="recall-rules-list" role="list"></ul>
      <p id="api-tokens-feedback" class="feedback" role="status" hidden></p>
    </details>
    <details class="price-tools" id="message-templates">
      <summary>Modelli di messaggio</summary>
      <p class="muted">Testi per la campagna dei richiami. Segnaposto: {nome}, {cognome}, {richiamo}, {scadenza}, {studio}, {telefono_studio}.</p>
      <form id="message-templates-form" class="clinical-fields">
        <label>Nome <input id="message-template-name" maxlength="60" required></label>
        <label>Testo <textarea id="message-template-body" rows="3" maxlength="480" required></textarea></label>
        <button type="submit">Salva modello</button>
        <button id="message-template-new" type="button">Nuovo modello</button>
      </form>
      <ul id="message-templates-list" class="recall-rules-list" role="list"></ul>
      <p id="message-templates-feedback" class="feedback" role="status" hidden></p>
    </details>
    <div id="communication-settings"></div>
    <details class="price-tools" id="document-templates">
      <summary>Modelli di consenso e lettera</summary>
      <form id="document-template-form" class="clinical-fields">
        <label>Tipo <select name="kind"><option value="consent">Consenso</option><option value="letter">Lettera</option></select></label>
        <label>Titolo <input name="title" maxlength="120" required></label>
        <label id="document-template-folder" hidden>Cartella <select name="folder"></select></label>
        <label>Testo <textarea name="text" rows="6" maxlength="5000" required aria-describedby="document-template-help"></textarea></label>
        <p id="document-template-help" class="muted"></p>
        <button type="submit">Salva modello</button>
        <button id="document-template-new" type="button">Nuovo modello</button>
      </form>
      <ul id="document-templates-list" class="recall-rules-list" role="list"></ul>
      <p id="document-templates-feedback" class="feedback" role="status" hidden></p>
    </details>
    <div id="prescription-drugs-tables"></div>
    <details class="price-tools" id="prescription-templates">
      <summary>Modelli di prescrizione</summary>
      <p class="muted">I modelli attivi compaiono tra i farmaci proposti in Cartella › Prescrizioni. Le parole chiave si aggiungono al controllo delle allergie per lo stesso farmaco.</p>
      <form id="prescription-template-form" class="clinical-fields">
        <label>Titolo del modello <input name="title" maxlength="120" required></label>
        <label>Farmaco <input name="drug" maxlength="160" list="prescription-drug-names" required></label>
        <label>Posologia <input name="sig" maxlength="400" required></label>
        <label>Quantità <input name="quantity" maxlength="80" required></label>
        <label>Ripetizioni <input name="refills" type="number" min="0" max="11" step="1" value="0" required></label>
        <label>Note <input name="note" maxlength="500"></label>
        <label>Parole chiave per le allergie <input name="keywords" maxlength="900" aria-describedby="prescription-template-help"></label>
        <p id="prescription-template-help" class="muted">Separate da virgola, da 3 a 40 caratteri ciascuna, al massimo 20.</p>
        <button type="submit">Salva modello di prescrizione</button>
        <button id="prescription-template-new" type="button">Nuovo modello di prescrizione</button>
      </form>
      <ul id="prescription-templates-list" class="recall-rules-list" role="list"></ul>
      <p id="prescription-templates-feedback" class="feedback" role="status" hidden></p>
    </details>
    <details class="price-tools" id="studio-providers">
      <summary>Operatori</summary>
      <p class="muted">Scheda degli operatori dell’agenda: ruolo, sigla, specialità, colore, iscrizione all’albo e codice fiscale. Gli assistenti non sono operatori della visita: si indicano nel campo Assistente dell’appuntamento. Un operatore disattivato non è proposto in cartella; i nuovi operatori si aggiungono da Disponibilità agenda.</p>
      <form id="studio-providers-form" class="agenda-views" hidden>
        <label>Nome <input id="studio-provider-name" maxlength="80" required></label>
        <label>Ruolo
          <select id="studio-provider-role">
            <option value="dentist">Dentista</option><option value="hygienist">Igienista</option><option value="assistant">Assistente</option>
          </select>
        </label>
        <label>Sigla <input id="studio-provider-abbreviation" maxlength="6"></label>
        <label>Specialità <input id="studio-provider-specialty" maxlength="60" list="studio-provider-specialties"></label>
        <datalist id="studio-provider-specialties">
          <option value="Odontoiatria generale"></option><option value="Igiene dentale"></option><option value="Ortodonzia"></option>
          <option value="Chirurgia orale"></option><option value="Endodonzia"></option><option value="Parodontologia"></option>
          <option value="Protesi"></option><option value="Implantologia"></option><option value="Pedodonzia"></option>
        </datalist>
        <label>Colore <input id="studio-provider-color" type="color" value="#2f6f9f"></label>
        <label>Iscrizione all’albo <input id="studio-provider-registration" maxlength="30"></label>
        <label>Codice fiscale <input id="studio-provider-tax-code" maxlength="16" autocapitalize="characters"></label>
        <label>Listino <select id="studio-provider-fee-schedule"></select></label>
        <label>Obiettivo orario (€) <input id="studio-provider-hourly-goal" inputmode="decimal" maxlength="13" pattern="\\d{0,9}([.,]\\d{1,2})?"></label>
        <button type="submit">Salva operatore</button>
        <button id="studio-provider-cancel" type="button">Annulla</button>
      </form>
      <ul id="studio-providers-list" class="recall-rules-list" role="list"></ul>
      <p id="studio-providers-feedback" class="feedback" role="status" hidden></p>
    </details>
    <details class="price-tools" id="studio-types">
      <summary>Tipi di appuntamento</summary>
      <p class="muted">Il tipo propone durata e tempi dell’assistente nel dialogo dell’appuntamento, colora la scheda in agenda e propone le sue prestazioni al completamento della visita.</p>
      <form id="studio-types-form" class="agenda-views">
        <label>Nome <input id="studio-type-name" maxlength="60" required></label>
        <label>Durata (minuti) <input id="studio-type-minutes" type="number" min="5" max="540" step="5" required value="30"></label>
        <label>Colore <input id="studio-type-color" type="color" value="#267758" required></label>
        <label>Assistente prima (minuti) <input id="studio-type-before" type="number" min="0" max="535" step="5" value="0"></label>
        <label>Assistente dopo (minuti) <input id="studio-type-after" type="number" min="0" max="535" step="5" value="0"></label>
        <label>Prestazioni predefinite (codici separati da virgola) <input id="studio-type-codes" maxlength="250"></label>
        <button type="submit">Salva tipo</button>
        <button id="studio-type-new" type="button">Nuovo tipo</button>
      </form>
      <ul id="studio-types-list" class="recall-rules-list" role="list"></ul>
      <p id="studio-types-feedback" class="feedback" role="status" hidden></p>
    </details>
    <div id="agenda-settings-tables"></div>
    <div id="image-settings-tables"></div>
    <div id="mount-layouts-tables"></div>
    <div id="document-forms-tables"></div>
    <div id="imaging-devices-tables"></div>
    <details class="price-tools" id="studio-appointment-fields">
      <summary>Campi aggiuntivi dell’appuntamento</summary>
      <p class="muted">Campi della scheda dell’appuntamento: testo libero fino a 255 caratteri, elenco di scelte oppure sì/no. I campi disattivati conservano i valori già salvati e restano nel fumetto e nella stampa, ma non si modificano più.</p>
      <form id="studio-appointment-fields-form" class="agenda-views">
        <label>Nome <input id="studio-appointment-field-name" maxlength="100" required></label>
        <label>Tipo
          <select id="studio-appointment-field-type">
            <option value="text">Testo libero</option>
            <option value="list">Elenco di scelte</option>
            <option value="boolean">Sì/No</option>
          </select>
        </label>
        <label id="studio-appointment-field-choices-wrap">Scelte (una per riga) <textarea id="studio-appointment-field-choices" rows="3" maxlength="5100"></textarea></label>
        <label>Ordine <input id="studio-appointment-field-position" type="number" min="1" max="999" step="1" value="1" required></label>
        <button type="submit">Salva campo</button>
        <button id="studio-appointment-field-new" type="button">Nuovo campo</button>
      </form>
      <ul id="studio-appointment-fields-list" class="recall-rules-list" role="list"></ul>
      <p id="studio-appointment-fields-feedback" class="feedback" role="status" hidden></p>
    </details>
    <details class="price-tools" id="studio-appointment-rules">
      <summary>Regole di prenotazione</summary>
      <form id="studio-appointment-rules-form" class="agenda-views">
        <label>Nome <input name="name" maxlength="60" required></label>
        <label>Codice iniziale <input name="startCode" maxlength="64" required></label>
        <label>Codice finale (facoltativo) <input name="endCode" maxlength="64"></label>
        <label><input name="blockDoubleBooking" type="checkbox" checked> Blocca la doppia prenotazione</label>
        <button type="submit">Salva regola</button>
        <button id="studio-appointment-rule-new" type="button">Nuova regola</button>
      </form>
      <ul id="studio-appointment-rules-list" class="recall-rules-list" role="list"></ul>
      <p id="studio-appointment-rules-feedback" class="feedback" role="status" hidden></p>
    </details>
    <div id="tables-definitions"></div>
    <div id="tables-fee-schedules"></div>
    <details class="price-tools" id="studio-settings">
      <summary>Impostazioni dello studio</summary>
      <p class="muted">Giorni e orari dell’agenda e dei promemoria seguono il fuso dello studio. Con la data di blocco non si registrano movimenti contabili fino a quel giorno compreso.</p>
      <form id="studio-settings-form" class="agenda-views">
        <label>Fuso orario <input id="studio-time-zone" list="studio-time-zones" maxlength="64" required></label>
        <datalist id="studio-time-zones"></datalist>
        <label>Valuta <select id="studio-currency" aria-describedby="studio-currency-note">${[...currencies].map(([code, { label }]) => `<option value="${code}">${label}</option>`).join('')}</select></label>
        <label>Data di blocco contabile <input id="studio-lock-date" type="date" min="2000-01-01" max="2099-12-31"></label>
        <p id="studio-currency-note" class="muted"></p>
        <fieldset id="studio-opening-hours" class="studio-hours">
          <legend>Orari di apertura</legend>
          <div class="studio-hours__row" data-day="0"><label><input type="checkbox" data-field="open"> Lunedì</label> <label>dalle <input type="time" step="300" data-field="start"></label> <label>alle <input type="time" step="300" data-field="end"></label></div>
          <div class="studio-hours__row" data-day="1"><label><input type="checkbox" data-field="open"> Martedì</label> <label>dalle <input type="time" step="300" data-field="start"></label> <label>alle <input type="time" step="300" data-field="end"></label></div>
          <div class="studio-hours__row" data-day="2"><label><input type="checkbox" data-field="open"> Mercoledì</label> <label>dalle <input type="time" step="300" data-field="start"></label> <label>alle <input type="time" step="300" data-field="end"></label></div>
          <div class="studio-hours__row" data-day="3"><label><input type="checkbox" data-field="open"> Giovedì</label> <label>dalle <input type="time" step="300" data-field="start"></label> <label>alle <input type="time" step="300" data-field="end"></label></div>
          <div class="studio-hours__row" data-day="4"><label><input type="checkbox" data-field="open"> Venerdì</label> <label>dalle <input type="time" step="300" data-field="start"></label> <label>alle <input type="time" step="300" data-field="end"></label></div>
          <div class="studio-hours__row" data-day="5"><label><input type="checkbox" data-field="open"> Sabato</label> <label>dalle <input type="time" step="300" data-field="start"></label> <label>alle <input type="time" step="300" data-field="end"></label></div>
          <div class="studio-hours__row" data-day="6"><label><input type="checkbox" data-field="open"> Domenica</label> <label>dalle <input type="time" step="300" data-field="start"></label> <label>alle <input type="time" step="300" data-field="end"></label></div>
        </fieldset>
        <button type="submit">Salva impostazioni</button>
      </form>
      <p id="studio-settings-feedback" class="feedback" role="status" hidden></p>
    </details>
    <details class="price-tools" id="studio-profile">
      <summary>Dati dello studio</summary>
      <p class="muted">Intestazione di lettere ed estratti e dati del cedente nella FatturaPA. Con la partita IVA compilata la fattura elettronica usa questi dati al posto della configurazione del server.</p>
      <form id="studio-profile-form" class="agenda-views">
        <label>Denominazione <input name="name" disabled maxlength="80"></label>
        <label>Indirizzo <input name="street" disabled maxlength="80"></label>
        <label>CAP <input name="postalCode" disabled maxlength="5"></label>
        <label>Città <input name="city" disabled maxlength="60"></label>
        <label>Provincia <input name="province" disabled maxlength="2"></label>
        <label>Telefono <input name="phone" disabled maxlength="40"></label>
        <label>E-mail <input name="email" disabled maxlength="120" type="email"></label>
        <label>Partita IVA <input name="vatNumber" disabled maxlength="11"></label>
        <label>Codice fiscale <input name="taxCode" disabled maxlength="16"></label>
        <label>Regime fiscale <input name="taxRegime" disabled maxlength="4" placeholder="RF01"></label>
        <button type="submit">Salva dati dello studio</button>
      </form>
      <p id="studio-profile-feedback" class="feedback" role="status" hidden></p>
    </details>
    <details class="price-tools" id="carriers">
      <summary>Compagnie assicurative</summary>
      <p class="muted">Le compagnie attive compaiono come suggerimenti nelle coperture; la percentuale predefinita compila la copertura. L’identificativo pagatore serve per un futuro invio elettronico.</p>
      <form id="carriers-form" class="agenda-views">
        <label>Codice <input id="carriers-code" maxlength="32" pattern="[A-Z0-9][A-Z0-9._-]*" required></label>
        <label>Nome <input id="carriers-name" maxlength="120" required></label>
        <label>Telefono <input id="carriers-phone" maxlength="40"></label>
        <label>E-mail <input id="carriers-email" type="email" maxlength="160"></label>
        <label>Indirizzo pratiche <input id="carriers-address" maxlength="200"></label>
        <label>Identificativo pagatore <input id="carriers-payer" maxlength="40"></label>
        <label>Copertura predefinita % <input id="carriers-bps" type="number" min="0" max="100" step="1"></label>
        <button type="submit">Salva compagnia</button>
      </form>
      <ul id="carriers-list" class="recall-rules-list" role="list"></ul>
      <p id="carriers-feedback" class="feedback" role="status" hidden></p>
    </details>
    <dialog id="tables-editor" aria-labelledby="tables-editor-title">
      <form class="procedure-table-form">
        <h2 id="tables-editor-title"></h2>
        <label for="tables-code">Codice
          <input id="tables-code" type="text" maxlength="64" required>
        </label>
        <label for="tables-label">Descrizione
          <input id="tables-label" type="text" maxlength="120" required>
        </label>
        <label for="tables-price">Prezzo (EUR)
          <input id="tables-price" type="text" inputmode="decimal" maxlength="18" placeholder="0,00" required>
        </label>
        <label for="tables-category">Categoria
          <select id="tables-category"></select>
        </label>
        <p id="tables-editor-feedback" class="feedback" role="status" hidden></p>
        <div class="dialog-actions">
          <button type="button" id="tables-cancel">Annulla</button>
          <button class="primary" type="submit">Salva</button>
        </div>
      </form>
    </dialog>
    <dialog id="tables-history" aria-labelledby="tables-history-title">
      <h2 id="tables-history-title"></h2>
      <p class="muted">Il ripristino salva una nuova versione del listino. Gli addebiti già registrati conservano l’importo originale.</p>
      <p id="tables-history-message" class="feedback" role="status" hidden></p>
      <div class="table-wrap">
        <table aria-labelledby="tables-history-title">
          <thead><tr>
            <th scope="col">Versione</th><th scope="col">Data e ora UTC</th><th scope="col">Descrizione</th>
            <th scope="col">Categoria</th><th scope="col">Prezzo (EUR)</th><th scope="col">Stato</th><th scope="col">Modifica</th>
            <th scope="col">Operatore</th><th scope="col">Azioni</th>
          </tr></thead>
          <tbody id="tables-history-rows"></tbody>
        </table>
      </div>
      <div class="dialog-actions">
        <button type="button" id="tables-history-more" hidden>Carica altre revisioni</button>
        <button type="button" id="tables-history-close">Chiudi</button>
      </div>
    </dialog>
  `);

  const find = id => container.querySelector('#' + id);
  const availability = mountAgendaAvailability({
    request, container: availabilityContainer, onChanged: onAvailabilityChange, onOpenConflicts,
  });
  const openAvailability = () => availability.open(agendaDate());
  find('tables-availability').addEventListener('click', openAvailability);
  const refresh = find('tables-refresh');
  const create = find('tables-new');
  const rows = find('tables-rows');
  const feedback = find('tables-feedback');
  const editor = find('tables-editor');
  const form = editor.querySelector('form');
  const editorFeedback = find('tables-editor-feedback');
  const cancel = find('tables-cancel');
  const submit = form.querySelector('[type="submit"]');
  const code = find('tables-code');
  const label = find('tables-label');
  const price = find('tables-price');
  const category = find('tables-category');
  const categoryFilter = find('tables-category-filter');
  const query = find('tables-query');
  const inactive = find('tables-inactive');
  const historyDialog = find('tables-history');
  const historyRows = find('tables-history-rows');
  const historyMessage = find('tables-history-message');
  const historyMore = find('tables-history-more');
  const historyClose = find('tables-history-close');
  const revisionActions = {
    baseline: 'Versione iniziale acquisita', created: 'Creazione', edited: 'Modifica',
    deactivated: 'Disattivazione', reactivated: 'Riattivazione', 'batch-price': 'Variazione percentuale',
    imported: 'Importazione CSV',
  };
  let historyCode;
  let historyData;
  let historyBusy = false;
  let editing;
  let busy = false;
  let catalog = [];
  const requestCatalog = (url, options) => request(url + '?include=inactive', options);

  function showMessage(target, message = '', error = false) {
    target.textContent = message;
    target.classList.toggle('error', error);
    target.hidden = !message;
  }

  function setBusy(value) {
    busy = value;
    container.setAttribute('aria-busy', String(value));
    for (const button of [refresh, create, cancel, submit, ...rows.querySelectorAll('button')]) {
      button.disabled = value;
    }
  }

  async function perform(operation, success = '') {
    if (busy) return;
    setBusy(true);
    showMessage(feedback);
    showMessage(editorFeedback);
    try {
      const { procedures } = await operation();
      catalog = procedures;
      render();
      if (success) {
        if (editor.open) editor.close();
        onCatalogChange();
        showMessage(feedback, success);
      }
    } catch (error) {
      showMessage(editor.open ? editorFeedback : feedback, error.message, true);
    } finally {
      setBusy(false);
    }
  }

  function openEditor(procedure) {
    if (busy) return;
    editing = procedure;
    code.value = procedure?.code ?? '';
    code.readOnly = Boolean(procedure);
    label.value = procedure?.label ?? '';
    price.value = procedure ? priceInputValue(procedure.priceCents) : '';
    const current = procedure?.category ?? '';
    category.replaceChildren(new Option(t('Senza categoria'), ''), ...definitionOptions('procedure-category', current, { byName: true }));
    category.value = current;
    find('tables-editor-title').textContent = procedure ? t('Modifica prestazione') : t('Nuova prestazione');
    showMessage(editorFeedback);
    editor.showModal();
    (procedure ? label : code).focus();
  }

  const procedurePath = procedure => endpoint + '/' + encodeURIComponent(procedure.code);

  function remove(procedure) {
    if (!window.confirm(t('Eliminare dal listino la prestazione «{0}»?', t(procedure.label)))) return;
    const body = { version: procedure.version };
    return perform(() => requestCatalog(procedurePath(procedure), { method: 'DELETE', body }),
      t('Prestazione eliminata dal listino.'));
  }

  // Nome della categoria con il colore scelto nelle Definizioni.
  function categoryCell(name) {
    const cell = element('td', name ? t(name) : '—');
    const color = name && definitionEntries('procedure-category').find(entry => entry.name === name)?.color;
    if (color) {
      const swatch = element('span', '');
      swatch.className = 'studio-type-swatch';
      swatch.style.background = color;
      swatch.setAttribute('aria-hidden', 'true');
      cell.prepend(swatch);
    }
    return cell;
  }

  function render() {
    const categoryNames = new Map(catalog.filter(item => item.category).map(item => [fold(item.category), item.category]));
    const options = [...categoryNames].sort((a, b) => a[1].localeCompare(b[1], locale));
    const previousCategory = categoryFilter.value;
    categoryFilter.replaceChildren(new Option(t('Tutte le categorie'), ''), new Option(t('Senza categoria'), 'none'),
      ...options.map(([key, name]) => new Option(t(name), 'category:' + key)));
    if ([...categoryFilter.options].some(option => option.value === previousCategory)) categoryFilter.value = previousCategory;
    const term = fold(query.value.trim());
    const selectedCategory = categoryFilter.value;
    const procedures = catalog.filter(procedure => (procedure.active || inactive.checked)
      && (!selectedCategory || selectedCategory === (procedure.category ? 'category:' + fold(procedure.category) : 'none'))
      && fold([procedure.code, t(procedure.label), procedure.category ?? ''].join(' ')).includes(term));
    rows.replaceChildren(...procedures.map(procedure => {
      const row = document.createElement('tr');
      const rowCode = element('th', procedure.code);
      rowCode.scope = 'row';
      const actions = document.createElement('td');
      const controls = document.createElement('div');
      controls.className = 'procedure-table-actions';
      // Prezzi e listini hanno un permesso proprio: senza, l'elenco resta in consultazione.
      if (!can('tables:fees')) { /* sola consultazione */ } else if (procedure.active) controls.append(
        action(t('Modifica'), t('Modifica prestazione {0}', procedure.code), () => openEditor(procedure)),
        action(t('Elimina'), t('Elimina prestazione {0}', procedure.code), () => remove(procedure)),
      );
      else controls.append(action(t('Riattiva'), t('Riattiva prestazione {0}', procedure.code),
        () => perform(() => requestCatalog(procedurePath(procedure), { method: 'PUT', body: { version: procedure.version } }),
          t('Prestazione riattivata.'))));
      controls.append(action(t('Storico revisioni'), t('Revisioni di {0}', procedure.code), () => openHistory(procedure.code)));
      actions.append(controls);
      const amount = element('td', formatAmount(procedure.priceCents));
      amount.className = 'procedure-table-price';
      row.append(rowCode, element('td', t(procedure.label)), categoryCell(procedure.category), amount, actions);
      return row;
    }));
    find('tables-empty').hidden = procedures.length > 0;
    find('tables-list').hidden = procedures.length === 0;
  }

  const select = () => perform(() => requestCatalog(endpoint));
  const historyPath = () => '/api/tables/procedure-history/' + encodeURIComponent(historyCode);
  function renderHistory(data) {
    historyData = data;
    historyRows.replaceChildren(...data.revisions.map(revision => {
      const row = document.createElement('tr');
      const version = element('th', String(revision.version));
      version.scope = 'row';
      const controls = element('td');
      if (revision.version === data.version) {
        controls.textContent = t('Versione corrente');
      } else {
        controls.append(action(t('Ripristina'), t('Ripristina versione {0}', revision.version),
          () => restoreRevision(revision.version)));
      }
      const operation = revision.operation === 'restored'
        ? t('Ripristino dalla versione {0}', revision.sourceVersion) : t(revisionActions[revision.operation]);
      row.append(version, element('td', revisionDate.format(new Date(revision.occurredAt))),
        element('td', t(revision.label)), element('td', revision.category || '—'), element('td', formatAmount(revision.priceCents)),
        element('td', t(revision.active ? 'Attiva' : 'Inattiva')), element('td', operation),
        element('td', revision.actor ?? '—'), controls);
      return row;
    }));
    historyMore.hidden = data.nextBefore === null;
  }
  async function historyOperation(operation) {
    if (historyBusy) return;
    historyBusy = true;
    historyDialog.setAttribute('aria-busy', 'true');
    const buttons = [historyClose, historyMore, ...historyRows.querySelectorAll('button')];
    for (const button of buttons) button.disabled = true;
    showMessage(historyMessage);
    try {
      await operation();
    } catch (error) {
      showMessage(historyMessage, error.message, true);
    } finally {
      historyBusy = false;
      historyDialog.setAttribute('aria-busy', 'false');
      for (const button of buttons) button.disabled = false;
    }
  }
  function openHistory(procedureCode) {
    if (busy) return;
    historyCode = procedureCode;
    historyData = null;
    historyRows.replaceChildren();
    historyMore.hidden = true;
    find('tables-history-title').textContent = t('Revisioni di {0}', procedureCode);
    historyDialog.showModal();
    historyOperation(async () => renderHistory(await request(historyPath())));
  }
  function restoreRevision(sourceVersion) {
    if (historyBusy || !window.confirm(t('Ripristinare la versione {0} del listino per {1}?', sourceVersion, historyCode))) return;
    historyOperation(async () => {
      const version = historyData.version;
      let data;
      try {
        data = await request(historyPath(), { method: 'POST', body: { version, sourceVersion } });
      } catch (error) {
        if (error.status === 409) renderHistory(await request(historyPath()));
        throw error;
      }
      renderHistory(data);
      if (data.version !== version) {
        onCatalogChange?.();
        await select();
        showMessage(historyMessage, t('Revisione del listino ripristinata.'));
      } else {
        showMessage(historyMessage, t('Il listino corrisponde già alla revisione selezionata.'));
      }
    });
  }
  historyMore.addEventListener('click', () => historyOperation(async () => {
    const next = await request(historyPath() + '?before=' + historyData.nextBefore);
    renderHistory(next.version === historyData.version
      ? { ...next, revisions: [...historyData.revisions, ...next.revisions] }
      : await request(historyPath()));
  }));
  historyClose.addEventListener('click', () => historyDialog.close());
  historyDialog.addEventListener('cancel', event => { if (historyBusy) event.preventDefault(); });

  query.addEventListener('input', render);
  categoryFilter.addEventListener('change', render);
  inactive.addEventListener('change', render);
  // I comandi stanno anche nella colonna Azioni: l'elenco si apre per mostrarne l'esito.
  const showList = () => { find('procedures').open = true; };
  refresh.addEventListener('click', () => { showList(); select(); });
  create.addEventListener('click', () => openEditor());
  cancel.addEventListener('click', () => editor.close());
  editor.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    const priceCents = parseAmount(price.value);
    if (priceCents === null) {
      showMessage(editorFeedback, t('Inserisci un importo positivo con al massimo due decimali, ad esempio 25,50.'), true);
      price.focus();
      return;
    }
    showList();
    const body = { label: label.value, priceCents, category: category.value };
    if (editing) {
      body.version = editing.version;
      perform(() => requestCatalog(procedurePath(editing), { method: 'PATCH', body }), t('Prestazione aggiornata.'));
    } else {
      body.code = code.value;
      perform(() => requestCatalog(endpoint, { method: 'POST', body }), t('Prestazione aggiunta al listino.'));
    }
  });

  const toolsForm = find('price-tools-form');
  const toolsPreview = find('price-tools-preview');
  const toolsFeedback = find('price-tools-feedback');
  let toolsRequest = null;
  const toolsBody = () => ({
    percentBps: Math.round(Number(find('price-tools-percent').value) * 100),
    roundCents: Number(find('price-tools-round').value),
  });
  toolsForm.addEventListener('input', () => { toolsPreview.hidden = true; toolsRequest = null; });
  toolsForm.addEventListener('submit', async event => {
    event.preventDefault();
    const body = toolsBody();
    try {
      const { items, changed } = await request('/api/tables/price-tools/preview', { method: 'POST', body });
      toolsRequest = { ...body, versions: items.map(({ code, version }) => ({ code, version })) };
      find('price-tools-rows').replaceChildren(...items.map(item => {
        const row = document.createElement('tr');
        row.append(element('td', item.code), element('td', t(item.label)), element('td', formatAmount(item.oldCents)),
          element('td', formatAmount(item.newCents)));
        return row;
      }));
      find('price-tools-apply').disabled = changed === 0;
      toolsPreview.hidden = false;
      showMessage(toolsFeedback, t('Prezzi che cambiano: {0} di {1}.', changed, items.length));
    } catch (error) {
      showMessage(toolsFeedback, error.message, true);
    }
  });
  find('price-tools-apply').addEventListener('click', async () => {
    if (!toolsRequest) return;
    try {
      const { changed } = await request('/api/tables/price-tools/apply', { method: 'POST', body: toolsRequest });
      toolsRequest = null;
      toolsPreview.hidden = true;
      showMessage(toolsFeedback, t('Listino aggiornato: {0} prezzi.', changed));
      onCatalogChange?.();
      select();
    } catch (error) {
      showMessage(toolsFeedback, error.message, true);
    }
  });

  const importForm = find('procedure-import-form');
  const importFile = find('procedure-import-file');
  const importFeedback = find('procedure-import-feedback');
  const importPreview = find('procedure-import-preview');
  const importApply = find('procedure-import-apply');
  const importSubmit = importForm.querySelector('button');
  const importActions = {
    create: 'Nuova prestazione', update: 'Da aggiornare', unchanged: 'Invariata', skipped: 'Saltata',
  };
  let importRequest = null;
  let importBusy = false;
  function setImportBusy(value) {
    importBusy = value;
    importFile.disabled = value;
    importSubmit.disabled = value;
    importApply.disabled = value || !importRequest;
  }
  function clearImportPreview() {
    importRequest = null;
    importApply.disabled = true;
    importPreview.hidden = true;
    showMessage(importFeedback);
  }
  function renderImportPreview({ items, totals, expected }, csv) {
    find('procedure-import-rows').replaceChildren(...items.map(item => {
      const row = document.createElement('tr');
      const rowNumber = element('th', item.row);
      rowNumber.scope = 'row';
      row.append(rowNumber, element('td', item.code ?? '—'), element('td', t(item.oldLabel ?? '—')),
        element('td', t(item.label ?? '—')), element('td', item.oldCents ? formatAmount(item.oldCents) : '—'),
        element('td', item.priceCents ? formatAmount(item.priceCents) : '—'),
        element('td', t(item.error ?? importActions[item.action])));
      return row;
    }));
    importPreview.hidden = false;
    if (!totals.invalid && totals.create + totals.update > 0) importRequest = { csv, expected };
    showMessage(importFeedback, t('Nuove {0}, aggiornate {1}, invariate {2}, saltate {3}, non valide {4}.',
      totals.create, totals.update, totals.unchanged, totals.skipped, totals.invalid), totals.invalid > 0);
  }
  importFile.addEventListener('change', clearImportPreview);
  importForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (importBusy || !importFile.files[0]) return;
    clearImportPreview();
    setImportBusy(true);
    try {
      if (importFile.files[0].size > 48_000) throw new Error(t('Carica un CSV UTF-8 di massimo 48 kB.'));
      const csv = await importFile.files[0].text();
      const preview = await request('/api/tables/procedure-import/preview', { method: 'POST', body: { csv } });
      renderImportPreview(preview, csv);
    } catch (error) {
      showMessage(importFeedback, error.message, true);
    } finally {
      setImportBusy(false);
    }
  });
  importApply.addEventListener('click', async () => {
    if (importBusy || !importRequest) return;
    setImportBusy(true);
    try {
      const { totals } = await request('/api/tables/procedure-import/apply', { method: 'POST', body: importRequest });
      clearImportPreview();
      importForm.reset();
      showMessage(importFeedback, t('Importazione completata. Nuove prestazioni {0}, aggiornate {1}.', totals.create, totals.update));
      onCatalogChange?.();
      await select();
    } catch (error) {
      clearImportPreview();
      showMessage(importFeedback, error.message, true);
    } finally {
      setImportBusy(false);
      importSubmit.focus();
    }
  });

  const rulesFeedback = find('recall-rules-feedback');
  let rules = [];
  function renderRules(list) {
    rules = list;
    find('recall-rules-list').replaceChildren(...list.map(rule => {
      const item = document.createElement('li');
      item.append(element('span', rule.code + ' → ' + rule.title + ' · ' + t('ogni {0} mesi', rule.intervalMonths)),
        action(t('Elimina'), t('Elimina regola {0}', rule.code), () => rulesRequest('/api/tables/recall-rules/' + encodeURIComponent(rule.code),
          { method: 'DELETE', body: { version: rule.version } }, t('Regola eliminata.'))));
      return item;
    }));
  }
  async function rulesRequest(path, options, message) {
    try {
      const { rules: list } = await request(path, options);
      renderRules(list);
      showMessage(rulesFeedback, message ?? '');
    } catch (error) {
      showMessage(rulesFeedback, error.message, true);
    }
  }
  find('recall-rules').addEventListener('toggle', async event => {
    if (!event.target.open) return;
    try {
      const { procedures } = await request(endpoint);
      find('recall-rules-code').replaceChildren(...procedures.map(item => new Option(item.code + ' · ' + t(item.label), item.code)));
    } catch (error) {
      showMessage(rulesFeedback, error.message, true);
    }
    rulesRequest('/api/tables/recall-rules');
  });
  find('recall-rules-form').addEventListener('submit', event => {
    event.preventDefault();
    const code = find('recall-rules-code').value;
    const existing = rules.find(rule => rule.code === code);
    rulesRequest('/api/tables/recall-rules', { method: 'PUT', body: {
      code, title: find('recall-rules-title').value, intervalMonths: Number(find('recall-rules-months').value),
      ...(existing && { version: existing.version }),
    } }, t('Regola salvata.'));
  });

  const carriersFeedback = find('carriers-feedback');
  let carriers = [];
  const carrierFields = ['code', 'name', 'phone', 'email', 'address', 'payer', 'bps'].map(name => find('carriers-' + name));
  function renderCarriers(list) {
    carriers = list;
    find('carriers-list').replaceChildren(...list.map(carrier => {
      const item = document.createElement('li');
      const details = [carrier.code + ' · ' + carrier.name, carrier.phone, carrier.email, carrier.payerId && t('Pagatore {0}', carrier.payerId),
        carrier.defaultCoverageBps !== undefined && carrier.defaultCoverageBps / 100 + '%', carrier.archived && t('Archiviata')].filter(Boolean).join(' · ');
      item.append(element('span', details),
        action(t('Modifica'), t('Modifica compagnia {0}', carrier.name), () => {
          const [code, name, phone, email, address, payer, bps] = carrierFields;
          code.value = carrier.code; name.value = carrier.name; phone.value = carrier.phone; email.value = carrier.email;
          address.value = carrier.address; payer.value = carrier.payerId;
          bps.value = carrier.defaultCoverageBps === undefined ? '' : String(carrier.defaultCoverageBps / 100);
          name.focus();
        }),
        action(t(carrier.archived ? 'Ripristina' : 'Archivia'), t(carrier.archived ? 'Ripristina compagnia {0}' : 'Archivia compagnia {0}', carrier.name),
          () => carriersRequest('/api/tables/carriers/' + encodeURIComponent(carrier.code),
            { method: 'PATCH', body: { archived: !carrier.archived, version: carrier.version } }, t('Compagnia aggiornata.'))));
      return item;
    }));
  }
  async function carriersRequest(path, options, message) {
    try {
      const { carriers: list } = await request(path, options);
      renderCarriers(list);
      showMessage(carriersFeedback, message ?? '');
      return true;
    } catch (error) {
      showMessage(carriersFeedback, error.message, true);
      return false;
    }
  }
  find('carriers').addEventListener('toggle', event => {
    if (event.target.open) carriersRequest('/api/tables/carriers');
  });
  find('carriers-form').addEventListener('submit', async event => {
    event.preventDefault();
    const [code, name, phone, email, address, payer, bps] = carrierFields;
    const existing = carriers.find(carrier => carrier.code === code.value.trim());
    const saved = await carriersRequest('/api/tables/carriers', { method: 'PUT', body: {
      code: code.value.trim(), name: name.value, phone: phone.value, email: email.value, address: address.value, payerId: payer.value,
      defaultCoverageBps: bps.value === '' ? null : Math.round(Number(bps.value) * 100),
      ...(existing && { version: existing.version }),
    } }, t('Compagnia salvata.'));
    if (saved) event.target.reset();
  });

  // Configurazione dello studio: poltrone, tipi di appuntamento, fuso orario e data di blocco contabile.
  function studioSection({ name, path, key, feedbackId, render }) {
    const feedback = find(feedbackId);
    let items = [];
    async function call(options, message, resourceId) {
      try {
        const data = await request(resourceId ? path + '/' + encodeURIComponent(resourceId) : path, options);
        items = data[key];
        render(items);
        showMessage(feedback, message ?? '');
        appendConflictNotice(feedback, data.conflicts, onOpenConflicts);
        if (options) onAvailabilityChange?.();
        return true;
      } catch (error) {
        showMessage(feedback, error.message, true);
        return false;
      }
    }
    find(name).addEventListener('toggle', event => { if (event.target.open) call(); });
    return { call, items: () => items };
  }

  mountCommunicationSettings({ container: find('communication-settings'), request });

  let editingChair = null;
  const chairName = find('studio-operatory-name');
  const chairPosition = find('studio-operatory-position');
  const chairProvider = find('studio-operatory-provider');
  const chairHygienist = find('studio-operatory-hygienist');
  let chairPeople = [];
  // Operatore e igienista predefiniti della poltrona (G01): attivi, oppure quelli già assegnati.
  async function fillChairPeople(chair) {
    try {
      chairPeople = (await request('/api/tables/providers')).providers;
    } catch {
      chairPeople = [];
    }
    for (const [select, roles, current] of [[chairProvider, ['dentist', 'hygienist'], chair?.providerId], [chairHygienist, ['hygienist'], chair?.hygienistId]]) {
      select.replaceChildren(new Option(t('Nessuno'), ''), ...chairPeople
        .filter(person => (person.active && roles.includes(person.role ?? 'dentist')) || person.id === current)
        .map(person => new Option(person.name, person.id)));
      select.value = current ?? '';
    }
  }
  const personName = id => chairPeople.find(person => person.id === id)?.name;
  const chairs = studioSection({
    name: 'studio-operatories', path: '/api/tables/operatories', key: 'operatories', feedbackId: 'studio-operatories-feedback',
    render(list) {
      find('studio-operatories-list').replaceChildren(...list.map((chair, index) => {
        const item = document.createElement('li');
        const label = chair.name || t('Poltrona {0}', index + 1);
        item.append(element('span', [chair.position + '. ' + label, chair.id,
          chair.providerId && t('Operatore: {0}', personName(chair.providerId) ?? chair.providerId),
          chair.hygienistId && t('Igienista: {0}', personName(chair.hygienistId) ?? chair.hygienistId),
          !chair.active && t('Disattivata')].filter(Boolean).join(' · ')),
          action(t('Modifica'), t('Modifica poltrona {0}', label), () => {
            editingChair = chair;
            chairName.value = chair.name;
            chairPosition.value = chair.position;
            fillChairPeople(chair);
            chairName.focus();
          }),
          action(t(chair.active ? 'Disattiva' : 'Riattiva'), t(chair.active ? 'Disattiva poltrona {0}' : 'Riattiva poltrona {0}', label),
            () => chairs.call({ method: 'PUT', body: { id: chair.id, name: chair.name, position: chair.position, active: !chair.active, version: chair.version } },
              t('Poltrona aggiornata.'))));
        return item;
      }));
    },
  });
  // I nomi delle persone predefinite servono già all'elenco: si leggono all'apertura della sezione.
  find('studio-operatories').addEventListener('toggle', event => {
    if (event.target.open) fillChairPeople(editingChair).then(() => chairs.call());
  });
  find('studio-operatory-new').addEventListener('click', () => {
    editingChair = null;
    chairName.value = '';
    chairPosition.value = String(Math.min(999, Math.max(0, ...chairs.items().map(chair => chair.position)) + 1));
    fillChairPeople(null);
    chairName.focus();
  });
  find('studio-operatories-form').addEventListener('submit', async event => {
    event.preventDefault();
    const body = { name: chairName.value, position: chairPosition.valueAsNumber,
      providerId: chairProvider.value || null, hygienistId: chairHygienist.value || null,
      ...(editingChair && { id: editingChair.id, active: editingChair.active, version: editingChair.version }) };
    if (await chairs.call({ method: 'PUT', body }, t('Poltrona salvata.'))) {
      editingChair = null;
      chairName.value = '';
    }
  });

  // Token API: il valore compare solo nella risposta di creazione.
  const tokenFeedback = find('api-tokens-feedback');
  const tokenCreated = find('api-token-created');
  async function tokenCall(options, message = '') {
    try {
      const data = await request('/api/tables/api-tokens', options);
      const roleBox = find('api-token-roles');
      if (roleBox.querySelectorAll('input').length === 0) {
        for (const role of data.roles) {
          const label = document.createElement('label');
          const box = document.createElement('input');
          box.type = 'checkbox';
          box.value = role;
          label.append(box, ' ' + role);
          roleBox.append(label);
        }
      }
      find('api-tokens-list').replaceChildren(...data.tokens.map(token => {
        const item = document.createElement('li');
        const state = token.revokedAt ? t('Revocato') : token.expiresAt <= new Date().toISOString() ? t('Scaduto') : t('Attivo');
        item.append(element('span', [token.name, token.roles.join(', '), state, t('scade il {0}', token.expiresAt.slice(0, 10)),
          token.lastUsedAt && t('ultimo uso {0}', token.lastUsedAt.slice(0, 16).replace('T', ' '))].filter(Boolean).join(' · ')));
        if (!token.revokedAt) item.append(action(t('Revoca'), t('Revoca token {0}', token.name), () => {
          if (window.confirm(t('Revocare il token di {0}? Il sistema esterno non potrà più accedere.', token.name))) {
            tokenCall({ method: 'PATCH', body: { id: token.id } }, t('Token revocato.'));
          }
        }));
        return item;
      }));
      tokenCreated.hidden = !data.created;
      tokenCreated.textContent = data.created ? t('Token creato, copialo ora: {0}', data.created.token) : '';
      showMessage(tokenFeedback, message);
      return true;
    } catch (error) {
      showMessage(tokenFeedback, error.message, true);
      return false;
    }
  }
  find('api-tokens').addEventListener('toggle', event => { if (event.target.open) tokenCall(); });
  find('api-tokens-form').addEventListener('submit', async event => {
    event.preventDefault();
    const roles = [...find('api-token-roles').querySelectorAll('input:checked')].map(box => box.value);
    if (await tokenCall({ method: 'POST', body: { name: find('api-token-name').value, roles, days: find('api-token-days').valueAsNumber } })) {
      find('api-token-name').value = '';
    }
  });

  let editingTemplate = null;
  const templateName = find('message-template-name');
  const templateBody = find('message-template-body');
  const templates = studioSection({
    name: 'message-templates', path: '/api/tables/message-templates', key: 'templates', feedbackId: 'message-templates-feedback',
    render(list) {
      find('message-templates-list').replaceChildren(...list.map(template => {
        const item = document.createElement('li');
        item.append(element('span', [template.name, !template.active && t('Disattivato')].filter(Boolean).join(' · ') + ' — ' + template.body),
          action(t('Modifica'), t('Modifica modello {0}', template.name), () => {
            editingTemplate = template;
            templateName.value = template.name;
            templateBody.value = template.body;
            templateName.focus();
          }),
          action(t(template.active ? 'Disattiva' : 'Riattiva'), t(template.active ? 'Disattiva modello {0}' : 'Riattiva modello {0}', template.name),
            () => templates.call({ method: 'PUT', body: { ...template, active: !template.active } }, t('Modello aggiornato.'))));
        return item;
      }));
    },
  });
  find('message-template-new').addEventListener('click', () => {
    editingTemplate = null;
    templateName.value = '';
    templateBody.value = '';
    templateName.focus();
  });
  find('message-templates-form').addEventListener('submit', async event => {
    event.preventDefault();
    const body = { name: templateName.value, body: templateBody.value,
      ...(editingTemplate && { id: editingTemplate.id, active: editingTemplate.active, version: editingTemplate.version }) };
    if (await templates.call({ method: 'PUT', body }, t('Modello salvato.'))) {
      editingTemplate = null;
      templateName.value = '';
      templateBody.value = '';
    }
  });

  const documentTemplateForm = find('document-template-form');
  const { kind: documentKind, title: documentTitle, text: documentText, folder: documentFolder } = documentTemplateForm.elements;
  const documentFolders = bindDefinitions(documentFolder, 'document-folder');
  const documentTemplatePath = '/api/tables/document-templates';
  let editingDocumentTemplate = null;
  function showDocumentTemplateFields() {
    const isLetter = documentKind.value === 'letter';
    find('document-template-folder').hidden = !isLetter;
    find('document-template-help').textContent = isLetter
      ? t('Segnaposto disponibili: {paziente}, {destinatario}, {nota}, {data}, {autore}, {studio}.')
      : t('Segnaposto disponibili: {paziente}, {firmatario}, {data}.');
  }
  function loadDocumentTemplate(template = null) {
    editingDocumentTemplate = template;
    documentKind.value = template?.kind ?? 'consent';
    documentKind.disabled = template !== null;
    documentTitle.value = template?.title ?? '';
    documentText.value = template?.text ?? '';
    documentFolders.set(template?.kind === 'letter' ? template.folder : 'referti');
    showDocumentTemplateFields();
  }
  const documentTemplates = studioSection({
    name: 'document-templates', path: documentTemplatePath, key: 'templates', feedbackId: 'document-templates-feedback',
    render(list) {
      find('document-templates-list').replaceChildren(...list.map(template => {
        const item = element('li');
        const name = [template.title, t(template.kind === 'consent' ? 'Consenso' : 'Lettera')].join(' · ');
        item.append(element('span', template.archived ? t('{0} (archiviato)', name) : name));
        if (!template.archived) {
          item.append(action(t('Modifica'), t('Modifica modello {0}', template.title), () => {
            loadDocumentTemplate(template);
            documentTitle.focus();
          }));
        }
        const state = template.archived ? 'Riattiva' : 'Archivia';
        item.append(action(t(state), t(template.archived ? 'Riattiva modello {0}' : 'Archivia modello {0}', template.title), async () => {
          if (await documentTemplates.call({ method: 'PATCH', body: { archived: !template.archived, version: template.version } },
            t('Modello aggiornato.'), template.id)) {
            if (editingDocumentTemplate?.id === template.id) loadDocumentTemplate();
            onDocumentTemplatesChange?.();
          }
        }));
        return item;
      }));
    },
  });
  documentKind.addEventListener('change', showDocumentTemplateFields);
  showDocumentTemplateFields();
  find('document-template-new').addEventListener('click', () => {
    loadDocumentTemplate();
    documentTitle.focus();
  });
  documentTemplateForm.addEventListener('submit', async event => {
    event.preventDefault();
    const template = editingDocumentTemplate;
    const body = { kind: documentKind.value, title: documentTitle.value, text: documentText.value, folder: documentFolder.value };
    const options = template ? { method: 'PATCH', body: { ...body, version: template.version } }
      : { method: 'POST', body };
    if (await documentTemplates.call(options, t('Modello salvato.'), template?.id)) {
      loadDocumentTemplate();
      onDocumentTemplatesChange?.();
    }
  });

  mountDrugTables({ request, container: find('prescription-drugs-tables') });
  mountAgendaSettings({ request, container: find('agenda-settings-tables'), writable: agendaSettingsWritable, onChange: onAvailabilityChange });
  mountImageSettings({ request, container: find('image-settings-tables'), writable: agendaSettingsWritable });
  mountMountLayouts({ request, container: find('mount-layouts-tables'), writable: agendaSettingsWritable });
  mountImagingDevices({ request, container: find('imaging-devices-tables'), writable: agendaSettingsWritable });
  mountDocumentForms({ request, container: find('document-forms-tables'), writable: agendaSettingsWritable, accept: acceptAll, readFile });

  // Modelli di prescrizione: farmaco, posologia e parole chiave aggiuntive per il controllo delle allergie.
  const prescriptionForm = find('prescription-template-form');
  const prescriptionFields = prescriptionForm.elements;
  let editingPrescription = null;
  function loadPrescriptionTemplate(template = null) {
    editingPrescription = template;
    prescriptionFields.title.value = template?.title ?? '';
    prescriptionFields.drug.value = template?.name ?? '';
    prescriptionFields.sig.value = template?.sig ?? '';
    prescriptionFields.quantity.value = template?.quantity ?? '';
    prescriptionFields.refills.value = String(template?.refills ?? 0);
    prescriptionFields.note.value = template?.note ?? '';
    prescriptionFields.keywords.value = (template?.allergyKeywords ?? []).join(', ');
  }
  const prescriptionTemplates = studioSection({
    name: 'prescription-templates', path: '/api/tables/prescription-templates', key: 'templates', feedbackId: 'prescription-templates-feedback',
    render(list) {
      find('prescription-templates-list').replaceChildren(...list.map(template => {
        const item = element('li');
        const name = [template.title, template.name, template.sig].join(' · ');
        item.append(element('span', template.archived ? t('{0} (archiviato)', name) : name));
        if (!template.archived) {
          item.append(action(t('Modifica'), t('Modifica modello {0}', template.title), () => {
            loadPrescriptionTemplate(template);
            prescriptionFields.title.focus();
          }));
        }
        const state = template.archived ? 'Riattiva' : 'Archivia';
        item.append(action(t(state), t(template.archived ? 'Riattiva modello {0}' : 'Archivia modello {0}', template.title), async () => {
          if (await prescriptionTemplates.call({ method: 'PATCH', body: { archived: !template.archived, version: template.version } },
            t('Modello aggiornato.'), template.id) && editingPrescription?.id === template.id) loadPrescriptionTemplate();
        }));
        return item;
      }));
    },
  });
  find('prescription-template-new').addEventListener('click', () => {
    loadPrescriptionTemplate();
    prescriptionFields.title.focus();
  });
  prescriptionForm.addEventListener('submit', async event => {
    event.preventDefault();
    const template = editingPrescription;
    const body = {
      title: prescriptionFields.title.value, drug: prescriptionFields.drug.value, sig: prescriptionFields.sig.value,
      quantity: prescriptionFields.quantity.value, refills: Number(prescriptionFields.refills.value), note: prescriptionFields.note.value,
      allergyKeywords: prescriptionFields.keywords.value.split(',').map(keyword => keyword.trim()).filter(Boolean),
    };
    const options = template ? { method: 'PATCH', body: { ...body, version: template.version } } : { method: 'POST', body };
    if (await prescriptionTemplates.call(options, t('Modello salvato.'), template?.id)) loadPrescriptionTemplate();
  });

  let editingProvider = null;
  // Obiettivo orario (vuoto = nessun obiettivo); un valore non valido arriva al server, che lo rifiuta con il messaggio.
  const goalCents = value => {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    if (!/^\d{1,9}(?:[.,]\d{1,2})?$/.test(trimmed)) return -1;
    const [whole, fraction = ''] = trimmed.split(/[.,]/);
    return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  };
  const roleLabel = role => t({ dentist: 'Dentista', hygienist: 'Igienista', assistant: 'Assistente' }[role ?? 'dentist']);
  const providerForm = find('studio-providers-form');
  const providerField = id => find('studio-provider-' + id);
  const providerSection = studioSection({
    name: 'studio-providers', path: '/api/tables/providers', key: 'providers', feedbackId: 'studio-providers-feedback',
    render(list) {
      find('studio-providers-list').replaceChildren(...list.map(provider => {
        const item = document.createElement('li');
        const swatch = element('span', '■');
        swatch.style.color = provider.color;
        swatch.setAttribute('aria-hidden', 'true');
        item.append(swatch, element('span', [provider.name, roleLabel(provider.role), provider.abbreviation, provider.specialty,
          provider.registration && t('Albo {0}', provider.registration),
          provider.feeScheduleId && t('Listino: {0}', feeScheduleName(provider.feeScheduleId)),
          provider.hourlyGoalCents > 0 && t('Obiettivo {0}/h', plainMoney(provider.hourlyGoalCents)),
          !provider.active && t('Disattivato')].filter(Boolean).join(' · ')),
        action(t('Modifica'), t('Modifica operatore {0}', provider.name), () => {
          editingProvider = provider;
          for (const [id, key] of [['name', 'name'], ['abbreviation', 'abbreviation'], ['specialty', 'specialty'],
            ['color', 'color'], ['registration', 'registration'], ['tax-code', 'taxCode']]) providerField(id).value = provider[key];
          providerField('role').value = provider.role ?? 'dentist';
          fillFeeSchedules(providerField('fee-schedule'), provider.feeScheduleId ?? '');
          providerField('hourly-goal').value = provider.hourlyGoalCents ? (provider.hourlyGoalCents / 100).toFixed(2).replace('.', ',') : '';
          providerForm.hidden = false;
          providerField('name').focus();
        }),
        action(t(provider.active ? 'Disattiva' : 'Riattiva'), t(provider.active ? 'Disattiva operatore {0}' : 'Riattiva operatore {0}', provider.name),
          () => providerSection.call({ method: 'PUT', body: { ...provider, active: !provider.active } }, t('Operatore aggiornato.'))));
        return item;
      }));
    },
  });
  find('studio-provider-cancel').addEventListener('click', () => {
    editingProvider = null;
    providerForm.hidden = true;
  });
  providerForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!editingProvider) return;
    const body = { ...editingProvider, name: providerField('name').value, abbreviation: providerField('abbreviation').value,
      specialty: providerField('specialty').value, color: providerField('color').value,
      registration: providerField('registration').value, taxCode: providerField('tax-code').value,
      feeScheduleId: providerField('fee-schedule').value, role: providerField('role').value,
      hourlyGoalCents: goalCents(providerField('hourly-goal').value) };
    if (await providerSection.call({ method: 'PUT', body }, t('Operatore salvato.'))) {
      editingProvider = null;
      providerForm.hidden = true;
    }
  });

  let editingType = null;
  const typeName = find('studio-type-name');
  const typeMinutes = find('studio-type-minutes');
  const typeColor = find('studio-type-color');
  const typeBefore = find('studio-type-before');
  const typeAfter = find('studio-type-after');
  const typeCodes = find('studio-type-codes');
  const types = studioSection({
    name: 'studio-types', path: '/api/tables/appointment-types', key: 'appointmentTypes', feedbackId: 'studio-types-feedback',
    render(list) {
      find('studio-types-list').replaceChildren(...list.map(type => {
        const item = document.createElement('li');
        const swatch = element('span', '');
        swatch.className = 'studio-type-swatch';
        swatch.style.background = type.color;
        swatch.setAttribute('aria-hidden', 'true');
        const text = element('span', [type.name, t('{0} min', type.minutes),
          (type.assistantBefore || type.assistantAfter) && t('Assistente {0}+{1} min', type.assistantBefore ?? 0, type.assistantAfter ?? 0),
          type.procedureCodes?.length && t('Prestazioni: {0}', type.procedureCodes.join(', ')),
          !type.active && t('Disattivato')].filter(Boolean).join(' · '));
        text.prepend(swatch);
        item.append(text,
          action(t('Modifica'), t('Modifica tipo {0}', type.name), () => {
            editingType = type;
            typeName.value = type.name;
            typeMinutes.value = type.minutes;
            typeColor.value = type.color;
            typeBefore.value = type.assistantBefore ?? 0;
            typeAfter.value = type.assistantAfter ?? 0;
            typeCodes.value = (type.procedureCodes ?? []).join(', ');
            typeName.focus();
          }),
          action(t(type.active ? 'Disattiva' : 'Riattiva'), t(type.active ? 'Disattiva tipo {0}' : 'Riattiva tipo {0}', type.name),
            () => types.call({ method: 'PUT', body: { ...type, active: !type.active } }, t('Tipo di appuntamento aggiornato.'))));
        return item;
      }));
    },
  });
  find('studio-type-new').addEventListener('click', () => {
    editingType = null;
    find('studio-types-form').reset();
    typeName.focus();
  });
  find('studio-types-form').addEventListener('submit', async event => {
    event.preventDefault();
    const body = { name: typeName.value, minutes: typeMinutes.valueAsNumber, color: typeColor.value,
      assistantBefore: typeBefore.valueAsNumber || 0, assistantAfter: typeAfter.valueAsNumber || 0,
      procedureCodes: typeCodes.value.split(',').map(code => code.trim()).filter(Boolean),
      ...(editingType && { id: editingType.id, active: editingType.active, version: editingType.version }) };
    if (await types.call({ method: 'PUT', body }, t('Tipo di appuntamento salvato.'))) {
      editingType = null;
      event.target.reset();
    }
  });

  let editingField = null;
  const fieldType = find('studio-appointment-field-type');
  const fieldChoices = find('studio-appointment-field-choices');
  const fieldChoicesWrap = find('studio-appointment-field-choices-wrap');
  const syncFieldChoices = () => { fieldChoicesWrap.hidden = fieldType.value !== 'list'; };
  fieldType.addEventListener('change', syncFieldChoices);
  fieldType.value = 'text';
  syncFieldChoices();
  const fieldTypeLabel = kind => t({ text: 'Testo libero', list: 'Elenco di scelte', boolean: 'Sì/No' }[kind] ?? kind);
  const appointmentFields = studioSection({
    name: 'studio-appointment-fields', path: '/api/tables/appointment-fields', key: 'appointmentFields',
    feedbackId: 'studio-appointment-fields-feedback',
    render(list) {
      find('studio-appointment-fields-list').replaceChildren(...list.map(field => {
        const item = document.createElement('li');
        item.append(element('span', [field.name, fieldTypeLabel(field.type),
          field.type === 'list' && field.choices.length > 0 && t('Scelte: {0}', field.choices.join(', ')),
          t('Ordine {0}', field.position), !field.active && t('Disattivato')].filter(Boolean).join(' · ')),
        action(t('Modifica'), t('Modifica campo {0}', field.name), () => {
          editingField = field;
          find('studio-appointment-field-name').value = field.name;
          fieldType.value = field.type;
          fieldChoices.value = (field.choices ?? []).join('\n');
          find('studio-appointment-field-position').value = field.position;
          syncFieldChoices();
          find('studio-appointment-field-name').focus();
        }),
        action(t(field.active ? 'Disattiva' : 'Riattiva'), t(field.active ? 'Disattiva campo {0}' : 'Riattiva campo {0}', field.name),
          () => appointmentFields.call({ method: 'PUT', body: { ...field, active: !field.active } }, t('Campo aggiuntivo salvato.'))));
        return item;
      }));
    },
  });
  find('studio-appointment-field-new').addEventListener('click', () => {
    editingField = null;
    find('studio-appointment-fields-form').reset();
    fieldType.value = 'text';
    syncFieldChoices();
    find('studio-appointment-field-name').focus();
  });
  find('studio-appointment-fields-form').addEventListener('submit', async event => {
    event.preventDefault();
    const body = {
      name: find('studio-appointment-field-name').value,
      type: fieldType.value,
      choices: fieldType.value === 'list' ? fieldChoices.value.split(/\r?\n/).map(choice => choice.trim()).filter(Boolean) : [],
      position: find('studio-appointment-field-position').valueAsNumber,
      ...(editingField && { id: editingField.id, active: editingField.active, version: editingField.version }),
    };
    if (await appointmentFields.call({ method: 'PUT', body }, t('Campo aggiuntivo salvato.'))) {
      editingField = null;
      event.target.reset();
      fieldType.value = 'text';
      syncFieldChoices();
    }
  });

  let editingRule = null;
  const ruleForm = find('studio-appointment-rules-form');
  const ruleFields = ruleForm.elements;
  ruleForm.hidden = !can('tables:write');
  const appointmentRules = studioSection({
    name: 'studio-appointment-rules', path: '/api/tables/appointment-rules', key: 'appointmentRules',
    feedbackId: 'studio-appointment-rules-feedback',
    render(list) {
      find('studio-appointment-rules-list').replaceChildren(...list.map(rule => {
        const row = element('li', '');
        const range = rule.startCode === rule.endCode ? rule.startCode : rule.startCode + '–' + rule.endCode;
        row.append(element('span', [rule.name, range,
          t(rule.blockDoubleBooking ? 'Blocca la doppia prenotazione' : 'Doppia prenotazione consentita'),
          !rule.active && t('Disattivato')].filter(Boolean).join(' · ')));
        if (can('tables:write')) row.append(
          action(t('Modifica'), t('Modifica regola {0}', rule.name), () => {
            editingRule = rule;
            ruleFields.name.value = rule.name;
            ruleFields.startCode.value = rule.startCode;
            ruleFields.endCode.value = rule.startCode === rule.endCode ? '' : rule.endCode;
            ruleFields.blockDoubleBooking.checked = rule.blockDoubleBooking;
            ruleFields.name.focus();
          }),
          action(t(rule.active ? 'Disattiva' : 'Riattiva'), t(rule.active ? 'Disattiva regola {0}' : 'Riattiva regola {0}', rule.name),
            async () => {
              const saved = await appointmentRules.call({ method: 'PUT', body: { ...rule, active: !rule.active } }, t('Regola di prenotazione salvata.'));
              if (saved && editingRule?.id === rule.id) clearRule();
            }),
        );
        return row;
      }));
    },
  });
  function clearRule() {
    editingRule = null;
    ruleForm.reset();
  }
  find('studio-appointment-rule-new').addEventListener('click', () => {
    clearRule();
    ruleFields.name.focus();
  });
  ruleForm.addEventListener('submit', async event => {
    event.preventDefault();
    const body = { ...editingRule, name: ruleFields.name.value, startCode: ruleFields.startCode.value,
      endCode: ruleFields.endCode.value, blockDoubleBooking: ruleFields.blockDoubleBooking.checked };
    if (await appointmentRules.call({ method: 'PUT', body }, t('Regola di prenotazione salvata.'))) clearRule();
  });

  mountDefinitionTables({ request, container: find('tables-definitions'), onOpenConflicts });
  mountFeeSchedules({ request, container: find('tables-fee-schedules'), onChanged: onCatalogChange });
  if (!can('tables:fees')) {
    create.hidden = true;
    for (const id of ['price-tools-form', 'procedure-import-form', 'fee-schedules']) container.querySelector('#' + id)?.closest('details').setAttribute('hidden', '');
  }
  if (!can('tables:tokens')) find('api-tokens').hidden = true;

  let settings = null;
  const timeZone = find('studio-time-zone');
  const lockDate = find('studio-lock-date');
  const currency = find('studio-currency');
  const settingsSection = studioSection({
    name: 'studio-settings', path: '/api/tables/studio', key: 'settings', feedbackId: 'studio-settings-feedback',
    render(value) {
      settings = value;
      timeZone.value = value.timeZone;
      lockDate.value = value.lockDate ?? '';
      currency.value = value.currency;
      currency.disabled = value.currencyLocked;
      find('studio-currency-note').textContent = value.currencyLocked
        ? t('La valuta non si può cambiare: l’archivio contiene già importi, che non vengono convertiti.')
        : t('La valuta si sceglie prima di registrare importi. Dopo il cambio controlla listini, tariffe, piani assicurativi e obiettivi orari: i numeri restano uguali.');
      for (const row of find('studio-opening-hours').querySelectorAll('[data-day]')) {
        const open = value.openingHours?.[Number(row.dataset.day)] ?? null;
        row.querySelector('[data-field="open"]').checked = Boolean(open);
        row.querySelector('[data-field="start"]').value = clockText(open?.start ?? 480);
        row.querySelector('[data-field="end"]').value = clockText(open?.end ?? 1080);
      }
    },
  });
  const clockText = minute => minute >= 1440 ? '23:59' : `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  const clockMinute = (text, end) => {
    const [hours, minutes] = text.split(':').map(Number);
    const minute = hours * 60 + minutes;
    return end && minute === 1439 ? 1440 : minute;
  };
  const openingHoursValue = () => [...find('studio-opening-hours').querySelectorAll('[data-day]')].map(row => {
    if (!row.querySelector('[data-field="open"]').checked) return null;
    return { start: clockMinute(row.querySelector('[data-field="start"]').value, false), end: clockMinute(row.querySelector('[data-field="end"]').value, true) };
  });
  find('studio-settings').addEventListener('toggle', event => {
    if (!event.target.open || find('studio-time-zones').childElementCount) return;
    const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['Europe/Rome', 'UTC'];
    find('studio-time-zones').replaceChildren(...zones.map(zone => new Option(zone)));
  });
  let studioProfile = null;
  const profileForm = find('studio-profile-form');
  const profileSection = studioSection({
    name: 'studio-profile', path: '/api/tables/studio-profile', key: 'profile', feedbackId: 'studio-profile-feedback',
    render(value) {
      studioProfile = value;
      // I campi restano disattivati finché i dati non sono caricati, così il caricamento non sovrascrive ciò che si digita.
      for (const input of profileForm.querySelectorAll('input')) {
        input.value = value[input.name] ?? '';
        input.disabled = false;
      }
    },
  });
  profileForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!studioProfile) return;
    const body = Object.fromEntries([...profileForm.querySelectorAll('input')].map(input => [input.name, input.value]));
    profileSection.call({ method: 'PUT', body: { ...body, version: studioProfile.version } }, t('Dati dello studio salvati.'));
  });

  find('studio-settings-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!settings) return;
    const zone = timeZone.value.trim();
    if (zone !== settings.timeZone && !window.confirm(t('Attenzione: cambiando il fuso orario gli appuntamenti già registrati restano allo stesso istante e cambia la loro ora locale. Confermi il nuovo fuso {0}?', zone))) return;
    const newCurrency = currency.value !== settings.currency;
    if (newCurrency && !window.confirm(t('Attenzione: gli importi del listino non vengono convertiti, cambia solo la valuta. Confermi {0}?', currency.selectedOptions[0].textContent))) return;
    settingsSection.call({ method: 'PUT', body: { timeZone: timeZone.value.trim(), lockDate: lockDate.value || null, openingHours: openingHoursValue(), currency: currency.value, version: settings.version } },
      t('Impostazioni salvate. Ricarica la pagina per applicare il nuovo fuso in tutte le schermate.'))
      // Formati, etichette e limiti degli importi si leggono all'apertura della pagina.
      .then(() => { if (newCurrency && settings.currency === currency.value) window.location.reload(); });
  });

  return { select, openAvailability };
}
