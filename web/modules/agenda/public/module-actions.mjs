import { t } from './i18n.mjs';

// Sezioni raggiungibili dalla colonna: il testo del collegamento è il titolo della sezione.
export const clinicalActions = {
  title: 'Cartella clinica',
  content: '#clinical-content',
  commands: ['#clinical-progress-open', '#clinical-summary [data-link="exam"]', '#clinical-summary [data-link="ortho"]',
    '#clinical-summary [data-link="consent"]', '#clinical-summary [data-link="communication"]'],
  groups: [{ targets: ['#clinical-teeth-title', '#clinical-log-title', '#clinical-profile-title', '#clinical-procedures-title', '#clinical-notes-title',
    '#clinical-problems-title', '#clinical-medications-title', '#clinical-perio-title', '#clinical-rx-title', '#clinical-laboratory > details > summary'] }],
};

export const accountActions = {
  title: 'Contabilità',
  content: '#account-content',
  commands: [],
  groups: [
    { targets: ['#account-form-title', '#account-pending-title', '#account-ledger-title', '#account-allocations > h3', '#account-statement-title',
      '#account-invoices-title', '#account-plans-title', '#account-split > summary', '#account-prepayments > summary', '#account-repeating > summary',
      '#account-entry-tools > details > summary', '#account-ortho > summary', '#account-household > summary', '#account-super-family > summary',
      '#account-transfer > summary', '#account-notes > summary', '#account-communications > summary'] },
    { title: 'Dello studio', targets: ['#account-billing > summary', '#account-collections > summary', '#account-batches > summary',
      '#account-daily-close > summary', '#account-deposits > summary'] },
  ],
};

export const treatmentActions = {
  title: 'Piani di cura',
  content: '#treatment-workspace',
  commands: ['#treatment-new'],
  groups: [
    { targets: ['#treatment-active-title', '#treatment-templates > summary'] },
    { title: 'Piani del paziente', each: '#treatment-plans > .treatment-plan > .treatment-plan-head h3' },
  ],
};

export const documentsActions = {
  title: 'Documenti e immagini',
  status: '#documents-list-state',
  content: '#documents-workspace',
  commands: ['#documents-compare', '#documents-print-list'],
  groups: [
    { targets: ['#documents-form > h3', '#documents-camera > summary', '#documents-acquisition > summary', '#documents-list-title',
      '#documents-mounts > summary', '#documents-letters-title', '#documents-consents-title'] },
    { title: 'Dello studio', targets: ['#documents-captures > summary'] },
  ],
};

export const recallsActions = {
  title: 'Richiami e comunicazioni',
  content: '#recall-patient-content',
  commands: [],
  groups: [
    { targets: ['#recall-items-title', '#communication-title'] },
    { title: 'Dello studio', targets: ['#recall-queue-title', '.recalls-card > .recall-campaign > summary', '#message-queue > summary', '#message-inbox > summary'] },
  ],
};

export const insuranceActions = {
  title: 'Assicurazioni',
  content: '#insurance-workspace',
  commands: [],
  groups: [
    { targets: ['#insurance-coverages-title', '#insurance-eligibility > summary', '#insurance-estimate-title', '#insurance-claims-title'] },
    { title: 'Dello studio', targets: ['#insurance-worklist-title', '#insurance-payments-title', '#insurance-submissions > summary',
      '#insurance-configuration > summary'] },
  ],
};

// «Richieste online» resta in Agenda: il suo conteggio si deve vedere anche con la colonna chiusa.
export const agendaActions = {
  title: 'Agenda',
  commands: ['#confirmations-open', '#arrivals-open', '#waitlist-open', '#openings-open', '#unscheduled-open', '#planned-open',
    '#insurance-verification-open', '#conflicts-open', '#agenda-print-open', '#availability-open'],
  groups: [{ targets: ['#agenda-presets > summary', '#pinboard-title', '#day-availability > summary', '#day-production > summary'] }],
};

export const reportsActions = {
  title: 'Report operativi',
  commands: ['#reports-print', '#reports-download'],
  groups: [{ targets: ['#reports-comparison-title', '#reports-days-title', '#reports-analytic-title', '#reports-builder summary', '#reports-charts summary'] }],
};

export const mailActions = { title: 'Posta', status: '[data-status]', commands: ['[data-new]', '[data-refresh]'], groups: [] };

export const inventoryActions = {
  title: 'Magazzino',
  status: '[data-status]',
  commands: ['[data-print-needs]', '[data-new-supply]', '[data-print-supplies]', '[data-panel="orders"] [data-new]', '[data-new-supplier]',
    '[data-panel="equipment"] [data-new]', '[data-panel="equipment"] [data-print]'],
  groups: [],
};

export const exchangeActions = {
  title: 'Scambio dati',
  commands: [],
  groups: [{ targets: ['#exchange-export-title', '#exchange-import-title', '#exchange-patients-title', '#exchange-agenda-title'] }],
};

export const auditActions = {
  title: 'Audit accessi',
  status: '#audit-integrity',
  commands: ['#audit-verify', '#audit-csv', '#audit-refresh'],
  groups: [{ targets: ['#audit-summary-title', '#audit-categories-panel > summary', '#audit-alerts-title'] }],
};

export const tablesActions = {
  title: 'Gestione',
  status: '#tables-feedback',
  commands: ['#tables-new', '#tables-availability', '#tables-refresh'],
  groups: [{ targets: ['#tables-title'] }, { title: 'Strumenti e impostazioni', each: 'details.price-tools > summary' }],
};

/**
 * Azioni di un modulo nella colonna destra. I comandi sono i pulsanti del modulo, spostati con il loro stato;
 * compaiono quando è visibile il punto da cui provengono (e `content`, se indicato).
 * I collegamenti aprono le sezioni e compaiono solo quando la sezione è disponibile.
 * `status` è il messaggio di esito del modulo: dopo un comando si porta in vista, perché la pagina può essere scorsa.
 * Un gruppo elenca sezioni fisse (`targets`) oppure una voce per ogni elemento presente (`each`).
 */
export function mountModuleActions({ host, container, title, content, status, commands, groups }) {
  const section = document.createElement('section');
  section.className = 'context-module';
  section.setAttribute('aria-label', t(title));
  const heading = document.createElement('h3');
  heading.textContent = t(title);
  section.append(heading);
  const body = content && container.querySelector(content);

  const toolbar = document.createElement('div');
  toolbar.className = 'patient-actions';
  const moved = commands.map(selector => container.querySelector(selector)).filter(Boolean)
    .map(button => ({ button, origin: button.parentElement }));
  toolbar.append(...moved.map(({ button }) => button));
  if (toolbar.children.length) section.append(toolbar);
  const outcome = status && container.querySelector(status);
  let awaiting = false;
  toolbar.addEventListener('click', () => { awaiting = Boolean(outcome); });
  container.addEventListener('pointerdown', () => { awaiting = false; });

  // Conta solo ciò che è nascosto dentro il modulo, non il modulo intero quando se ne apre un altro.
  const available = target => {
    const outer = target?.closest('[hidden]');
    return Boolean(target) && (!outer || outer === container || !container.contains(outer));
  };
  function open(target) {
    for (let details = target.closest('details'); details && container.contains(details); details = details.parentElement.closest('details')) details.open = true;
    target.closest('details, section, article, form').scrollIntoView({ block: 'start' });
    if (target.tagName !== 'SUMMARY') target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
  const lists = groups.map(({ title: groupTitle, targets = [], each }) => {
    const nav = document.createElement('nav');
    nav.className = 'context-sections';
    nav.setAttribute('aria-label', groupTitle ? t(title) + ' · ' + t(groupTitle) : t(title));
    if (groupTitle) {
      const label = document.createElement('h4');
      label.textContent = t(groupTitle);
      nav.append(label);
    }
    const link = find => {
      const button = document.createElement('button');
      button.type = 'button';
      button.addEventListener('click', () => open(find()));
      nav.append(button);
      return { button, find };
    };
    const links = targets.map(selector => link(() => container.querySelector(selector)));
    section.append(nav);
    return { nav, links, each, addLink: () => links.push(link(at(links.length))) };
    function at(index) {
      return () => container.querySelectorAll(each)[index];
    }
  });

  // Riscrivere lo stesso valore genera comunque una modifica osservata: si scrive solo quando cambia.
  const setHidden = (node, hidden) => { if (node.hidden !== hidden) node.hidden = hidden; };
  let scheduled = false;
  function update() {
    scheduled = false;
    // «hidden» resta al modulo, che lo usa per i permessi e lo stato: qui si segna solo l'origine nascosta.
    for (const { button, origin } of moved) button.classList.toggle('context-away', !available(origin));
    setHidden(toolbar, Boolean(body?.hidden) || moved.every(({ button }) => button.hidden || button.classList.contains('context-away')));
    for (const { nav, links, each, addLink } of lists) {
      if (each) while (links.length < container.querySelectorAll(each).length) addLink();
      for (const { button, find } of links) {
        const target = find();
        setHidden(button, !available(target));
        const text = target?.textContent.replace(/\s+/g, ' ').trim() ?? '';
        if (button.textContent !== text) button.textContent = text;
      }
      setHidden(nav, links.every(({ button }) => button.hidden));
    }
    section.classList.toggle('context-module--empty', toolbar.hidden && lists.every(({ nav }) => nav.hidden));
  }
  const observer = new MutationObserver(records => {
    if (awaiting && outcome.textContent && records.some(({ target }) => outcome.contains(target))) {
      awaiting = false;
      outcome.scrollIntoView({ block: 'nearest' });
    }
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(update);
  });
  observer.observe(container, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
  observer.observe(toolbar, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
  update();
  section.hidden = true;
  host.append(section);
  return { show: visible => { section.hidden = !visible; } };
}
