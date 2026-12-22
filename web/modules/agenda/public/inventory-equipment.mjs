import { can } from './access.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { formatCents, formatDate, openForm, priceText } from './inventory-form.mjs';
import { button, element, table } from './list-tools.mjs';
import { today } from './studio-zone.mjs';

const modeLabels = { purchased: 'Acquistate', sold: 'Vendute', all: 'Tutte' };

/** Attrezzature dello studio (Equipment): matricola, acquisto, vendita, valore e luogo. */
export function mountEquipment(container, { request, path: root, attempt, message, print, editor, amount }) {
  const path = root + '/equipment';
  const canEdit = can('inventory:equipment');
  container.innerHTML = translateMarkup(`
    <form class="account-form-grid" data-filters>
      <label>Elenco <select name="mode"><option value="purchased">Acquistate</option><option value="sold">Vendute</option><option value="all">Tutte</option></select></label>
      <label>Dal <input name="from" type="date"></label>
      <label>Al <input name="to" type="date"></label>
      <label>Matricola, descrizione o luogo <input name="query" type="search" maxlength="120"></label>
      <button type="submit">Mostra attrezzature</button>
    </form>
    <div class="account-operation-actions"><button type="button" class="primary" data-new>Nuova attrezzatura</button><button type="button" data-print>Stampa attrezzature</button></div>
    <div data-list></div>
    <p data-total></p>`);
  const $ = selector => container.querySelector(selector);
  const filters = $('[data-filters]');
  let shown = { equipment: [], valueCents: 0, mode: 'purchased', from: '', to: '' };
  // «Acquistate» ha solo le colonne che servono al registro dei beni, come nel desktop.
  const columns = () => [
    ['Descrizione', item => item.description], ['Matricola', item => item.serialNumber], ['Anno', item => item.modelYear], ['Acquistata il', item => formatDate(item.purchasedOn)],
    ...shown.mode === 'purchased' ? [] : [['Venduta il', item => item.soldOn ? formatDate(item.soldOn) : ''], ['Luogo', item => item.location], ['Stato', item => item.status]],
    ['Costo', item => priceText(item.costCents)], ['Valore stimato', item => priceText(item.valueCents)],
  ];
  async function load() {
    const search = Object.fromEntries(new FormData(filters));
    shown = { ...search, ...await request(path + '?' + new URLSearchParams(search)) };
    const fields = columns();
    $('[data-list]').replaceChildren(shown.equipment.length ? table([...fields.map(([label]) => t(label)), ''], shown.equipment.map(item => {
      const row = element('tr');
      const actions = element('td', undefined, 'billing-actions');
      actions.append(button(t('Apri'), () => edit(item), t('Apri l’attrezzatura {0}', item.description)));
      row.append(...fields.map(([, text], index) => index < fields.length - 2 ? element('td', text(item)) : amount(text(item))), actions);
      return row;
    })) : element('p', t('Nessuna attrezzatura con questi filtri.'), 'muted'));
    $('[data-total]').textContent = shown.equipment.length ? t('Valore stimato totale {0}', formatCents(shown.valueCents)) : '';
    if (shown.truncated) message(t('Sono mostrate le prime {0} attrezzature: restringi la ricerca.', shown.equipment.length));
  }
  async function edit(item) {
    const values = item ?? { purchasedOn: today(), serialNumber: (await request(path + '/serial')).serialNumber };
    openForm(editor, {
      title: item ? t('Attrezzatura inserita il {0}', formatDate(item.enteredOn)) : t('Nuova attrezzatura'), values,
      fields: [{ name: 'description', label: t('Descrizione'), maximum: 250, required: true, wide: true }, { name: 'serialNumber', label: t('Matricola'), maximum: 60 },
        { name: 'modelYear', label: t('Anno del modello'), maximum: 4 }, { name: 'purchasedOn', label: t('Acquistata il'), type: 'date', required: true }, { name: 'soldOn', label: t('Venduta il'), type: 'date' },
        { name: 'costCents', label: t('Costo di acquisto (EUR)'), type: 'euro', maximum: 13 }, { name: 'valueCents', label: t('Valore stimato (EUR)'), type: 'euro', maximum: 13 },
        { name: 'location', label: t('Luogo'), maximum: 120 }, { name: 'status', label: t('Stato'), maximum: 500, wide: true }],
      setup: elements => canEdit && elements.serialNumber.closest('label').after(button(t('Genera matricola'), () => attempt(async () => {
        elements.serialNumber.value = (await request(path + '/serial')).serialNumber;
      }))),
      ...(canEdit && { onSave: async next => {
        if (next.purchasedOn > today() && !window.confirm(t('La data di acquisto è futura. Continuare?'))) throw new Error(t('Correggi la data di acquisto.'));
        await request(path + (item ? '/' + item.id : ''), { method: item ? 'PATCH' : 'POST', body: { ...next, ...(item && { version: item.version }) } });
        await load();
      } }),
      ...(canEdit && can('inventory:delete-equipment') && item && { deleteText: t('Eliminare l’attrezzatura {0}?', item.description), onDelete: async () => {
        await request(path + '/' + item.id + '?version=' + item.version, { method: 'DELETE' });
        await load();
      } }),
    });
  }
  filters.addEventListener('submit', event => {
    event.preventDefault();
    attempt(load);
  });
  filters.elements.mode.addEventListener('change', () => attempt(load));
  $('[data-new]').hidden = !canEdit;
  $('[data-new]').addEventListener('click', () => attempt(() => edit()));
  $('[data-print]').addEventListener('click', () => {
    if (!shown.equipment.length) return message(t('L’elenco delle attrezzature è vuoto.'), true);
    print(t('Elenco delle attrezzature') + ' · ' + t(modeLabels[shown.mode]), page => {
      if (shown.from || shown.to) page.add('p', [shown.from && t('Dal {0}', formatDate(shown.from)), shown.to && t('Al {0}', formatDate(shown.to))].filter(Boolean).join(' · '));
      const fields = columns();
      page.addTable({ heading: fields.map(([label]) => t(label)), numericFrom: fields.length - 2, rows: shown.equipment.map(item => fields.map(([, text]) => text(item))) });
      page.add('p', t('Valore stimato totale {0}', formatCents(shown.valueCents)));
    });
  });
  return { load };
}
