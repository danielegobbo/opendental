import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Definizioni, listini, storico dell'appuntamento e dettaglio prima/dopo dell'audit. Solo dati sintetici.
const allRoles = ['reception', 'clinico', 'contabilita', 'amministratore'];

async function setup(context) {
  const store = createAgendaStore();
  const localAuth = { session: request => {
    const roles = request.headers.cookie?.slice('demo-role='.length);
    return roles ? { sub: 'local:prova', name: 'Operatore Prova', roles: roles.split('+') } : null;
  } };
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, { method = 'GET', body, roles = allRoles } = {}) => {
    const response = await fetch(base + path, {
      method, headers: { Origin: base, Cookie: 'demo-role=' + roles.join('+'), ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const isJson = response.headers.get('content-type')?.startsWith('application/json');
    return { status: response.status, data: isJson ? await response.json() : await response.text() };
  };
  const ok = async (path, options) => {
    const result = await request(path, options);
    assert.ok(result.status < 300, path + ' → ' + result.status + ' ' + JSON.stringify(result.data));
    return result.data;
  };
  const lastChanges = async operation => (await ok('/api/audit?operation=' + operation)).events.find(event => event.changes)?.changes;
  return { store, request, ok, lastChanges };
}
const newPatient = async (ok, firstName = 'Ada') =>
  (await ok('/api/patients', { method: 'POST', body: { firstName, lastName: 'Fittizia' } })).patient.id;
const startMinute = Date.parse('2027-01-11T09:00:00Z') / 60_000;

test('seeds every definition category and protects reserved or used entries', async context => {
  const { store, request, ok } = await setup(context);
  const { categories, definitions } = await ok('/api/tables/definitions');
  assert.deepEqual(categories.map(item => item.id), ['payment-method', 'claim-payment-group', 'claim-work-status', 'supply-category', 'adjustment-type', 'quick-charge', 'procedure-category', 'document-folder',
    'confirmation-status', 'alert-category', 'block-type', 'clinical-note-type', 'prognosis', 'diagnosis', 'billing-type', 'referral-source',
    'household-position', 'patient-language', 'patient-class', 'task-priority', 'staff-recipient', 'staff-message', 'staff-extra', 'leave-type', 'credit-type', 'studio-site', 'relationship-degree']);
  assert.deepEqual(definitions['confirmation-status'].map(item => item.id), ['pending', 'confirmed', 'no-answer']);
  // Lettura delle voci per ogni ruolo, gestione solo per chi gestisce le Tabelle.
  assert.equal((await request('/api/definitions', { roles: ['reception'] })).status, 200);
  assert.equal((await request('/api/tables/definitions/document-folder', { method: 'PUT', roles: ['reception'],
    body: { name: 'X', position: 1 } })).status, 403);
  assert.equal((await request('/api/tables/definitions/inesistente')).status, 404);

  const path = '/api/tables/definitions/confirmation-status';
  const send = (method, body) => request(path, { method, body });
  const [pending] = definitions['confirmation-status'];
  assert.equal((await send('PUT', { ...pending, active: false })).status, 409);
  assert.equal((await send('DELETE', pending)).status, 409);
  assert.equal((await send('PUT', { name: 'Da richiamare', position: 4, color: 'rosso' })).status, 400);
  const created = (await ok(path, { method: 'PUT', body: { name: 'Da richiamare', position: 4, color: '#AA5500' } })).definitions.at(-1);
  assert.equal(created.color, '#aa5500');
  assert.equal((await send('PUT', { name: 'da richiamare', position: 5 })).status, 409);

  const patientId = await newPatient(ok);
  const { appointment } = await ok('/api/agenda', { method: 'POST', body: { patientId, operatoryId: 'chair-a', startMinute, pattern: 'XXXX' } });
  const confirmation = '/api/agenda/' + appointment.id + '/confirmation';
  assert.equal((await ok(confirmation, { method: 'PATCH', body: { version: 1, status: created.id } })).appointment.confirmationStatus, created.id);
  assert.equal((await ok('/api/agenda/confirmations?from=2027-01-11&to=2027-01-11&status=' + created.id)).appointments.length, 1);
  assert.equal((await send('DELETE', created)).status, 409, 'una voce usata non si elimina');
  await ok(path, { method: 'PUT', body: { ...created, active: false } });
  assert.equal((await request(confirmation, { method: 'PATCH', body: { version: 2, status: created.id } })).status, 400);

  const unused = store.studio.definitions.save('document-folder', { name: 'Modelli 3D', position: 9 });
  await ok('/api/tables/definitions/document-folder', { method: 'DELETE', body: { id: unused, version: 1 } });
  assert.equal(store.studio.definitions.get('document-folder', unused), null);
});

test('uses the definitions in documents, alerts, clinical notes and the procedure catalog', async context => {
  const { store, request, ok } = await setup(context);
  const { definitions } = store.studio;
  const patientId = await newPatient(ok);
  const patient = '/api/patients/' + patientId;
  const folder = definitions.save('document-folder', { name: 'Impronte', position: 7 });
  const pdf = { name: 'Scheda.pdf', category: 'document', mimeType: 'application/pdf', contentBase64: Buffer.from('%PDF-1.7\n').toString('base64') };
  await ok(patient + '/documents', { method: 'POST', body: { ...pdf, folder } });
  assert.equal((await request(patient + '/documents', { method: 'POST', body: { ...pdf, folder: 'def-assente' } })).status, 400);
  definitions.save('document-folder', { ...definitions.get('document-folder', folder), active: false });
  const [document] = store.documents.list(patientId, { editable: true });
  await ok(patient + '/documents/' + document.id, { method: 'PATCH', body: { version: document.version, folder, description: 'Prova' } });

  const alert = definitions.save('alert-category', { name: 'Amministrazione', position: 1, color: '#224466' });
  await ok(patient + '/alerts', { method: 'POST', body: { text: 'Avviso informativo' } });
  const { alerts } = await ok(patient + '/alerts', { method: 'POST', body: { text: 'Saldo da verificare', severity: alert } });
  assert.equal(alerts.find(item => item.severity === alert).text, 'Saldo da verificare');
  assert.equal((await request(patient + '/alerts', { method: 'POST', body: { text: 'X', severity: 'altro' } })).status, 400);

  const { notes } = await ok(patient + '/clinical/notes', { method: 'POST', body: { text: 'Nota sintetica', typeId: 'consultation' } });
  assert.equal(notes[0].typeId, 'consultation');
  assert.equal((await request(patient + '/clinical/notes', { method: 'POST', body: { text: 'X', typeId: 'assente' } })).status, 400);

  // La categoria rinominata aggiorna listino e regole dei piani assicurativi.
  const procedure = { label: 'Visita', priceCents: 4000 };
  const catalog = '/api/tables/procedures/DEMO-VISITA';
  assert.equal((await request(catalog, { method: 'PATCH', body: { ...procedure, version: 1, category: 'Inventata' } })).status, 400);
  await ok(catalog, { method: 'PATCH', body: { ...procedure, version: 1, category: 'diagnostica' } });
  store.carriers.save({ code: 'MUTUA', name: 'Mutua Demo' });
  const plan = { carrierCode: 'MUTUA', name: 'Base', coverageBps: 5000 };
  assert.equal((await request('/api/insurance/plans', { method: 'PUT', body: {
    ...plan, categoryRules: [{ category: 'Inventata', coverageBps: 1 }] } })).status, 400);
  await ok('/api/insurance/plans', { method: 'PUT', body: { ...plan, categoryRules: [{ category: 'Diagnostica', coverageBps: 8000 }] } });
  definitions.save('procedure-category', { ...definitions.get('procedure-category', 'diagnostic'), name: 'Prime visite' });
  assert.equal(store.account.listProcedures({ includeCategory: true }).find(item => item.code === 'DEMO-VISITA').category, 'Prime visite');
  assert.equal(store.insurance.plans.list()[0].categoryRules[0].category, 'Prime visite');
  assert.throws(() => definitions.remove('procedure-category', 'diagnostic', 2), { status: 409 });
});

test('migrates fixed confirmation states, alert types and free-text categories from an existing archive', context => {
  const folder = mkdtempSync(join(tmpdir(), 'odw-definitions-'));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const filename = join(folder, 'agenda.sqlite');
  let store = createAgendaStore(filename);
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Fittizia', birthDate: '', phone: '' });
  const { appointment } = store.save({ patientId: patient.id, patientName: 'Ada Fittizia', operatoryId: 'chair-a', startMinute, pattern: 'XX', status: 'scheduled' });
  store.close();
  // Ricostruisce le tabelle con i vincoli della versione precedente.
  const db = new DatabaseSync(filename);
  db.exec(`DELETE FROM studio_definitions WHERE category NOT IN ('payment-method', 'adjustment-type');
    ALTER TABLE studio_definitions DROP COLUMN color;
    DROP TABLE appointment_confirmation_events;
    CREATE TABLE appointment_confirmation_events (id INTEGER PRIMARY KEY, appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'no-answer')), source TEXT NOT NULL, actor TEXT NOT NULL,
      actor_name TEXT NOT NULL, occurred_at TEXT NOT NULL) STRICT;
    INSERT INTO appointment_confirmation_events VALUES (1, '${appointment.id}', 'confirmed', 'manual', 'demo', 'Demo locale', '2026-12-01T08:00:00.000Z');
    DROP TABLE patient_alerts;
    CREATE TABLE patient_alerts (id TEXT PRIMARY KEY NOT NULL, patient_id TEXT NOT NULL REFERENCES patients(id), text TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'medical')), author TEXT NOT NULL, created_at TEXT NOT NULL,
      archived_at TEXT, version INTEGER NOT NULL DEFAULT 1) STRICT;
    INSERT INTO patient_alerts VALUES ('avviso-1', '${patient.id}', 'Avviso storico', 'medical', 'Demo', '2026-12-01T08:00:00.000Z', NULL, 1);
    UPDATE account_procedure_prices SET category = 'Categoria libera' WHERE code = 'DEMO-VISITA';`);
  db.close();
  for (let opening = 0; opening < 2; opening++) {
    store = createAgendaStore(filename);
    const { definitions } = store.studio;
    assert.equal(definitions.list('procedure-category').filter(item => item.name === 'Categoria libera').length, 1);
    assert.equal(store.confirmations.statusOf(appointment.id), 'confirmed');
    assert.equal(store.patientAlerts.list(patient.id)[0].severity, 'medical');
    assert.deepEqual(store.account.feeSchedules.list().map(item => [item.id, item.isDefault]), [['studio', true]]);
    if (opening === 0) {
      const status = definitions.save('confirmation-status', { name: 'Da richiamare', position: 4 });
      assert.equal(store.confirmations.update(appointment.id, 1, status, null).appointment.confirmationStatus, status);
      store.confirmations.update(appointment.id, 2, 'confirmed', null);
    }
    store.close();
  }
});

test('manages fee schedules and applies patient, provider and studio prices in this order', async context => {
  const { store, request, ok } = await setup(context);
  const base = '/api/tables/fee-schedules';
  assert.equal((await request(base, { roles: ['clinico'] })).status, 403);
  await ok(base, { method: 'PUT', body: { name: 'Convenzione Demo', copyFrom: 'studio' } });
  const { feeSchedules } = await ok(base, { method: 'PUT', body: { name: 'Operatore Demo' } });
  const convention = feeSchedules.find(item => item.name === 'Convenzione Demo');
  const operator = feeSchedules.find(item => item.name === 'Operatore Demo');
  assert.equal(convention.priceCount, 6);
  assert.equal((await request(base, { method: 'PUT', body: { name: 'convenzione demo' } })).status, 409);
  assert.equal((await request(base + '/studio/prices', { method: 'PUT', body: { version: 1, prices: [{ code: 'DEMO-VISITA', priceCents: 1 }] } })).status, 409);

  const adjustment = { percentBps: -1000, roundCents: 100, version: 1 };
  const preview = await ok(base + '/' + convention.id + '/adjust/preview', { method: 'POST', body: adjustment });
  assert.deepEqual(preview.items.find(item => item.code === 'DEMO-VISITA'), { code: 'DEMO-VISITA', label: 'Visita', oldCents: 4000, newCents: 3600 });
  assert.equal(store.account.feeSchedules.get(convention.id).version, 1);
  await ok(base + '/' + convention.id + '/adjust/apply', { method: 'POST', body: adjustment });
  assert.equal((await request(base + '/' + convention.id + '/adjust/apply', { method: 'POST', body: adjustment })).status, 409);

  // CSV: lo stesso formato dell'esportazione; il prezzo vuoto torna a quello dello studio.
  const csv = await ok(base + '/' + convention.id + '.csv');
  assert.match(csv, /Codice;Descrizione;Prezzo \(EUR\)\r\nDEMO-VISITA;Visita;36,00/);
  const changed = { csv: csv.replace('Visita;36,00', 'Visita;35,50').replace('Igiene;54,00', 'Igiene;'), version: 2 };
  const checked = await ok(base + '/' + convention.id + '/import/preview', { method: 'POST', body: changed });
  assert.deepEqual(checked.totals, { set: 1, cleared: 1, unchanged: 4, invalid: 0 });
  await ok(base + '/' + convention.id + '/import/apply', { method: 'POST', body: changed });
  assert.equal((await request(base + '/' + convention.id + '/import/apply', { method: 'POST',
    body: { csv: 'Codice;Prezzo (EUR)\nASSENTE;10,00', version: 3 } })).status, 400);
  await ok(base + '/' + operator.id + '/prices', { method: 'PUT', body: { version: 1, prices: [{ code: 'DEMO-VISITA', priceCents: 5200 }] } });
  assert.equal((await request(base + '/' + operator.id + '/prices', { method: 'PUT', body: { version: 2, prices: [{ code: 'DEMO-VISITA', priceCents: 0 }] } })).status, 400);

  store.availability.addProvider('Dott. Prova');
  const [provider] = store.availability.providers();
  await ok('/api/tables/providers', { method: 'PUT', body: { ...provider, feeScheduleId: operator.id } });
  const [patientId, otherId] = [await newPatient(ok), await newPatient(ok, 'Bea')];
  assert.equal((await request('/api/patients/' + patientId, { method: 'PATCH', body: { version: 1, feeScheduleId: 'assente' } })).status, 400);
  await ok('/api/patients/' + patientId, { method: 'PATCH', body: { version: 1, feeScheduleId: convention.id } });

  // Conto: il prezzo valido è quello risolto per il paziente.
  const account = await ok('/api/patients/' + patientId + '/account?include=procedures');
  assert.equal(account.feeSchedule.name, 'Convenzione Demo');
  assert.equal(account.procedures.find(item => item.code === 'DEMO-VISITA').priceCents, 3550);
  assert.equal(account.procedures.find(item => item.code === 'DEMO-IGIENE').priceCents, 6000, 'senza prezzo proprio vale lo studio');
  const charge = { kind: 'debit', date: '2026-03-02', procedureCode: 'DEMO-VISITA' };
  assert.equal((await request('/api/patients/' + patientId + '/account', { method: 'POST', body: { ...charge, amountCents: 4000 } })).status, 409);
  await ok('/api/patients/' + patientId + '/account', { method: 'POST', body: { ...charge, amountCents: 3550 } });

  // Cartella: paziente, poi operatore, poi studio.
  const pending = async (id, providerId) => {
    const done = await ok('/api/patients/' + id + '/clinical/procedures', { method: 'POST', body: { code: 'DEMO-VISITA', tooth: '', date: '2026-03-02', note: '', providerId } });
    assert.ok(done.procedures.length);
    return store.workflow.pendingCharges(id).at(-1).unitCents;
  };
  assert.equal(await pending(patientId, provider.id), 3550);
  assert.equal(await pending(otherId, provider.id), 5200);
  assert.equal(await pending(otherId), 4000);

  // Piano di cura e completamento della visita con prestazioni aggiuntive.
  const { plan } = await ok('/api/patients/' + patientId + '/treatment', { method: 'POST', body: {
    title: 'Piano sintetico', lines: [{ code: 'DEMO-VISITA', tooth: '', priority: 'high', quantity: 1 }] } });
  assert.equal(plan.lines[0].unitCents, 3550);
  const past = Date.parse('2026-03-02T09:00:00Z') / 60_000;
  store.availability.addWindow({ kind: 'shift', providerId: provider.id, operatoryId: null, startMinute: past, endMinute: past + 60, reason: '', blocking: 1 });
  const { appointment } = store.save({ patientId: otherId, patientName: 'Bea Fittizia', operatoryId: 'chair-a', startMinute: past, pattern: 'XX',
    status: 'scheduled', providerId: provider.id });
  const detail = await ok('/api/agenda/' + appointment.id + '/treatment');
  assert.equal(detail.catalog.find(item => item.code === 'DEMO-VISITA').priceCents, 5200);
  await ok('/api/agenda/' + appointment.id + '/treatment/complete', { method: 'POST', body: { version: 1, procedures: [{ code: 'DEMO-VISITA' }] } });
  assert.deepEqual(store.workflow.pendingCharges(otherId).map(item => item.unitCents).sort(), [4000, 5200, 5200]);

  // Un listino disattivato non si assegna e non si applica più.
  const current = store.account.feeSchedules.get(convention.id);
  await ok(base, { method: 'PUT', body: { ...current, active: false } });
  assert.equal(await pending(patientId), 4000);
  await ok('/api/patients/' + patientId, { method: 'PATCH', body: { version: 2, phone: '+39 000 000' } });
});

test('writes the appointment history in the same transaction with author and values before and after', async context => {
  const { store, request, ok } = await setup(context);
  const patientId = await newPatient(ok);
  const { appointment } = await ok('/api/agenda', { method: 'POST', body: { patientId, operatoryId: 'chair-a', startMinute, pattern: 'XXXX' } });
  const path = '/api/agenda/' + appointment.id;
  const move = { version: 1, operatoryId: 'chair-b', startMinute: startMinute + 60, pattern: 'XX', note: 'Portare lastre' };
  await ok(path, { method: 'PATCH', body: move });
  await ok(path + '/confirmation', { method: 'PATCH', body: { version: 2, status: 'confirmed' } });
  await ok(path, { method: 'PATCH', body: { version: 3, status: 'broken' } });
  assert.equal((await request(path, { method: 'PATCH', body: { version: 3, status: 'broken' } })).status, 409);
  const { events, names } = await ok(path + '/history', { roles: ['clinico'] });
  assert.deepEqual(events.map(event => event.action), ['updated', 'confirmation', 'updated', 'created']);
  assert.deepEqual(events[0].changes, { status: ['scheduled', 'broken'] });
  assert.deepEqual(events[1].changes, { confirmation: ['pending', 'confirmed'] });
  assert.deepEqual(events[2].changes, { startMinute: [startMinute, startMinute + 60], operatoryId: ['chair-a', 'chair-b'],
    pattern: ['XXXX', 'XX'], note: ['', 'Portare lastre'] });
  assert.ok(events.every(event => event.actorName === 'Operatore Prova' && event.actor === 'local:prova' && event.occurredAt));
  assert.equal(names.operatoryId['chair-b'], 'Poltrona 2');
  assert.equal((await request(path + '/history', { roles: ['contabilita'] })).status, 403);
  assert.equal((await request('/api/agenda/00000000-0000-0000-0000-000000000000/history')).status, 404);

  // Una scrittura annullata non lascia eventi; la modifica fuori da una richiesta resta attribuita alla demo.
  const before = store.appointmentHistory.list(appointment.id).length;
  const other = store.save({ patientId, patientName: 'Ada Fittizia', operatoryId: 'chair-a', startMinute, pattern: 'XX', status: 'scheduled' }).appointment;
  assert.throws(() => store.save({ id: other.id, version: 1, startMinute: startMinute + 5, operatoryId: 'chair-a' }, { waitlistId: 'assente' }));
  assert.equal(store.appointmentHistory.list(other.id).length, 1);
  assert.equal(store.appointmentHistory.list(other.id)[0].actor, 'demo');
  assert.equal(store.appointmentHistory.list(appointment.id).length, before);
  await ok('/api/agenda/' + other.id, { method: 'DELETE', body: { version: 1 } });
  assert.equal((await ok('/api/agenda/' + other.id + '/history')).events[0].action, 'deleted');
});

test('records values before and after for accounts, plans, insurance, documents, tables and clinical writes', async context => {
  const { store, ok, lastChanges } = await setup(context);
  const patientId = await newPatient(ok);
  const patient = '/api/patients/' + patientId;

  await ok(patient + '/account', { method: 'POST', body: { kind: 'payment', amountCents: 5000, date: '2026-03-02', label: 'Acconto', method: 'cash' } });
  let changes = await lastChanges('account:write');
  assert.deepEqual([changes.amountCents, changes.method, changes.record[0]], [[null, 5000], [null, 'cash'], null]);
  const [entry] = store.account.get(patientId).entries;
  await ok(patient + '/account/entries/' + entry.id + '/reverse', { method: 'POST', body: { note: 'Errore di cassa' } });
  changes = await lastChanges('account:write');
  assert.ok(changes[entry.id.slice(0, 8) + '.reversedBy'][1]);

  const { plan } = await ok(patient + '/treatment', { method: 'POST', body: {
    title: 'Piano sintetico', lines: [{ code: 'DEMO-VISITA', tooth: '', priority: 'high', quantity: 1 }] } });
  await ok(patient + '/treatment', { method: 'PATCH', body: { action: 'accept', planId: plan.id, version: plan.version } });
  changes = await lastChanges('treatment:write');
  assert.deepEqual(changes.record, [plan.id, plan.id]);
  assert.deepEqual(changes.status, ['proposed', 'accepted']);

  const coverage = { insurer: 'Mutua Demo', policy: 'P-1', coverageBps: 5000, validFrom: '2026-01-01' };
  await ok(patient + '/insurance', { method: 'POST', body: coverage });
  const [saved] = store.insurance.list(patientId, { editable: true });
  await ok(patient + '/insurance/' + saved.id, { method: 'PATCH', body: { ...coverage, coverageBps: 7000, version: saved.version } });
  assert.deepEqual((await lastChanges('insurance:write')).coverageBps, [5000, 7000]);

  await ok(patient + '/documents', { method: 'POST', body: { name: 'Scheda.pdf', category: 'document', mimeType: 'application/pdf',
    contentBase64: Buffer.from('%PDF-1.7\n').toString('base64') } });
  const [document] = store.documents.list(patientId, { editable: true });
  await ok(patient + '/documents/' + document.id, { method: 'PATCH', body: { version: document.version, folder: 'referti' } });
  changes = await lastChanges('documents:write');
  assert.deepEqual(changes.folder, ['altro', 'referti']);
  assert.ok(!JSON.stringify(changes).includes('contentBase64'));

  await ok(patient + '/clinical/teeth', { method: 'PUT', body: { tooth: '11', status: 'observed' } });
  assert.deepEqual(await lastChanges('clinical:write'), { record: [null, '11'], tooth: [null, '11'], status: [null, 'observed'] });
  await ok(patient + '/clinical/notes', { method: 'POST', body: { text: 'Nota sintetica', typeId: 'progress' } });
  changes = await lastChanges('clinical:write');
  assert.deepEqual([changes.text, changes.typeId], [[null, 'Nota sintetica'], [null, 'progress']]);

  const { definitions } = await ok('/api/tables/definitions/adjustment-type');
  await ok('/api/tables/definitions/adjustment-type', { method: 'PUT', body: { ...definitions[0], name: 'Cortesia' } });
  assert.deepEqual(await lastChanges('tables:write'), { record: ['courtesy', 'courtesy'], name: ['Sconto di cortesia', 'Cortesia'] });
  await ok('/api/tables/procedures/DEMO-VISITA', { method: 'PATCH', body: { version: 1, label: 'Visita', priceCents: 4500 } });
  assert.deepEqual(await lastChanges('tables:write'), { record: ['DEMO-VISITA', 'DEMO-VISITA'], priceCents: [4000, 4500] });
  const { feeSchedules } = await ok('/api/tables/fee-schedules', { method: 'PUT', body: { name: 'Convenzione Demo' } });
  const schedule = feeSchedules.find(item => !item.isDefault);
  assert.deepEqual((await lastChanges('tables:write')).name, [null, 'Convenzione Demo']);
  await ok('/api/tables/fee-schedules/' + schedule.id + '/prices', { method: 'PUT', body: { version: 1, prices: [{ code: 'DEMO-VISITA', priceCents: 3000 }] } });
  assert.deepEqual((await lastChanges('tables:write')).priceCents, [null, 3000]);
  store.availability.addProvider('Dott. Prova');
  const [provider] = store.availability.providers();
  await ok('/api/tables/providers', { method: 'PUT', body: { ...provider, feeScheduleId: schedule.id } });
  assert.deepEqual((await lastChanges('tables:write')).feeScheduleId, ['', schedule.id]);
  assert.equal(store.audit.verify().ok, true);
});
