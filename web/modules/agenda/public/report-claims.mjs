import { can } from './access.mjs';
import { t } from './i18n.mjs';
import { element, selection } from './list-tools.mjs';

export function renderReportClaims(report, { table, request, refresh, notify, onCreated, isCurrent }) {
  const area = table.closest('.reports-table-wrap');
  area.parentElement.querySelector('[data-report-claims]')?.remove();
  if (report.type !== 'unclaimed-procedures' || !can('insurance:write') || !report.rows.length) return;

  const controls = element('div');
  controls.dataset.reportClaims = '';
  const create = element('button');
  create.type = 'button';
  const failures = element('ul');
  let busy = false;
  const selected = selection(size => {
    create.disabled = busy || size === 0;
    create.textContent = t('Crea bozze dagli addebiti selezionati ({0})', size);
  });
  const header = element('th');
  header.scope = 'col';
  header.append(selected.reset());
  table.tHead.rows[0].prepend(header);
  for (const [index, row] of report.rows.entries()) {
    table.tBodies[0].rows[index].insertCell(0).append(selected.box(row.id, t('Seleziona l’addebito di {0}', row.patient)));
  }
  table.tFoot.rows[0].insertCell(0);
  selected.sync();
  controls.append(create, failures);
  area.before(controls);

  create.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    create.disabled = true;
    const items = report.rows.filter(row => selected.keys.has(row.id))
      .map(({ id, patientId, coverageId }) => ({ entryId: id, patientId, coverageId }));
    try {
      const { results } = await request('/api/insurance/claims/batch', { method: 'POST', body: { items } });
      const created = results.reduce((sum, item) => sum + (item.claimIds?.length ?? 0), 0);
      if (created) onCreated?.();
      if (!controls.isConnected || !isCurrent()) return;
      const failed = results.filter(item => item.error);
      const patients = new Map(report.rows.map(row => [row.patientId, row.patient]));
      const details = failed.map(({ patientId, error }) => patients.get(patientId) + ' · ' + error);
      if (created) await refresh();
      if (!isCurrent()) return;
      const current = area.parentElement.querySelector('[data-report-claims] ul');
      (current ?? failures).replaceChildren(...details.map(detail => element('li', detail)));
      const message = t('Bozze create: {0}. Pazienti con errori: {1}.', created, failed.length);
      notify(message + (current || !details.length ? '' : ' ' + details.join(' ')), Boolean(failed.length));
    } catch (error) {
      if (controls.isConnected && isCurrent()) notify(error.message, true);
    } finally {
      busy = false;
      if (controls.isConnected) selected.sync();
    }
  });
}
