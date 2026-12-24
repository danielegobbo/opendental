import { can } from './access.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { button, element, table } from './list-tools.mjs';
import { periodLabels } from './reports.mjs';

const path = '/api/tables/reports';

/** Gestione › Report: nomi, ordine, report nascosti, gruppi che li aprono e impostazioni predefinite (Report Setup del desktop). */
export function mountReportSettings({ request, container }) {
  const canWrite = can('tables:write');
  const details = element('details', undefined, 'price-tools');
  details.id = 'report-settings';
  details.innerHTML = translateMarkup(`
    <summary>Report: elenco, permessi e impostazioni</summary>
    <form class="billing-tools">
      <p class="muted">Vale per tutto lo studio. Un report nascosto non compare nell’elenco; un gruppo senza spunta non può aprirlo. Chi appartiene a più gruppi lo apre se almeno uno lo consente.</p>
      <div data-list></div>
      <p class="muted" data-locked hidden>Per scegliere i gruppi serve il permesso di gestire utenti e gruppi.</p>
      <h3>Impostazioni predefinite</h3>
      <div class="account-form-grid">
        <label>Report iniziale <select name="report"></select></label>
        <label>Periodo iniziale <select name="period"></select></label>
        <label>Orientamento di stampa <select name="orientation"><option value="portrait">Verticale</option><option value="landscape">Orizzontale</option></select></label>
        <label class="billing-check billing-wide"><input type="checkbox" name="agingNames"> Mostra i nomi dei pazienti in Anzianità dei crediti</label>
      </div>
      <p class="feedback" role="status" data-status></p>
      <div class="account-operation-actions"><button type="submit" class="primary">Salva impostazioni dei report</button></div>
    </form>`);
  container.append(details);
  mountCompensation({ request, container, canWrite });
  const $ = selector => details.querySelector(selector);
  const form = $('form');
  let data;
  const notify = (message, error = false) => {
    $('[data-status]').textContent = message;
    $('[data-status]').classList.toggle('error', error);
  };
  const box = (checked, label, disabled, change) => {
    const input = Object.assign(element('input'), { type: 'checkbox', checked, disabled });
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => change(input.checked));
    return input;
  };
  const cell = node => {
    const td = element('td');
    td.append(...[node].flat());
    return td;
  };

  function renderList(focus) {
    const move = (index, step) => {
      const [item] = data.reports.splice(index, 1);
      data.reports.splice(index + step, 0, item);
      renderList({ id: item.id, step });
    };
    $('[data-list]').replaceChildren(table([t('Ordine'), t('Report'), t('Nome dello studio'), t('Nascosto'), ...data.groups.map(group => group.name)],
      data.reports.map((report, index) => {
        const row = element('tr');
        row.dataset.report = report.id;
        const label = t(report.label);
        const up = button('↑', () => move(index, -1), t('Sposta su: {0}', label));
        const down = button('↓', () => move(index, 1), t('Sposta giù: {0}', label));
        up.disabled = !canWrite || index === 0;
        down.disabled = !canWrite || index === data.reports.length - 1;
        const name = Object.assign(element('input'), { value: report.name, maxLength: 80, placeholder: label, disabled: !canWrite });
        name.setAttribute('aria-label', t('Nome dello studio per {0}', label));
        name.addEventListener('input', () => { report.name = name.value; });
        row.append(cell([up, down]), element('td', label), cell(name),
          cell(box(report.hidden, t('Nascondi {0}', label), !canWrite, checked => { report.hidden = checked; })),
          ...data.groups.map(group => cell(box(!report.denied.includes(group.id), t('{0} può aprire {1}', group.name, label), !canWrite || !data.canGroups, checked => {
            report.denied = checked ? report.denied.filter(id => id !== group.id) : [...report.denied, group.id];
          }))));
        return row;
      })));
    if (focus) {
      const buttons = $(`tr[data-report="${focus.id}"]`).querySelectorAll('button');
      const wanted = buttons[focus.step < 0 ? 0 : 1];
      (wanted.disabled ? buttons[focus.step < 0 ? 1 : 0] : wanted).focus();
    }
  }
  function render() {
    renderList();
    $('[data-locked]').hidden = data.canGroups;
    form.elements.report.replaceChildren(...data.reports.map(report => new Option(t(report.label), report.id)));
    form.elements.period.replaceChildren(...Object.entries(periodLabels).map(([id, label]) => new Option(t(label), id)));
    for (const key of ['report', 'period', 'orientation']) form.elements[key].value = data.defaults[key];
    form.elements.agingNames.checked = data.defaults.agingNames;
    for (const input of [...form.elements].filter(node => node.closest('.account-form-grid'))) input.disabled = !canWrite;
    form.querySelector('[type="submit"]').hidden = !canWrite;
  }
  details.addEventListener('toggle', async () => {
    if (!details.open) return;
    try {
      data = await request(path);
      render();
      notify('');
    } catch (error) {
      notify(error.message, true);
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      data = await request(path, { method: 'PUT', body: { version: data.version,
        reports: data.reports.map(({ id, name, hidden, denied }) => ({ id, name, hidden, denied })),
        defaults: { report: form.elements.report.value, period: form.elements.period.value, orientation: form.elements.orientation.value, agingNames: form.elements.agingNames.checked } } });
      render();
      notify(t('Impostazioni dei report salvate.'));
    } catch (error) {
      notify(error.message, true);
    } finally {
      submit.disabled = false;
    }
  });
}

/** Gestione › Compensi degli operatori: percentuale facoltativa sulla produzione netta o sugli incassi. */
function mountCompensation({ request, container, canWrite }) {
  const url = '/api/tables/compensation';
  const details = element('details', undefined, 'price-tools');
  details.id = 'compensation-settings';
  details.innerHTML = translateMarkup(`
    <summary>Compensi degli operatori</summary>
    <form class="billing-tools">
      <p class="muted">Percentuale usata dai report dei compensi. Lascia vuoto per mostrare solo la base di calcolo. Una percentuale vale dal giorno indicato fino alla decorrenza seguente; senza data vale da sempre.</p>
      <label>In vigore dal <input type="date" name="effectiveFrom" min="2000-01-01" max="2099-12-31"></label>
      <div data-list></div>
      <p class="feedback" role="status" data-status></p>
      <div class="account-operation-actions"><button type="submit" class="primary">Salva compensi</button></div>
    </form>`);
  container.append(details);
  const form = details.querySelector('form');
  const submit = form.querySelector('[type="submit"]');
  const date = form.elements.effectiveFrom;
  let data;
  const notify = (message, error = false) => {
    const status = details.querySelector('[data-status]');
    status.textContent = message;
    status.classList.toggle('error', error);
  };
  const percentText = bps => String(bps / 100).replace('.', ',');
  const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  // Percentuale in vigore nella data scelta; senza data, quella che vale da sempre.
  const inForce = provider => provider.history.find(({ effectiveFrom }) => effectiveFrom <= date.value) ?? { bps: null, basis: 'production' };
  function historyOf(provider) {
    const list = element('ul', undefined, 'compensation-history');
    list.append(...provider.history.map(({ effectiveFrom, bps, basis }) => {
      const from = effectiveFrom ? t('dal {0}', dayFormat.format(new Date(effectiveFrom + 'T00:00:00Z'))) : t('da sempre');
      const line = element('li', from + ': ' + (bps === null ? t('nessun compenso') : percentText(bps) + '% · ' + t(basis === 'income' ? 'Incassato' : 'Produzione netta')));
      if (canWrite) {
        const remove = button(t('Elimina'), () => save({ remove: [{ id: provider.id, effectiveFrom }] }, t('Decorrenza eliminata.')));
        remove.setAttribute('aria-label', t('Elimina la decorrenza di {0}: {1}', provider.name, from));
        line.append(' ', remove);
      }
      return line;
    }));
    return provider.history.length ? list : '—';
  }
  function render() {
    date.disabled = !canWrite;
    details.querySelector('[data-list]').replaceChildren(data.providers.length ? table([t('Operatore'), t('Percentuale'), t('Base del compenso'), t('Decorrenze')], data.providers.map(provider => {
      const { bps, basis: base } = inForce(provider);
      const row = element('tr');
      row.dataset.provider = provider.id;
      const percent = Object.assign(element('input'), { name: 'percent', inputMode: 'decimal', maxLength: 6, disabled: !canWrite,
        value: bps === null ? '' : percentText(bps) });
      percent.setAttribute('aria-label', t('Percentuale di {0}', provider.name));
      const basis = Object.assign(element('select'), { name: 'basis', disabled: !canWrite });
      basis.setAttribute('aria-label', t('Base del compenso di {0}', provider.name));
      basis.append(new Option(t('Produzione netta'), 'production'), new Option(t('Incassato'), 'income'));
      basis.value = base;
      for (const field of [percent, basis]) field.addEventListener('input', () => { row.dataset.changed = ''; });
      row.append(element('td', provider.name), ...[percent, basis, historyOf(provider)].map(node => {
        const cell = element('td');
        cell.append(node);
        return cell;
      }));
      return row;
    })) : element('p', t('Nessun operatore.')));
    submit.hidden = !canWrite || !data.providers.length;
  }
  details.addEventListener('toggle', async () => {
    if (!details.open) return;
    try {
      data = await request(url);
      date.value = data.today;
      render();
      notify('');
    } catch (error) {
      notify(error.message, true);
    }
  });
  // Cambiando data le righe mostrano la percentuale di quel giorno; quelle già modificate restano come sono.
  date.addEventListener('change', () => {
    if (!data) return;
    for (const row of details.querySelectorAll('tr[data-provider]:not([data-changed])')) {
      const { bps, basis } = inForce(data.providers.find(({ id }) => id === row.dataset.provider));
      row.querySelector('[name="percent"]').value = bps === null ? '' : percentText(bps);
      row.querySelector('[name="basis"]').value = basis;
    }
  });
  async function save(changes, done) {
    submit.disabled = true;
    try {
      data = await request(url, { method: 'PUT', body: { version: data.version, ...changes } });
      render();
      notify(done);
    } catch (error) {
      notify(error.message, true);
    } finally {
      submit.disabled = false;
    }
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (date.validity.badInput || !date.checkValidity()) return notify(t('Indica da quando vale la percentuale.'), true);
    const providers = [...details.querySelectorAll('tr[data-provider]')].map(row => {
      const value = row.querySelector('[name="percent"]').value.trim();
      const bps = value === '' ? null : /^\d{1,3}(?:[.,]\d{1,2})?$/.test(value) ? Math.round(Number(value.replace(',', '.')) * 100) : NaN;
      return { id: row.dataset.provider, bps, basis: row.querySelector('[name="basis"]').value };
    });
    if (providers.some(({ bps }) => bps !== null && !(bps >= 1 && bps <= 10_000))) {
      return notify(t('La percentuale va da 0,01 a 100, oppure resta vuota.'), true);
    }
    await save({ effectiveFrom: date.value, providers }, t('Compensi salvati.'));
  });
}
