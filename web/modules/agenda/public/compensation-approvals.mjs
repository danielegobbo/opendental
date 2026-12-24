import { can } from './access.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { button, element, table } from './list-tools.mjs';

const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const formatDate = value => day.format(new Date(value.slice(0, 10) + 'T00:00:00Z'));
const formatCents = value => euro.format(value / 100);
const url = '/api/reports/compensation';

/** Report dei compensi › Conteggi: approvazione del periodo mostrato e conteggi registrati. */
export function mountCompensationApprovals({ request, container, mayApprove, onChange }) {
  const details = element('details', undefined, 'price-tools');
  details.id = 'compensation-approvals';
  details.hidden = true;
  details.innerHTML = translateMarkup(`
    <summary>Conteggi approvati</summary>
    <div class="billing-tools">
      <p class="muted">I compensi si liquidano per mese intero. Un conteggio approvato conserva gli importi pagati; se i dati di quei giorni cambiano, la differenza va nel mese seguente come conguaglio.</p>
      <h4 data-period></h4>
      <div data-proposals class="reports-table-wrap"></div>
      <h4>Conteggi registrati</h4>
      <div data-approvals class="reports-table-wrap"></div>
      <p class="feedback" role="status" data-status></p>
    </div>`);
  container.append(details);
  const $ = selector => details.querySelector(selector);
  let range = null;
  let generation = 0;
  const notify = (message, error = false) => {
    $('[data-status]').textContent = message;
    $('[data-status]').classList.toggle('error', error);
  };
  const cells = (...values) => {
    const row = element('tr');
    row.append(...values.map(value => {
      const cell = element('td');
      cell.append(...[value].flat());
      return cell;
    }));
    return row;
  };
  async function act(source, operation, done) {
    source.disabled = true;
    try {
      await operation();
      await onChange();
      await load();
      notify(done);
    } catch (error) {
      notify(error.message, true);
      source.disabled = false;
    }
  }

  function cancelAction(item) {
    const cell = element('div');
    const start = button(t('Annulla conteggio'), () => {
      const reason = Object.assign(element('input'), { maxLength: 500 });
      reason.setAttribute('aria-label', t('Motivo dell’annullamento'));
      reason.placeholder = t('Motivo dell’annullamento');
      const confirm = button(t('Conferma annullamento'), () => act(confirm,
        () => request(url + '/' + item.id, { method: 'DELETE', body: { reason: reason.value } }), t('Conteggio annullato.')));
      cell.replaceChildren(reason, confirm);
      reason.focus();
    });
    start.setAttribute('aria-label', t('Annulla il conteggio di {0}', item.provider));
    cell.append(start);
    return cell;
  }

  function render({ from, to, proposals, approvals }) {
    const allowed = can('tables:write') && mayApprove();
    $('[data-period]').textContent = t('Periodo mostrato: dal {0} al {1}', formatDate(from), formatDate(to));
    $('[data-proposals]').replaceChildren(proposals.length ? table([t('Operatore'), t('Base di calcolo'), t('Conguaglio'), t('Compenso'), t('Conteggio')], proposals.map(item => {
      const approve = button(t('Approva conteggio'), () => act(approve,
        () => request(url, { method: 'POST', body: { providerId: item.providerId, from, to, version: item.version } }), t('Conteggio approvato.')));
      approve.setAttribute('aria-label', t('Approva il conteggio di {0}', item.provider));
      return cells(item.provider, formatCents(item.baseCents), formatCents(item.settlementCents), formatCents(item.compensationCents),
        item.block ? t(item.block) : allowed ? approve : t('Da approvare'));
    })) : element('p', t('Nessun dato nel periodo selezionato.'), 'muted'));
    $('[data-approvals]').replaceChildren(approvals.length ? table([t('Operatore'), t('Periodo'), t('Compenso'), t('Di cui conguaglio'), t('Differenza successiva'), t('Approvato'), t('Stato')], approvals.map(item =>
      cells(item.provider, t('dal {0} al {1}', formatDate(item.from), formatDate(item.to)), formatCents(item.compensationCents), formatCents(item.settlementCents),
        item.cancelledAt ? '—' : formatCents(item.differenceCents), formatDate(item.approvedAt) + ' · ' + item.approvedBy,
        item.cancelledAt ? t('Annullato il {0} da {1}: {2}', formatDate(item.cancelledAt), item.cancelledBy, item.cancelReason) : allowed ? cancelAction(item) : t('Approvato'))))
      : element('p', t('Nessun conteggio approvato.'), 'muted'));
  }

  async function load() {
    if (!range || !details.open) return;
    const current = ++generation;
    try {
      const data = await request(url + '?' + new URLSearchParams(range));
      if (current === generation) {
        render(data);
        notify('');
      }
    } catch (error) {
      if (current === generation) notify(error.message, true);
    }
  }
  details.addEventListener('toggle', load);
  // `next` è il periodo del report mostrato, oppure null se non è un report dei compensi.
  return { show(next) {
    range = next;
    details.hidden = !next;
    generation++;
    return load();
  } };
}
