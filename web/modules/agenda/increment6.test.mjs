import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Incremento 6: categorie dell'audit, farmaci, pratiche in sospeso, report personalizzati, garante e stati delle prestazioni.
const allRoles = ['reception', 'clinico', 'contabilita', 'amministratore'];

async function setup(context) {
  const store = createAgendaStore();
  const localAuth = { session: request => {
    const value = request.headers.cookie?.slice('demo-role='.length);
    if (!value) return null;
    const [roles, sub = 'local:prova'] = value.split('|');
    return { sub, name: 'Operatore Prova', roles: roles.split('+') };
  } };
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, { method = 'GET', body, roles = allRoles, sub = 'local:prova', language = 'it-IT' } = {}) => {
    const response = await fetch(base + path, {
      method, headers: { Origin: base, 'Accept-Language': language, Cookie: 'demo-role=' + roles.join('+') + '|' + sub,
        ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const isJson = response.headers.get('content-type')?.startsWith('application/json');
    return { status: response.status, headers: response.headers, data: isJson ? await response.json() : await response.text() };
  };
  const ok = async (path, options) => {
    const result = await request(path, options);
    assert.ok(result.status < 300, path + ' → ' + result.status + ' ' + JSON.stringify(result.data));
    return result.data;
  };
  const patient = async (firstName = 'Ada', lastName = 'Fittizia') =>
    (await ok('/api/patients', { method: 'POST', body: { firstName, lastName } })).patient.id;
  return { store, request, ok, patient };
}

test('shows, filters and exports the security category of audit events', async context => {
  const { request, ok, patient } = await setup(context);
  const id = await patient();
  await ok('/api/patients/' + id + '/account');
  const page = await ok('/api/audit?category=account-view');
  assert.deepEqual(page.events.map(event => [event.operation, event.category]), [['account:read', 'account-view']]);
  assert.equal((await request('/api/audit?category=inesistente')).status, 400);
  assert.equal((await request('/api/audit/summary', { roles: ['contabilita'] })).status, 403);
  const { categories } = await ok('/api/audit/summary');
  assert.equal(categories.find(item => item.id === 'patients-edit').total, 1);
  assert.ok(categories.some(item => item.total === 0 && item.description));
  const csv = await ok('/api/audit.csv?category=patients-edit', { language: 'pt-PT' });
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], 'sequence,occurredAt,actor,operation,targetId,status,changes,category,categoryLabel');
  assert.equal(lines.length, 2);
  assert.match(lines[1], /,patients-edit,Alteração de pacientes$/);
});

test('configures drugs in Tables and proposes them in patient prescriptions', async context => {
  const { request, ok, patient } = await setup(context);
  const path = '/api/tables/prescription-drugs';
  assert.equal((await request(path, { roles: ['clinico'] })).status, 403);
  const { drugs } = await ok(path, { method: 'POST', body: { name: 'Fittizolo', activeIngredient: 'sinteticolo', strength: '20 mg', form: 'bustine', sig: '1 al giorno', quantity: '6' } });
  const drug = drugs.find(item => item.name === 'Fittizolo');
  const { events } = await ok('/api/audit?operation=tables:write');
  assert.equal(events[0].targetId, drug.id);
  assert.deepEqual(events[0].changes.name, [null, 'Fittizolo']);
  const id = await patient();
  const prescriptions = await ok('/api/patients/' + id + '/clinical/prescriptions', { roles: ['clinico'] });
  assert.ok(prescriptions.drugs.some(item => item.name === 'Fittizolo 20 mg bustine' && item.quantity === '6'));
  assert.equal((await request(path + '/' + drug.id, { method: 'PATCH', body: { active: false, version: 7 } })).status, 409);
  assert.equal((await request(path + '/assente', { method: 'PATCH', body: { active: false, version: 1 } })).status, 404);

  // Un file esportato in portoghese si reimporta senza modifiche.
  const csv = await ok(path + '.csv', { language: 'pt-AO' });
  assert.match(csv, /Substância activa/);
  const preview = await ok(path + '/import/preview', { method: 'POST', body: { csv } });
  assert.deepEqual(preview.totals, { create: 0, update: 0, unchanged: 8, invalid: 0 });
  const invalid = await request(path, { method: 'POST', language: 'pt-PT', body: { name: '', activeIngredient: 'x' } });
  assert.deepEqual([invalid.status, invalid.data.error], [400, 'Nome: obrigatório, no máximo 100 caracteres.']);
});

test('serves the outstanding claims report only with patient and insurance access', async context => {
  const { store, request, ok, patient } = await setup(context);
  const id = await patient('Lia', 'Pratica');
  const coverage = store.insurance.add(id, { insurer: '=Mutua Sintetica', coverageBps: 8000, validFrom: '2026-01-01' });
  const entry = store.account.add(id, { kind: 'debit', amountCents: 12000, date: '2026-01-15', label: 'Visita' });
  const claim = store.insurance.createClaim(id, { coverageId: coverage.id, entryIds: [entry.id] });
  store.insurance.changeClaimStatus(id, claim, { action: 'send', version: 1 });
  const path = '/api/reports?type=outstanding-claims';
  const report = await ok(path, { roles: ['contabilita'] });
  assert.deepEqual(report.rows.map(row => [row.id, row.patientId, row.ageDays, row.estimateCents]), [[claim, id, 0, 9600]]);
  assert.equal(report.totals.days0to30, 9600);
  // Il ruolo clinico non legge le pratiche; un ruolo senza assicurazioni non vede il report.
  assert.equal((await request(path, { roles: ['clinico'] })).status, 403);
  assert.equal((await request(path + '&status=boh', { roles: ['contabilita'] })).status, 400);
  const csv = await ok('/api/reports.csv?type=outstanding-claims&format=spreadsheet', { roles: ['contabilita'], language: 'pt-PT' });
  assert.match(csv, /Pratica Lia;'=Mutua Sintetica;Enviado;/);
  assert.match(csv, /Valor esperado/);
});

test('runs, saves and duplicates custom reports within the permissions of each dataset', async context => {
  const { store, request, ok, patient } = await setup(context);
  const id = await patient('Rita', 'Report');
  store.account.add(id, { kind: 'debit', amountCents: 15000, date: '2026-02-03', label: 'Igiene sintetica' });
  const accountant = { roles: ['contabilita'], sub: 'local:conti' };
  const catalog = await ok('/api/reports/builder', accountant);
  assert.deepEqual(catalog.datasets.map(dataset => dataset.id), ['patients', 'entries', 'claims', 'referrals', 'coverages', 'carrierPayments']);
  assert.equal(catalog.rowLimit, 5000);
  const definition = { dataset: 'entries', columns: ['patient', 'amountCents'], filters: [{ column: 'kind', op: 'in', value: ['debit'] }] };
  const result = await ok('/api/reports/builder/run', { ...accountant, method: 'POST', body: { definition } });
  assert.deepEqual([result.rows, result.totals], [[{ patient: 'Report Rita', amountCents: 15000 }], { count: 1, amountCents: 15000 }]);
  // La contabilità non legge i dati clinici; il ruolo clinico non legge i movimenti.
  const clinical = await request('/api/reports/builder/run', { ...accountant, method: 'POST', body: { definition: { dataset: 'procedures', columns: ['code'] } } });
  assert.deepEqual([clinical.status, clinical.data.error], [403, 'Il tuo ruolo non consente di leggere questo insieme di dati.']);
  assert.equal((await request('/api/reports/builder', { roles: ['clinico'] })).status, 403);
  const invalid = await request('/api/reports/builder/run', { ...accountant, method: 'POST', language: 'pt-PT',
    body: { definition: { ...definition, columns: ['amount_cents; DROP TABLE patients'] } } });
  assert.deepEqual([invalid.status, invalid.data.error], [400, 'Coluna do relatório inválida.']);

  const csv = await ok('/api/reports/builder/run.csv', { ...accountant, method: 'POST', language: 'pt-PT', body: { definition, format: 'spreadsheet' } });
  assert.match(csv, /^Paciente;Montante \(EUR\)\r\nReport Rita;150,00\r\nTotal;150,00\r\n$/);

  const saved = await ok('/api/reports/builder', { ...accountant, method: 'POST', body: { name: 'Addebiti', definition } });
  assert.equal((await request('/api/reports/builder', { ...accountant, method: 'POST', body: { name: 'addebiti', definition } })).status, 409);
  const copy = await ok('/api/reports/builder/' + saved.id + '/duplicate', { roles: ['contabilita'], sub: 'local:altro', method: 'POST' });
  assert.equal(copy.name, 'Addebiti (copia)');
  const foreign = await request('/api/reports/builder/' + saved.id, { roles: ['contabilita'], sub: 'local:altro', method: 'PUT',
    body: { name: 'Altro', definition, version: 1 } });
  assert.equal(foreign.status, 403);
  const renamed = await ok('/api/reports/builder/' + saved.id, { ...accountant, method: 'PUT', body: { name: 'Addebiti 2026', definition, version: 1 } });
  assert.equal(renamed.version, 2);
  assert.equal((await request('/api/reports/builder/' + saved.id, { ...accountant, method: 'DELETE', body: { version: 1 } })).status, 409);
  assert.equal((await request('/api/reports/builder/' + saved.id, { ...accountant, method: 'DELETE', body: { version: 2 } })).status, 200);
  const list = await ok('/api/reports/builder', accountant);
  assert.deepEqual(list.reports.map(report => [report.name, report.editable]), [['Addebiti (copia)', false]]);

  const events = (await ok('/api/audit?operation=reports:read', { roles: ['amministratore'] })).events;
  const changes = events.filter(event => event.targetId === saved.id).map(event => event.changes);
  assert.ok(changes.some(change => change?.name?.[0] === 'Addebiti 2026' && change.name[1] === null));
  assert.ok(changes.some(change => change?.name?.[0] === null && change.name[1] === 'Addebiti' && change.dataset[1] === 'entries'));
  assert.deepEqual(changes.find(change => change?.name?.[1] === 'Addebiti 2026')?.name, ['Addebiti', 'Addebiti 2026']);
});

test('records a planned procedure from the chart and completes it once through the API', async context => {
  const { store, request, ok, patient } = await setup(context);
  const id = await patient('Teo', 'Pianificato');
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: store.studio.settings.get().timeZone }).format(new Date());
  const path = '/api/patients/' + id + '/clinical';
  const plan = store.treatment.create(id, { title: 'Piano sintetico', lines: [{ code: 'DEMO-RESTAURO', tooth: '11', priority: 'normal', quantity: 1 }] });
  const chart = await ok(path + '/procedures', { method: 'POST', roles: ['clinico'], body: { code: 'DEMO-RESTAURO', tooth: '11', date: today, note: '', status: 'planned' } });
  const planned = chart.procedures.find(item => item.status === 'planned');
  assert.deepEqual([planned.planId, planned.completable, chart.planLines], [plan.id, true, undefined]);
  assert.deepEqual(chart.odontogram.find(item => item.tooth === '11').planned, ['Restauro']);
  const done = await ok(path + '/procedures/' + planned.id, { method: 'PATCH', roles: ['clinico'], body: { action: 'complete', date: today } });
  const completed = done.procedures.find(item => item.id === planned.id);
  assert.deepEqual([completed.status, completed.pendingCharge, completed.statusHistory.length], [undefined, true, 1]);
  const again = await request(path + '/procedures/' + planned.id, { method: 'PATCH', roles: ['clinico'], language: 'pt-PT', body: { action: 'complete', date: today } });
  assert.deepEqual([again.status, again.data.error], [409, 'O procedimento já não está por executar: atualize a Ficha clínica.']);
  const events = (await ok('/api/audit?operation=clinical:write', { roles: ['amministratore'] })).events;
  assert.ok(events.some(event => event.changes?.status?.[0] === 'planned' && event.changes.status[1] === null));
});

test('assigns the household guarantor, moves members and addresses the statement through the API', async context => {
  const { request, ok, patient } = await setup(context);
  const anna = await patient('Anna', 'Garanzia');
  const bruno = await patient('Bruno', 'Garanzia');
  const dario = await patient('Dario', 'Altrove');
  const path = id => '/api/patients/' + id + '/household';
  let { household } = await ok(path(anna), { method: 'POST' });
  ({ household } = await ok(path(anna), { method: 'PATCH', body: { action: 'add', memberId: bruno, version: household.version } }));
  await ok(path(dario), { method: 'POST' });
  ({ household } = await ok(path(anna), { method: 'PATCH', body: { action: 'guarantor', memberId: bruno, note: 'Paga il padre', version: household.version } }));
  assert.deepEqual([household.contactId, household.guarantor.id, household.guarantor.explicit], [anna, bruno, true]);
  const from = household.guarantor.validFrom;
  const statement = await ok('/api/patients/' + anna + '/account/statement?' + new URLSearchParams({ from, to: from }));
  assert.deepEqual([statement.recipient.id, statement.recipient.role], [bruno, 'guarantor']);
  const balance = await ok('/api/patients/' + anna + '/account?view=household');
  assert.equal(balance.household.guarantor.id, bruno);

  const blocked = await request(path(anna), { method: 'PATCH', language: 'pt-PT',
    body: { action: 'move', memberId: bruno, targetId: dario, version: household.version } });
  assert.deepEqual([blocked.status, blocked.data.error], [409, 'Atribua outro fiador antes de remover ou mover esta pessoa.']);
  ({ household } = await ok(path(anna), { method: 'PATCH', body: { action: 'guarantor', memberId: anna, version: household.version } }));
  ({ household } = await ok(path(anna), { method: 'PATCH', body: { action: 'move', memberId: bruno, targetId: dario, version: household.version } }));
  assert.deepEqual(household.members.map(member => member.id), [anna]);
  assert.equal((await request(path(anna), { method: 'PATCH', body: { action: 'move', memberId: anna, targetId: 'x', version: household.version } })).status, 400);

  const events = (await ok('/api/audit?operation=patients:write', { roles: ['amministratore'] })).events;
  const moved = events.find(event => event.targetId === anna && event.changes?.members);
  assert.deepEqual(moved.changes.members, [[anna, bruno].sort().join(','), anna]);
  assert.ok(events.some(event => event.changes?.guarantor?.[1] === bruno));
});
