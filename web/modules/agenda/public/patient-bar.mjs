import { t } from './i18n.mjs';
import { mountModuleActions } from './module-actions.mjs';
import { patientSummary } from './patients.mjs';

// Moduli che usano tutta la larghezza: la colonna delle azioni parte aperta solo sugli schermi larghi.
const wideModules = new Set(['agenda', 'reports']);
const shownResults = 8;

/** Barra del paziente, visibile in ogni modulo: ricerca rapida, scheda aperta e comando della colonna destra. */
export function mountPatientBar({ request, userId, onSelect, onOpen, onSearchAll, moduleActions = {} }) {
  const bar = document.querySelector('#patient-bar');
  const name = bar.querySelector('#patient-bar-name');
  const detail = bar.querySelector('#patient-bar-detail');
  const form = bar.querySelector('#patient-quick-search');
  const query = bar.querySelector('#patient-quick-query');
  const status = bar.querySelector('#patient-quick-status');
  const results = bar.querySelector('#patient-quick-results');
  const popup = bar.querySelector('#patient-quick-popup');
  const toggle = bar.querySelector('#context-toggle');
  const panel = document.querySelector('#context-panel');
  const empty = panel.querySelector('#context-empty');
  const sections = panel.querySelector('#context-sections');
  const profile = document.querySelector('#patient-profile');
  const profileSections = panel.querySelector('#context-profile');
  const patientTitle = panel.querySelector('#context-patient-title');
  const groups = new Map(Object.entries(moduleActions).map(([key, options]) =>
    [key, mountModuleActions({ host: panel.querySelector('#context-module'), ...options })]));
  const wide = matchMedia('(min-width: 80rem)');
  const roomy = matchMedia('(min-width: 100rem)');
  const storageKey = 'opendental-actions:' + userId;
  let module;
  let sequence = 0;
  let timer;
  let choices = {};
  try { choices = JSON.parse(localStorage.getItem(storageKey) ?? '{}') ?? {}; } catch { /* preferenza non disponibile */ }

  function closeResults() {
    clearTimeout(timer);
    sequence++;
    popup.hidden = true;
    results.replaceChildren();
    status.textContent = '';
  }

  function resultButton(text, action) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.addEventListener('click', () => {
      closeResults();
      action();
    });
    item.append(button);
    return item;
  }

  async function search() {
    clearTimeout(timer);
    const text = query.value.trim();
    if (!text) return closeResults();
    const current = ++sequence;
    popup.hidden = false;
    status.textContent = t('Ricerca in corso…');
    try {
      const { patients, hasMore } = await request('/api/patients?' + new URLSearchParams({ q: text, status: 'active', page: 1, include: 'registration' }));
      if (current !== sequence) return;
      const rows = patients.slice(0, shownResults).map(patient => {
        const row = resultButton(patientSummary(patient), () => {
          query.value = '';
          onSelect(patient.id);
        });
        row.firstChild.dataset.quickPatient = patient.id;
        return row;
      });
      if (hasMore || patients.length > shownResults || !patients.length) {
        rows.push(resultButton(t('Cerca in Pazienti'), () => {
          query.value = '';
          onSearchAll(text);
        }));
      }
      results.replaceChildren(...rows);
      status.textContent = patients.length ? '' : t('Nessun paziente attivo trovato.');
    } catch (error) {
      if (current !== sequence) return;
      results.replaceChildren();
      status.textContent = error.message;
    }
  }

  // Collegamenti alle sezioni della scheda: seguono quelle disponibili per il paziente e per i permessi, con i conteggi nel titolo.
  let scheduled = false;
  // Fuori dal modulo Pazienti la scheda è nascosta per intero: contano solo i contenitori al suo interno.
  const nested = node => {
    const outer = node.parentElement.closest('details, [hidden]');
    return Boolean(outer && outer !== profile && profile.contains(outer));
  };
  function renderSections() {
    scheduled = false;
    const available = [...profile.querySelectorAll('details')].filter(node => !node.hidden && node.querySelector(':scope > summary')
      && !nested(node) && !node.classList.contains('row-menu'));
    const focused = document.activeElement?.dataset?.section;
    sections.replaceChildren(...available.map(node => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.section = node.id;
      button.textContent = node.querySelector(':scope > summary').textContent.trim();
      button.addEventListener('click', () => {
        onOpen();
        node.open = true;
        node.scrollIntoView({ block: 'start' });
        node.querySelector(':scope > summary').focus({ preventScroll: true });
      });
      return button;
    }));
    if (focused) [...sections.children].find(button => button.dataset.section === focused)?.focus();
    profileSections.hidden = !available.length;
  }
  new MutationObserver(records => {
    // Solo sezioni e titoli: il contenuto delle sezioni cambia spesso e non serve qui.
    if (scheduled || !records.some(({ type, target }) => type === 'attributes' || target === profile || target.parentElement === profile
      || (target.closest ?? (() => null)).call(target, 'summary') || target.parentElement?.closest('summary'))) return;
    scheduled = true;
    queueMicrotask(renderSections);
  }).observe(profile, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });

  const isOpen = () => wide.matches ? choices[module] ?? (roomy.matches || !wideModules.has(module)) : false;
  function showPanel(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  }
  function setPanel(open) {
    showPanel(open);
    // Sotto questa larghezza la colonna copre la pagina: l'apertura vale solo per quella volta.
    if (!wide.matches) return;
    choices[module] = open;
    try { localStorage.setItem(storageKey, JSON.stringify(choices)); } catch { /* preferenza non salvata */ }
  }
  toggle.addEventListener('click', () => setPanel(panel.hidden));
  panel.querySelector('#context-close').addEventListener('click', () => {
    setPanel(false);
    toggle.focus();
  });
  panel.addEventListener('click', event => {
    if (!wide.matches && event.target.closest('button') && event.target.id !== 'context-close') showPanel(false);
  });
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || wide.matches) return;
    showPanel(false);
    toggle.focus();
  });
  for (const width of [wide, roomy]) width.addEventListener('change', () => showPanel(isOpen()));

  form.addEventListener('submit', event => {
    event.preventDefault();
    search();
  });
  query.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(search, 300);
  });
  form.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || popup.hidden) return;
    event.preventDefault();
    closeResults();
    query.focus();
  });
  form.addEventListener('focusout', event => {
    if (event.relatedTarget && !form.contains(event.relatedTarget)) closeResults();
  });
  document.addEventListener('pointerdown', event => {
    if (!popup.hidden && !form.contains(event.target)) closeResults();
  });
  name.addEventListener('click', () => onOpen());

  function show(patient) {
    name.disabled = !patient;
    name.textContent = patient ? patient.firstName + ' ' + patient.lastName : t('Nessun paziente selezionato');
    detail.textContent = patient ? patientSummary(patient, { name: false }) : '';
    detail.classList.toggle('patient-bar__state', Boolean(patient && (patient.deceasedOn || patient.archivedAt || patient.inactive)));
    empty.hidden = Boolean(patient);
  }
  // La barra resta in alto: i collegamenti alle sezioni si fermano sotto la sua altezza effettiva.
  new ResizeObserver(() => document.documentElement.style.setProperty('--patient-bar-height', bar.offsetHeight + 'px')).observe(bar);
  show(null);
  renderSections();
  bar.hidden = false;
  return { show, setModule(next) {
    if (next !== module) panel.scrollTop = 0;
    module = next;
    for (const [key, group] of groups) group.show(key === next);
    // Dove la colonna ha già le azioni del modulo, le sezioni della scheda partono raccolte.
    patientTitle.hidden = !groups.has(next);
    profileSections.open = !groups.has(next);
    showPanel(isOpen());
  } };
}
